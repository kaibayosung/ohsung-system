# -*- coding: utf-8 -*-
"""
레이저 단면 수집기 (2026-12-10)

왜
- 공장 DB의 평탄도 기록(flatness_plate)에는 '판정 값'만 있고 판 모양(단면 높이)은 저장되지 않는다.
  그래서 판을 입체로 '정확히' 그리려면 레이저 선을 직접 읽어야 한다.
- 한줌 실시간 그림(카메라 2, 판정 그림이 그려진 JPEG)에서 하얀 레이저 선의 세로 위치를 열마다 찾아
  폭 방향 단면 1개를 만든다. 초당 3장, 라인이 움직일 때만. 개발 PC 안(SQLite)에만 저장 → 인터넷 트래픽 0.
- 프레임은 화면 중계(levlive_relay)와 같은 캐시를 쓴다 → 한줌 AI 서버 부담은 화면 1대 수준 그대로.

높이 계산
- 열마다: 밝기 가중 중심(초록 맞춤선·노랑 글씨·하늘색 상자선은 제외). 화면 가로줄(상자선)은 줄 전체가 밝으므로 제외.
- 판 범위: 밝고 이어지는(옆 열과 3px 이내) 가장 긴 구간. 판 밖(테이블)은 선이 크게 튀어 끊긴다.
- 높이(px) = 판 전체 직선 맞춤 − 실제 위치. 위로 솟으면 +. (이미지 아래쪽일수록 낮은 면: 판 밖 테이블이 아래로 찍힘을 확인)
- 단위는 카메라 화소(px). 한줌 판정 기준도 px(국부 0.8px, 휨·가장자리 5px)라 같은 눈금으로 비교한다.
  mm 환산은 한줌의 세로 보정값이 있어야 함(없으면 추정하지 않음).
"""
import array
import base64
import bisect
import calendar
import collections
import glob
import hashlib
import io
import json
import os
import shutil
import sqlite3
import threading
import time
import zlib

try:
    from PIL import Image
except Exception:  # noqa: BLE001
    Image = None

N = 64                                   # 폭 방향 표본 수(판 폭 전체를 64칸)
REF_W = 1280                             # 좌표 기준 해상도
Y0 = int(os.environ.get("OHS_LASER_Y0", "262"))   # 레이저 찾는 세로 범위(판정 그림 기준, 아래 잔차 그래프·위 글씨 제외)
Y1 = int(os.environ.get("OHS_LASER_Y1", "408"))
X0, X1, STEP = 120, 1160, 4
FPS = float(os.environ.get("OHS_PROFILE_FPS", "4"))   # 초당 받는 장수(카메라 약 4.7장, 한줌 화면 1대가 묻는 횟수 수준)
WORKERS = max(1, int(os.environ.get("OHS_PROFILE_WORKERS", "3")))   # 겹쳐 받는 수(12/24: 한 장씩이면 실제 초당 1.8장)
KEEP_DAYS = 14
MISS_KEEP_DAYS = int(os.environ.get("OHS_MISS_KEEP_DAYS", "3"))   # 레이저 선 못 찾은 원본 그림 보관 일수
SHOT_KEEP_DAYS = int(os.environ.get("OHS_SHOT_KEEP_DAYS", "1"))   # 지나간 판 레이저 사진 보관(오늘+어제, 그 뒤는 녹화로 봄)
SHOT_GAP = float(os.environ.get("OHS_SHOT_GAP_S", "0.4"))         # 사진 사이 간격(초)
REREAD_FROM = os.environ.get("OHS_REREAD_FROM", "2026-12-24")   # 이 날짜부터 못 읽은 그림을 다시 읽음


def work_hours():
    """작업 시간(KST) 여부. OHS_PROFILE_HOURS 기본 '0-24'(항상 저장, 12/16 사용자 요청). 예: '7-19', '0-0' 이면 끔."""
    try:
        a, b = [int(x) for x in (os.environ.get("OHS_PROFILE_HOURS") or "0-24").split("-")[:2]]
    except Exception:  # noqa: BLE001
        a, b = 0, 24
    h = time.gmtime(time.time() + 9 * 3600).tm_hour
    return a <= h < b


def _bad(r, g, b):
    """판정 그림 위에 덧그린 색(초록 맞춤선·원, 노랑 글씨, 하늘색 상자)은 레이저가 아님."""
    if g > r + 50 and g > b + 50:
        return True
    if r > 140 and g > 140 and b < 110:
        return True
    if b > r + 50 and g > r + 50:
        return True
    return False


def _raw_cols(lum, cols, h, win, vs, glare, bold=None):
    """카메라 원본 열마다 레이저 선 세로 위치(소수점). 반환 [(열, y 또는 None, 대비)] — 대비 = 선 밝기 − 열 바탕(중앙값).
    12/22 녹화 영상 실측: 노출을 낮춘 뒤 선이 가운데 바탕+120, 판 끝 +15~20 → 절대 밝기 대신 대비로 봄.
    ① 열마다 가장 밝은 줄 → 대비 큰 열들의 중앙값 = 레이저 줄(y_ref). ② 그 줄 ±14px 안에서만 선을 찾음
    (아래쪽 조명 반사·컨베이어 무늬를 선으로 잡지 않게). ③ 레이저 줄 ±6px 안이 하얗게 포화(4줄 이상)면 조명 반사 → 측정 안 함."""
    first = []
    for cx in cols:
        colv = lum[cx]
        bg = sorted(colv)[h // 2]
        my = max(range(h), key=colv.__getitem__)
        first.append(colv[my] - bg)
        first[-1] = (my, colv[my] - bg)
    good = sorted(m for m, c in first if c >= 60)
    if len(good) < 10:
        return None
    yref = good[len(good) // 2]
    band, gb = max(6, int(14 * vs)), max(3, int(6 * vs))
    # 12/24 낮: 카메라 노출을 올린 뒤 철판 위 선이 폭 전체에서 6~8줄로 굵게 포화 → 아래 '4줄 이상 포화 = 조명 반사'에 모든 열이 걸려 한 장도 못 읽음.
    # 선 자체가 굵은 장면이면 그 굵기(열들의 중앙값)를 기준으로 삼아, 그보다 뚜렷이 더 굵은 열만 반사로 봄.
    sat = sorted(sum(1 for v in lum[cx][max(0, yref - gb):yref + gb + 1] if v >= 690) for cx, f in zip(cols, first)
                 if f[1] >= 60 and abs(f[0] - yref) <= band)
    thick = sat[len(sat) // 2] if len(sat) >= min(40, int(0.6 * len(cols))) else 0
    if 4 <= thick <= 2 * gb - 3:
        if bold is not None:
            bold.append(thick)
        return _bold_cols(lum, cols, h, vs, glare, yref, band, thick)
    pts = []
    for cx in cols:
        colv = lum[cx]
        a, b = max(0, yref - band), min(h, yref + band + 1)
        if sum(1 for v in colv[max(0, yref - gb):yref + gb + 1] if v >= 690) >= 4:
            glare.add(cx)
            pts.append((cx, None, 0))
            continue
        bg = sorted(colv)[h // 2]
        my = max(range(a, b), key=colv.__getitem__)
        con = colv[my] - bg
        if con < 36:
            pts.append((cx, None, con))
            continue
        # 반사 덩어리 위쪽 끝을 선으로 잡지 않게: 레이저 선은 2~4줄 굵기, 반사는 밝은 줄이 세로로 넓게 이어짐(12/22 녹화: 선보다 17px 아래 반사 윗면)
        wide = sum(1 for v in colv[a:b] if v >= bg + con * 0.5)
        if con >= 150 and wide > max(8, int(8 * vs)):
            glare.add(cx)
            pts.append((cx, None, 0))
            continue
        th = bg + con * 0.25
        sw = sy = 0.0
        for cy in range(max(0, my - win), min(h, my + win + 1)):
            v = colv[cy]
            if v >= th:
                sw += v - bg
                sy += (v - bg) * cy
        pts.append((cx, sy / sw if sw else None, con))
    return pts


def _bold_cols(lum, cols, h, vs, glare, yref, band, thick):
    """선이 굵게 포화된 장면(노출을 올린 뒤): 열마다 이어진 밝은 줄 묶음의 가운데(위·아래 번진 빛까지 무게 중심)를 선 위치로 봄."""
    pts = []
    for cx in cols:
        colv = lum[cx]
        a, b = max(0, yref - band), min(h, yref + band + 1)
        far = sorted(colv[max(0, a - band):a] + colv[b:b + band]) or sorted(colv)
        bg = far[len(far) // 2]
        my = max(range(a, b), key=colv.__getitem__)
        con = colv[my] - bg
        if con < 36:
            pts.append((cx, None, con))
            continue
        half = bg + con * 0.5
        u = d = my
        while u > 0 and colv[u - 1] >= half:
            u -= 1
        while d < h - 1 and colv[d + 1] >= half:
            d += 1
        if d - u + 1 > thick + max(4, int(4 * vs)):        # 선보다 뚜렷이 굵음 = 조명 반사가 겹침
            glare.add(cx)
            pts.append((cx, None, 0))
            continue
        th = bg + con * 0.25
        sw = sy = 0.0
        for cy in range(max(0, u - 3), min(h, d + 4)):
            v = colv[cy]
            if v >= th:
                sw += v - bg
                sy += (v - bg) * cy
        pts.append((cx, sy / sw if sw else None, con))
    return pts


NARROW_MAX = float(os.environ.get("OHS_NARROW_MAX_PX", "480"))   # 이보다 좁은 철판(카메라 px, 약 810mm)만 '좁은 판' 읽기를 씀


def _narrow_plate(lum, cols, h, vs, px):
    """폭이 좁은 철판(예: 538mm ≈ 318px)이 놓인 열 범위(12/24). 좁은 판은 화면 열의 절반 이상이 녹색 벨트라, 폭 전체를 보고 정하는
    선 굵기·판 구간 찾기가 벨트를 기준으로 돌아 한 장도 못 읽거나 벨트 선을 판으로 읽음 → 레이저 줄 위아래 바탕 밝기가
    양쪽에서 함께 바뀌는 자리(철판 옆 끝)를 먼저 찾아 그 안쪽만 읽음. px = 열 1칸의 카메라 px.
    반환 (왼쪽 끝 열, 오른쪽 끝 열) 또는 None(빈 벨트·넓은 판·애매한 장면 → 예전 방식대로)."""
    n = len(cols)
    ys = []
    for cx in cols:
        colv = lum[cx]
        bg = sorted(colv)[h // 2]
        my = max(range(h), key=colv.__getitem__)
        if colv[my] - bg >= 60:
            ys.append(my)
    if n < 60 or len(ys) < 10:
        return None
    y = sorted(ys)[len(ys) // 2]
    ga, gb = int(12 * vs), int(24 * vs)
    v = []
    for cx in cols:
        far = sorted(lum[cx][max(0, y - gb):max(0, y - ga)] + lum[cx][y + ga:y + gb])
        v.append(far[len(far) // 2] if far else 0)
    v = [sorted(v[max(0, i - 1):i + 2])[len(v[max(0, i - 1):i + 2]) // 2] for i in range(n)]
    st = [0.0] * n                                   # 열 i 와 i+1 사이의 밝기 계단
    for i in range(3, n - 5):
        st[i] = sum(v[i + 2:i + 5]) / 3.0 - sum(v[i - 2:i + 1]) / 3.0
    w_ = cols[-1] + 1
    lo_w, hi_w = int(170 / px), int(NARROW_MAX / px)
    best = None
    for sg in (1, -1):                               # 판이 벨트보다 밝음 / 어두움
        ups = [i for i in range(3, n - 5) if st[i] * sg >= 12 and st[i] * sg == max(q * sg for q in st[max(0, i - 3):i + 4])]
        dns = [i for i in range(3, n - 5) if -st[i] * sg >= 12 and -st[i] * sg == max(-q * sg for q in st[max(0, i - 3):i + 4])]
        for a in ups:
            for b in dns:
                if not lo_w <= b - a <= hi_w or abs((cols[a] + cols[b]) / 2.0 - w_ / 2.0) > 0.1 * w_:
                    continue                         # 판은 벨트 가운데로 지나감(12/24 코일 3개 모두 가운데 ±10px) — 한쪽으로 치우친 밝은 띠는 반사
                ins, out = v[a + 3:b - 1], v[:max(0, a - 1)] + v[b + 4:]
                if len(out) < 20:
                    continue
                mi, mo = sorted(ins)[len(ins) // 2], sorted(out)[len(out) // 2]
                hi, lo = max(mi, mo), max(1, min(mi, mo))
                if (mi - mo) * sg < 15 or hi < 1.4 * lo:
                    continue
                mid = (mi + mo) / 2.0                # 안쪽은 거의 다 판 밝기, 바깥은 거의 다 벨트 밝기여야 함(반사·얼룩을 판으로 보지 않게)
                if (sum(1 for q in ins if (q - mid) * sg > 0) < 0.9 * len(ins)
                        or sum(1 for q in out if (q - mid) * sg < 0) < 0.9 * len(out)):
                    continue
                sc = min(st[a] * sg, -st[b] * sg)
                if best is None or sc > best[0]:
                    best = (sc, a + 1, b)
    return (cols[best[1]], cols[best[2]]) if best else None


def _bold_plate(pts, lum, cols, h, vs):
    """굵은 선 장면에서 철판이 놓인 열 범위: 노출이 높으면 철판 바탕이 벨트보다 훨씬 밝음(12/24 철판 110~160, 벨트 22~28).
    선 위아래 바탕이 가운데의 45%보다 어두워지는 자리가 철판 옆 끝. 반환 (왼쪽 열, 오른쪽 열) 또는 None(빈 벨트)."""
    ys = sorted(p[1] for p in pts if p[1] is not None)
    if len(ys) < 40:
        return None
    y = int(ys[len(ys) // 2])
    ga, gb = int(12 * vs), int(24 * vs)
    bgs = []
    for c in cols:
        far = sorted(lum[c][max(0, y - gb):max(0, y - ga)] + lum[c][y + ga:y + gb])
        bgs.append(far[len(far) // 2] if far else 0)
    n = len(cols)
    mid = sorted(bgs[int(n * 0.4):int(n * 0.6)])
    m = mid[len(mid) // 2]
    if m < 150:
        return None
    out = []
    for side in (-1, 1):
        i, e, miss = n // 2, n // 2, 0
        while 0 <= i < n and miss <= 6:                      # 판에 비친 어두운 그림자 몇 열은 건너뜀
            if bgs[i] >= m * 0.45:
                e, miss = i, 0
            else:
                miss += 1
            i += side
        if miss <= 6:                                        # 끝(어두운 벨트)을 못 봄 → 판이라고 단정하지 않음
            return None
        out.append(cols[e])
    return (out[0], out[1]) if out[1] - out[0] >= 0.25 * (cols[-1] - cols[0]) else None


BELT_ER = float(os.environ.get("OHS_BELT_ER", "0.33"))   # er 이 값 이상 = 빈 벨트(12/23 실측 벨트 0.43~0.64, 판 0.12~0.25)
EXT_MIN = int(os.environ.get("OHS_LASER_EXT_MIN", "24"))   # 판 끝 이어 읽기 최소 대비(r+g+b 합, 회색 약 8)


PLATE_BG = float(os.environ.get("OHS_PLATE_BG", "24"))   # 레이저 선 위·아래 바탕 밝기가 둘 다 이 값 이상 = 철판(12/28 실측: 철판 27·32, 벨트 13~21)


def _line_bg(best, lum, h, vs):
    """레이저 선 바로 위·아래 바탕 밝기(0~255). 선이 놓인 곳이 철판인지 벨트인지 봄. 위·아래가 다르면 판 끝이 선 위에 걸친 장면."""
    n = len(best)
    up, dn = [], []
    for cx, cy, _ in best[int(n * 0.15):max(int(n * 0.85), 1):3]:
        c = lum[cx]
        up += c[max(0, int(cy - 34 * vs)):max(0, int(cy - 10 * vs)):3]
        dn += c[int(cy + 10 * vs):min(h, int(cy + 34 * vs)):3]
    if len(up) < 20 or len(dn) < 20:
        return None
    return round(sorted(up)[len(up) // 2] / 3), round(sorted(dn)[len(dn) // 2] / 3)


def _extend(best, lum, cols, h, vs, win, glare, side):
    """판 끝 이어 읽기(12/23): 거울 같은 철판은 레이저가 가운데만 밝고(대비 ~210) 양끝으로 15~40까지 약해짐 → 밝기 기준(가장 밝은 열의 12%)에
    못 미쳐 판 양끝 약 12cm씩이 안 읽혔음(1,219mm 판이 717px 대신 572px). 가운데에서 찾은 선을 바깥쪽으로 한 열씩 따라가며,
    예상 위치 ±3px 안에서 바로 위·아래 바탕보다 밝은 가는 선이면 이어 붙임(반사 덩어리·벨트 무늬는 위치·굵기로 걸러짐)."""
    if len(best) < 12:
        return []
    ref = best[-12:] if side > 0 else best[:12]
    n = len(ref)
    mx = sum(p[0] for p in ref) / n
    my = sum(p[1] for p in ref) / n
    sxx = sum((p[0] - mx) ** 2 for p in ref) or 1.0
    sl = sum((p[0] - mx) * (p[1] - my) for p in ref) / sxx
    idx = {c: i for i, c in enumerate(cols)}
    i = idx[best[-1][0] if side > 0 else best[0][0]]
    last = best[-1] if side > 0 else best[0]
    out, miss = [], 0
    nb, fb = max(3, int(3 * vs)), max(8, int(10 * vs))
    while True:
        i += side
        if i < 0 or i >= len(cols):
            break
        cx = cols[i]
        if cx in glare:
            break
        yp = last[1] + sl * (cx - last[0])
        colv = lum[cx]
        a, b = max(0, int(yp) - nb), min(h, int(yp) + nb + 2)
        if b - a < 3:
            break
        my2 = max(range(a, b), key=colv.__getitem__)
        far = [colv[k] for k in list(range(max(0, my2 - 2 * fb), max(0, my2 - fb))) + list(range(min(h, my2 + fb), min(h, my2 + 2 * fb)))]
        bg = sorted(far)[len(far) // 2] if far else 0
        con = colv[my2] - bg
        y = None
        if con >= EXT_MIN:
            th = bg + con * 0.4
            wide = sum(1 for k in range(max(0, my2 - fb), min(h, my2 + fb)) if colv[k] >= th)
            if wide <= max(6, int(6 * vs)):
                sw = sy = 0.0
                for cy in range(max(0, my2 - win), min(h, my2 + win + 1)):
                    v = colv[cy]
                    if v >= th:
                        sw += v - bg
                        sy += (v - bg) * cy
                if sw:
                    y = sy / sw
                    if abs(y - yp) > 2.0 * vs:
                        y = None
        if y is None:
            miss += 1
            if miss > 2:
                break
            continue
        # 철판 옆 끝 = 여기서 멈춤(12/23 실측): 녹색 벨트(1,300mm)가 철판(1,219mm)보다 넓어 판 끝 바깥 약 4cm 벨트 위에도 선이 있음.
        # 벨트 위 선은 판 끝 약한 선보다 확 밝고(대비 회색 10~25 → 40~75) 위치가 약 1~3px 아래로 꺾임 → 둘 중 하나면 판 밖으로 보고 멈춤
        # (판 위에서 이웃 열끼리는 0.5px 안팎으로만 바뀜)
        recent = sorted(p[2] for p in (out[-6:] if out else ref[-6:] if side > 0 else ref[:6]))
        rc = recent[len(recent) // 2] if recent else con
        if (con >= rc * 2.0 and con - rc >= 45) or abs(y - last[1]) > 0.6 * vs:
            break
        miss = 0
        last = (cx, y, con)
        out.append(last)
    return out


def _plate_ends(best, lum, cols, h, vs, win, glare):
    """철판 옆 끝까지 마저 읽기(12/24). 옆 끝 선은 한 열만 보면 잡음에 묻히지만(대비 r+g+b 8~20) 이웃 5열을 평균하면 자리가 ±0.1px로 이어짐.
    ① 철판 진짜 옆 끝 = 레이저 줄 위아래 바탕 밝기가 가장 급하게 바뀌는 자리(12/24: 철판 15~22 → 녹색 벨트 45~60, 12/23: 비친 빛 160~200 → 벨트 60).
    양쪽 다 찾았을 때만 이어 읽음(빈 벨트 장면이나, 벨트와 밝기가 비슷한 판은 손대지 않음) ② 그 자리 바로 안쪽까지 5열 평균으로 선을 따라감.
    반환 (왼쪽 덧붙일 점, 오른쪽 덧붙일 점, 왼쪽 끝 열, 오른쪽 끝 열)."""
    none = ([], [], None, None)
    if len(best) < 40:
        return none
    idx = {c: i for i, c in enumerate(cols)}
    yy = [p[1] for p in best]
    w_ = cols[-1] + 1
    ga, gb = max(6, int(8 * vs)), max(20, int(34 * vs))

    def bg_at(i):
        c = cols[i]
        y = yy[0] if c < best[0][0] else yy[-1] if c > best[-1][0] else yy[len(yy) // 2]
        colv = lum[c]
        far = colv[max(0, int(y) - gb):max(0, int(y) - ga)] + colv[min(h, int(y) + ga):min(h, int(y) + gb)]
        far.sort()
        return far[len(far) // 2] if far else 0

    ends = []
    for side in (-1, 1):
        i0 = idx[best[-1][0] if side > 0 else best[0][0]] - 3 * side
        lim = bisect.bisect_left(cols, (EDGE_R - X0) * w_ / (X1 - X0)) if side > 0 else bisect.bisect_left(cols, (EDGE_L - X0) * w_ / (X1 - X0))
        rng = [i for i in range(i0 - 2 * side, lim + 3 * side, side) if 0 <= i < len(cols)]
        v = [bg_at(i) for i in rng]
        e = None
        top = 0
        for k in range(2, len(v) - 2):
            inn, outw = (v[k - 1] + v[k - 2]) / 2.0, (v[k + 1] + v[k + 2]) / 2.0
            d = abs(outw - inn)
            if d > top and d >= max(12, 0.3 * inn):
                top, e = d, rng[k]
        ends.append(e)
    if ends[0] is None or ends[1] is None or cols[ends[1]] - cols[ends[0]] > PLATE_MAX * (cols[-1] - cols[0]) / (X1 - X0):
        return none                 # 녹색 벨트 폭보다 넓게 나오면 잘못 찾은 끝(판이 막 들어오거나 나가는 장면) → 예전 방식대로
    res = []
    fb = max(8, int(10 * vs))
    for side, e in ((-1, ends[0]), (1, ends[1])):
        ref = best[-14:] if side > 0 else best[:14][::-1]
        tail = [(p[0], p[1]) for p in ref]
        cons = [p[2] for p in ref]
        i, out, miss = idx[tail[-1][0]], [], 0
        near = fb // 2 + 1                     # 바탕은 선 바로 위·아래에서(판에 비친 그림자로 위·아래 밝기가 다름)
        last = False
        while not last:
            if (i + side - e) * side < 0:
                i += side
                n5 = 5
            else:                              # 옆 끝 바로 안쪽: 3열 평균으로 한 점 더
                last, n5 = True, 3
            grp = [cols[i - side * k] for k in range(n5)]
            if any(c in glare for c in grp):
                break
            xm = sum(grp) / float(n5)
            if (xm - tail[-1][0]) * side <= 0:
                continue
            t = tail[-14:]
            mx, my = sum(q[0] for q in t) / len(t), sum(q[1] for q in t) / len(t)
            sl = sum((q[0] - mx) * (q[1] - my) for q in t) / (sum((q[0] - mx) ** 2 for q in t) or 1.0)
            yp = my + sl * (xm - mx)
            a, b = int(yp) - 2 * fb, int(yp) + 2 * fb + 1
            if a < 0 or b > h:
                break
            col = [sum(lum[c][k] for c in grp) / float(n5) for k in range(a, b)]
            up, dn = sorted(col[near:near + fb]), sorted(col[-near - fb:-near])
            bu, bd = up[fb // 2], dn[fb // 2]
            n_ = len(col)
            col = [v - (bu + (bd - bu) * k / (n_ - 1)) for k, v in enumerate(col)]
            bg = 0.0
            far = [abs(v) for v in col[near:near + fb] + col[-near - fb:-near]]
            nz = sorted(far)[len(far) // 2] * 1.48
            ka, kb = max(1, int(yp - 2.5 * vs) - a), int(yp + 2.5 * vs) + 2 - a
            m = max(range(ka, kb), key=col.__getitem__)
            con = col[m] - bg
            y = None
            if con >= max(EXT2_MIN, 4 * nz):
                w = max(2, int(2.5 * vs))
                th = bg + con * 0.3
                pts = [(k, col[k] - bg) for k in range(m - w, m + w + 1) if 0 <= k < len(col) and col[k] >= th]
                y = a + sum(k * v for k, v in pts) / sum(v for _, v in pts)
                if abs(y - yp) > 1.2 * vs:
                    y = None
            if y is None:
                miss += 1
                if miss > 3:
                    break
                continue
            rc = sorted(cons[-6:])[3]
            if con >= rc * 2.0 and con - rc >= 30:      # 갑자기 확 밝아짐 = 이미 판 밖(벨트 위 선). 바탕 밝기로 못 가른 장면
                break
            miss = 0
            cons.append(con)
            tail.append((xm, y))
            out.append((xm, y, con))
        res.append(out)
    return res[0], res[1], cols[ends[0]], cols[ends[1]]


EDGE_L = int(os.environ.get("OHS_EDGE_L", "262"))   # 철판 옆 끝을 찾는 바깥 한계(카메라 px) — 그 밖은 녹색 벨트 가장자리(약 250, 1026)
EDGE_R = int(os.environ.get("OHS_EDGE_R", "1020"))
PLATE_MAX = float(os.environ.get("OHS_PLATE_MAX_PX", "740"))   # 판 폭 상한(카메라 px). 벨트 1,300mm ≈ 764px, 4자 판 ≈ 717px
EXT2_MIN = float(os.environ.get("OHS_LASER_EXT2_MIN", "6"))   # 5열 평균에서 선으로 볼 최소 대비(r+g+b)


def extract(jpeg: bytes, raw: bool = False, span=None):
    """JPEG 1장 → 단면 dict 또는 None. 순수 파이썬(넘파이 불필요), 1장 약 20~40ms.

    raw=True: 카메라 원본(덧그림 없음, 1280×938 등). 판정 그림(1280×720)은 원본을 세로로 줄인 것이라
    (12/22 확인: 같은 순간 레이저 y 336 ↔ 438 = 720/938) 세로 범위·높이를 판정 그림 눈금으로 바꿔 돌려줌 → 예전 기록과 같은 px.
    """
    if Image is None:
        return None
    im = Image.open(io.BytesIO(jpeg))
    im = im.convert("RGB")
    if raw and im.size[0] > REF_W:      # 원본이 크면 1280 폭으로 줄여 읽음(1장 ~70ms 유지, 개발 PC CPU)
        im = im.resize((REF_W, round(im.size[1] * REF_W / im.size[0])), Image.BILINEAR)
    W, H = im.size
    s = W / REF_W
    vs = H / 720.0 if raw else s          # 세로 눈금: 원본은 판정 그림(720줄) 기준으로 맞춤
    x0, x1, y0, y1 = int(X0 * s), int(X1 * s), int(Y0 * vs), min(H, int(Y1 * vs))
    if y1 - y0 < 20:
        return None
    crop = im.crop((x0, y0, x1, y1))
    w, h = crop.size
    buf = crop.tobytes()
    step = max(1, int(STEP * s))
    cols = list(range(0, w, step))
    # 1) 가로 상자선 찾기: 줄마다 밝은 열 비율(상자선은 거의 모든 열이 밝음)
    rowcnt = [0] * h
    lum = {}
    for cx in cols:
        colv = []
        bad = []
        for cy in range(h):
            i = (cy * w + cx) * 3
            r, g, b = buf[i], buf[i + 1], buf[i + 2]
            if not raw and _bad(r, g, b):
                colv.append(None)
                bad.append(cy)
            else:
                colv.append(r + g + b)
        # 덧그린 선(초록 맞춤선 등)이 레이저를 가린 칸은 위·아래 성한 칸으로 메움(빼 버리면 중심이 1px 넘게 틀어짐)
        for cy in bad:
            up = next((colv[k] for k in range(cy - 1, max(-1, cy - 5), -1) if colv[k] is not None), None)
            dn = next((colv[k] for k in range(cy + 1, min(h, cy + 5)) if colv[k] is not None), None)
            colv[cy] = (max(up, dn) if up is not None and dn is not None else (up or dn or 0))
        for cy in range(h):
            rowcnt[cy] += colv[cy]
        lum[cx] = colv
    # 화면에 그린 가로 상자선: 줄 평균 밝기가 위·아래(±2줄)보다 뚜렷이 높은 줄 → 그 줄과 바로 옆 줄은 레이저 찾기에서 제외
    nc = float(len(cols))
    rm = [v / nc for v in rowcnt]
    skip = set()
    for cy in range(2, h - 2):   # 원본엔 상자선이 없음 — 곧은 레이저 선을 상자선으로 오인해 지우던 것(12/22) 막음
        if not raw and rm[cy] - max(rm[cy - 2], rm[cy + 2]) > 45:
            skip.update((cy - 1, cy, cy + 1))
    win = max(3, int(6 * vs))
    lo = 150 if raw else 300              # 원본은 덧그림이 없고 바탕이 어두움(12/22 노출 낮춤: 바탕 ≈20, 레이저 ≈250)
    more_l = more_r = ()
    ea = eb = None
    bold, plate = [], None
    # 2) 열마다 밝기 가중 중심
    pts = []
    glare = set()
    narrow = _narrow_plate(lum, cols, h, vs, step / s) if raw else None
    if narrow:                           # 좁은 판: 옆 끝 바로 안쪽 열만 남김(맨 끝 1열은 철판·벨트가 섞여 버림)
        cols = [c for c in cols if narrow[0] < c < narrow[1]]
    if raw:
        pts = _raw_cols(lum, cols, h, win, vs, glare, bold)
        if pts is None:
            return None
        if narrow:
            plate = narrow
        elif bold:
            plate = _bold_plate(pts, lum, cols, h, vs)
            if plate:                    # 철판 밖 벨트 위 선은 빼고 봄(맨 끝 1열은 철판·벨트가 섞여 버림)
                pts = [p for p in pts if plate[0] < p[0] < plate[1]]
    else:
        gsat = max(8, int(8 * vs))
        for cx in cols:
            colv = lum[cx]
            # 12/22: 천장 조명이 움직이는 판에 비친 반사(하얗게 넓게 포화)가 레이저 선을 덮음 → 한줌 '이물질 의심'·'결함(빈 곳)'의 원인.
            # 원본에서 포화 칸이 세로로 넓게 이어지면 그 열은 측정 안 함(높이로 잘못 읽지 않게) — 앞뒤 성한 열 사이를 이어서 봄
            if raw and sum(1 for v in colv if v >= 690) >= gsat:
                glare.add(cx)
                pts.append((cx, None, 0))
                continue
            mx, my = 0, 0
            for cy in range(h):
                if cy not in skip and colv[cy] > mx:
                    mx, my = colv[cy], cy
            if mx < lo:
                pts.append((cx, None, mx))
                continue
            # 원본은 선이 1~2줄로 얇아 72% 넘는 칸만 쓰면 줄 단위로 계단짐 → 바탕을 빼고 25% 넘는 칸 모두로 가운데(소수점) 구함
            bgv = min(colv[max(0, my - win)], colv[min(h - 1, my + win)]) if raw else 0
            th = bgv + (mx - bgv) * 0.25 if raw else mx * 0.72
            sw = sy = 0.0
            for cy in range(max(0, my - win), min(h, my + win + 1)):   # 가장 밝은 줄 근처만(상자선·반사 제외)
                v = colv[cy]
                if v >= th and cy not in skip:
                    sw += v - bgv
                    sy += (v - bgv) * cy
            pts.append((cx, sy / sw if sw else None, mx))
    if glare:                        # 반사 가장자리(번진 빛)도 선 위치를 끌어당김 → 양옆까지 측정 안 함
        # 원본: 12/22 녹화에서 반사 옆 약 30px까지 선이 들려 보임(판 높이 +1px처럼) → 8열(≈32px). 판정 그림은 3열.
        gi = {i for i, p in enumerate(pts) if p[0] in glare}
        rng = range(-8, 9) if raw else (-3, -2, -1, 1, 2, 3)
        for i in list(gi):
            for d in rng:
                if 0 <= i + d < len(pts):
                    glare.add(pts[i + d][0])
    peaks = sorted(p[2] for p in pts if p[1] is not None and p[0] not in glare)
    if len(peaks) < 20:
        return None
    ref = peaks[int(len(peaks) * 0.8)]
    # 원본: 세 번째 값 = 바탕 대비 밝기(대비). 노출을 낮춘 뒤 판 양쪽 끝 선은 바탕보다 15~20 정도만 밝음(가운데 ≈120)
    bright = max(36, ref * 0.12) if raw else max(lo + 30, ref * 0.55)
    # 3) 판 구간: 밝고 이어지는 가장 긴 구간
    best, cur, miss, gl = [], [], 0, 0
    for p in pts:
        if p[0] in glare:            # 반사 열: 끊지 않고 건너뜀(몇 열 건넜는지만 셈)
            if cur:
                gl += 1
            continue
        ok = p[1] is not None and p[2] >= bright
        if ok and (not cur or abs(p[1] - cur[-1][1]) <= (3.0 + 1.5 * miss + 0.15 * gl) * vs):
            cur.append(p)
            miss, gl = 0, 0
        elif cur and miss < 3:      # 반사·얼룩으로 1~3열 놓쳐도 같은 판으로 이어 봄
            miss += 1
        else:
            if len(cur) > len(best):
                best = cur
            cur, miss, gl = ([p] if ok else []), 0, 0
    if len(cur) > len(best):
        best = cur
    if len(best) < len(cols) * 0.35:
        return None
    if plate:
        ea, eb = plate                   # 옆 끝까지 이미 또렷하게 읽힘
    elif raw and len(best) > 40:
        ext_l = _extend(best, lum, cols, h, vs, win, glare, -1)
        ext_r = _extend(best, lum, cols, h, vs, win, glare, +1)
        best = ext_l[::-1] + best + ext_r
        # 원본: 구간 양 끝 몇 열은 선이 흐리거나 판 밖(컨베이어)으로 걸쳐 높이가 1~3px 튐(12/22 녹화) → 양끝 3열(≈12px) 버림
        best = best[3:-3]
        more_l, more_r, ea, eb = _plate_ends(best, lum, cols, h, vs, win, glare)
        best = more_l[::-1] + best + more_r
    # 판/빈 벨트 구분값(12/23): 빈 녹색 벨트는 선이 폭 전체에서 고르게 밝고, 거울 같은 철판은 가운데만 밝음
    # → 양끝 15% 대비 중앙값 ÷ 가운데 30% 대비 중앙값(벨트 ≈0.5↑, 판 ≈0.1~0.2). 폭으로 가르면 판 끝까지 읽은 뒤엔 판·벨트 폭이 같아짐
    nb_ = len(best)
    q = max(3, int(nb_ * 0.15))
    ends_ = sorted(p[2] for p in best[:q] + best[-q:])
    mid_ = sorted(p[2] for p in best[int(nb_ * 0.35):int(nb_ * 0.65)]) or [1]
    er = round(ends_[len(ends_) // 2] / max(1, mid_[len(mid_) // 2]), 3)
    if plate:      # 노출이 높으면 철판 위 선도 폭 전체가 고르게 밝아 이 비율로는 못 가름 → 바탕 밝기로 철판임을 확인했으므로 철판 값으로 남김
        er = min(er, 0.2)
    # 12/28 유창 H3D263063902: 카메라가 12/24보다 밝아져 철판 위 선도 폭 전체가 고르게 밝음(판 0.36~0.79, 벨트 0.29~0.46) → 철판을 모두 벨트로 보고
    # 버려서 판당 0~3줄만 남았음. 이럴 때는 선 바로 위·아래 바탕이 벨트보다 밝은지로 가름
    bg = _line_bg(best, lum, h, vs) if raw else None
    if bg and not plate:
        # 철판은 천장 등이 비쳐 아래쪽이 위쪽보다 밝음(23/27, 27/32). 벨트는 위아래가 거의 같음(13/16, 밝은 날도 21/22)
        if er >= BELT_ER and (min(bg) >= PLATE_BG and max(bg) >= PLATE_BG + 2 or bg[0] >= PLATE_BG - 3 and 3 <= bg[1] - bg[0] <= 8):
            er = 0.2
        elif 0.26 <= er < BELT_ER and 8 <= min(bg) <= 18:
            er = 0.4
    # 4) 직선 맞춤(양 끝 5% 제외) → 높이
    # (이어 읽은 옆 끝은 기준 직선에 넣지 않음 — 끝이 휘면 그만큼 그대로 드러나게)
    k = max(1, int(len(best) * 0.05), len(more_l), len(more_r)) if raw and len(best) > 40 else max(1, int(len(best) * 0.05))
    core = best[k:-k] if len(best) > 2 * k + 5 else best
    for _ in range(3):   # 솟은 곳이 기준선을 끌어올리지 않게: 맞춤 → 많이 벗어난 점 빼고 다시 맞춤
        n = len(core)
        mxs = sum(p[0] for p in core) / n
        mys = sum(p[1] for p in core) / n
        sxx = sum((p[0] - mxs) ** 2 for p in core) or 1.0
        slope = sum((p[0] - mxs) * (p[1] - mys) for p in core) / sxx
        keep = [p for p in core if abs((mys + slope * (p[0] - mxs)) - p[1]) <= 0.8 * vs]
        if len(keep) < max(12, len(best) * 0.4) or len(keep) == len(core):
            break
        core = keep
    xs = [p[0] for p in best]
    hs = [(mys + slope * (p[0] - mxs)) - p[1] for p in best]   # +면 위로 솟음
    # 5) 판 폭 전체를 N칸으로 다시 나눔(선형 보간)
    # 12/22: 판 폭 중 선이 보인 구간만 64칸으로 늘리면, 컨베이어 구간처럼 왼쪽 1/4이 안 보이는 단면은 칸 번호가 다른 단면과 어긋남
    # (같은 칸 = 판의 같은 자리가 아님) → span(판 실제 폭, 카메라 기준 px)을 주면 그 폭에 고정해 나누고, 안 보인 바깥은 끝 값 유지(wcov로 표시)
    a, b = xs[0], xs[-1]
    if span and span[1] - span[0] > 50 and not plate:      # 철판 옆 끝을 그 장면에서 바로 찾았으면 그 폭을 그대로 씀(코일 폭이 바뀐 직후에도 맞음)
        a, b = span[0] * s - x0, span[1] * s - x0
    out = []
    j = 0
    for t in range(N):
        x = a + (b - a) * t / (N - 1)
        while j < len(xs) - 2 and xs[j + 1] < x:
            j += 1
        x_a, x_b = xs[j], xs[j + 1] if j + 1 < len(xs) else xs[j]
        f = 0.0 if x_b == x_a else min(1.0, max(0.0, (x - x_a) / (x_b - x_a)))
        hb = hs[j + 1] if j + 1 < len(hs) else hs[j]
        out.append((hs[j] + (hb - hs[j]) * f) / vs)
    return {"x0": round((x0 + xs[0]) / s, 1), "x1": round((x0 + xs[-1]) / s, 1), "h": [round(v, 2) for v in out],
            "wcov": round(min(1.0, (xs[-1] - xs[0]) / max(1.0, b - a)), 2),
            "glare": len([c for c in glare if best[0][0] <= c <= best[-1][0]]),
            "y": round((y0 + mys) / vs, 1), "slope": round(slope * s / vs, 5), "peak": round(ref / 3), "cols": len(best), "er": er if raw else None,
            "e0": None if ea is None else round((x0 + ea) / s, 1), "e1": None if eb is None else round((x0 + eb) / s, 1),
            "bold": bool(bold), "bg": bg}


class Fill:
    """녹화에서 다시 읽어 채운 단면(fill/*.json). 당시 화면 수집이 성겨 측정이 안 된 코일을 되살림(12/24 FPH14807C02: 판당 8줄 → 약 18줄).
    채운 시간대(ranges)는 실시간으로 받은 단면 대신 이것만 씀(두 시계가 약 1초 달라 섞으면 안 됨). 실시간 기록(sqlite)은 그대로 둠."""

    def __init__(self, folder):
        self.ranges, self.rows = [], []
        try:
            for name in sorted(os.listdir(folder)) if os.path.isdir(folder) else []:
                if not name.endswith(".json"):
                    continue
                try:
                    with open(os.path.join(folder, name), encoding="utf-8") as f:
                        o = json.load(f)
                    num, h = array.array("d"), array.array("h")
                    num.frombytes(zlib.decompress(base64.b64decode(o["num"])))
                    h.frombytes(zlib.decompress(base64.b64decode(o["h"])))
                    if len(num) != o["n"] * 7 or len(h) != o["n"] * N:
                        continue
                    self.rows += [tuple(num[k * 7:k * 7 + 7]) + (h[k * N:k * N + N].tobytes(),) for k in range(o["n"])]
                    self.ranges += [(a, b) for a, b in o["ranges"]]
                except Exception:  # noqa: BLE001  (깨진 파일은 건너뜀 — 실시간 기록으로 계속)
                    pass
        except OSError:
            pass
        self.rows.sort(key=lambda r: r[0])
        self.ts = [r[0] for r in self.rows]

    def has(self, ts):
        return any(a <= ts <= b for a, b in self.ranges)

    def merge(self, rows, t0, t1, pick, limit):
        """실시간 rows(첫 칸 = 시각)에서 채운 시간대를 빼고 녹화 단면을 넣음."""
        if not any(a <= t1 and b >= t0 for a, b in self.ranges):
            return rows
        i, j = bisect.bisect_left(self.ts, t0), bisect.bisect_right(self.ts, t1)
        out = [r for r in rows if not self.has(r[0])] + [pick(r) for r in self.rows[i:j]]
        out.sort(key=lambda r: r[0])
        return out[:limit]


class Store:
    def __init__(self, path):
        os.makedirs(os.path.dirname(path), exist_ok=True)
        self.path = path
        self.lock = threading.Lock()
        self.fill = Fill(os.path.join(os.path.dirname(os.path.abspath(__file__)), "fill"))
        c = self._c()
        c.execute("CREATE TABLE IF NOT EXISTS prof (ts REAL, x0 REAL, x1 REAL, y REAL, slope REAL, peak INT, h BLOB)")
        c.execute("CREATE INDEX IF NOT EXISTS prof_ts ON prof(ts)")
        try:   # 12/23: 판/빈 벨트 구분값(er) 칸 추가 — 예전 기록은 NULL
            c.execute("ALTER TABLE prof ADD COLUMN er REAL")
        except sqlite3.OperationalError:
            pass
        for col in ("b0", "b1"):   # 12/28: 레이저 선 위·아래 바탕 밝기(카메라 밝기가 바뀌었을 때 다시 가를 수 있게)
            try:
                c.execute("ALTER TABLE prof ADD COLUMN " + col + " REAL")
            except sqlite3.OperationalError:
                pass
        c.commit()
        c.close()

    def _c(self):
        return sqlite3.connect(self.path, timeout=10)

    def add(self, ts, p):
        hv = array.array("h", [max(-32000, min(32000, int(round(v * 100)))) for v in p["h"]]).tobytes()
        with self.lock:
            c = self._c()
            c.execute("INSERT INTO prof (ts,x0,x1,y,slope,peak,h,er,b0,b1) VALUES (?,?,?,?,?,?,?,?,?,?)",
                      (ts, p["x0"], p["x1"], p["y"], p["slope"], p["peak"], hv, p.get("er"), *(p.get("bg") or (None, None))))
            c.commit()
            c.close()

    def between(self, t0, t1, limit=80000):
        with self.lock:
            c = self._c()
            rows = c.execute("SELECT ts,x0,x1,y,h FROM prof WHERE ts>=? AND ts<=? ORDER BY ts LIMIT ?", (t0, t1, limit)).fetchall()
            c.close()
        rows = self.fill.merge(rows, t0, t1, lambda r: (r[0], r[1], r[2], r[3], r[7]), limit)
        out = []
        for ts, x0, x1, y, hb in rows:
            a = array.array("h")
            a.frombytes(hb)
            out.append((ts, x0, x1, y, [v / 100 for v in a]))
        return out

    def kinds(self, t0, t1, limit=80000):
        """{ts: er} — 판/빈 벨트 구분값(12/23부터 기록, 벨트 ≈0.5, 판 ≈0.15). between()과 같은 범위."""
        with self.lock:
            c = self._c()
            rows = c.execute("SELECT ts,er FROM prof WHERE ts>=? AND ts<=? AND er IS NOT NULL ORDER BY ts LIMIT ?", (t0, t1, limit)).fetchall()
            c.close()
        rows = self.fill.merge(rows, t0, t1, lambda r: (r[0], r[6] if r[6] >= 0 else None), limit)
        return {round(ts, 2): er for ts, er in rows if er is not None}

    def tilts(self, t0, t1, limit=80000):
        """{ts: 기울기(px/px)} — 단면에서 뺀 직선의 기울기. between()과 같은 범위(12/24)."""
        with self.lock:
            c = self._c()
            rows = c.execute("SELECT ts,slope FROM prof WHERE ts>=? AND ts<=? AND slope IS NOT NULL ORDER BY ts LIMIT ?", (t0, t1, limit)).fetchall()
            c.close()
        rows = self.fill.merge(rows, t0, t1, lambda r: (r[0], r[4]), limit)
        return {round(ts, 2): sl for ts, sl in rows}

    def keep_miss(self, ts, jpeg):
        """레이저 선을 못 찾은 프레임: data/miss/날짜/시분초_밀리초.jpg 로 보관(같은 초에는 1장만)."""
        try:
            sec = int(ts)
            if getattr(self, "_miss_sec", None) == sec:
                return
            self._miss_sec = sec
            tm = time.gmtime(ts)
            d = os.path.join(os.path.dirname(self.path), "miss", time.strftime("%Y-%m-%d", tm))
            os.makedirs(d, exist_ok=True)
            with open(os.path.join(d, time.strftime("%H%M%S", tm) + "_%03d.jpg" % int((ts - sec) * 1000)), "wb") as f:
                f.write(jpeg)
        except Exception:  # noqa: BLE001
            pass

    def keep_shot(self, ts, jpeg):
        """철판이 지나가는 장면의 레이저 사진: data/shots/날짜/시분초_밀리초.jpg. 녹화는 작업이 끝나야 열려서, 자르는 동안 볼 사진을 따로 남김(12/28)."""
        try:
            if abs(ts - getattr(self, "_shot_at", 0)) < SHOT_GAP:
                return
            self._shot_at = ts
            root = os.path.join(os.path.dirname(self.path), "shots")
            os.makedirs(root, exist_ok=True)
            if ts - getattr(self, "_disk_at", 0) > 60:
                self._disk_at = ts
                self._disk_ok = shutil.disk_usage(root).free > 5e9      # 디스크가 5GB보다 적게 남으면 사진은 안 남김(측정이 먼저)
            if not self._disk_ok:
                return
            tm = time.gmtime(ts)
            d = os.path.join(root, time.strftime("%Y-%m-%d", tm))
            os.makedirs(d, exist_ok=True)
            f = os.path.join(d, time.strftime("%H%M%S", tm) + "_%03d.jpg" % int((ts % 1) * 1000))
            with open(f + ".tmp", "wb") as w:
                w.write(jpeg)
            os.replace(f + ".tmp", f)
        except Exception:  # noqa: BLE001
            pass

    def shot(self, day, at, near=1.5):
        """그날 at초(0시부터)에 가장 가까운 레이저 사진 (jpeg, 찍은 때) 또는 None."""
        d = os.path.join(os.path.dirname(self.path), "shots", day)
        best = None
        for h in range(int(at - near), int(at + near) + 1):     # 앞뒤 초만 봄
            pre = "%02d%02d%02d_" % (h // 3600, h % 3600 // 60, h % 60)
            for f in glob.glob(os.path.join(glob.escape(d), pre + "*.jpg")):
                t = h + int(os.path.basename(f)[7:10]) / 1000.0
                if abs(t - at) <= near and (best is None or abs(t - at) < abs(best[0] - at)):
                    best = (t, f)
        if not best:
            return None
        with open(best[1], "rb") as f:
            return f.read(), best[0]

    def prune(self, keep_days=KEEP_DAYS):
        with self.lock:
            c = self._c()
            c.execute("DELETE FROM prof WHERE ts<?", (time.time() + 9 * 3600 - keep_days * 86400,))
            c.commit()
            c.close()
        for sub, days in (("miss", MISS_KEEP_DAYS), ("shots", SHOT_KEEP_DAYS)):
            try:
                root = os.path.join(os.path.dirname(self.path), sub)
                old = time.strftime("%Y-%m-%d", time.gmtime(time.time() + 9 * 3600 - days * 86400))
                for name in os.listdir(root) if os.path.isdir(root) else []:
                    if name < old:
                        shutil.rmtree(os.path.join(root, name), ignore_errors=True)
            except Exception:  # noqa: BLE001
                pass

    def first(self):
        """가장 오래된 단면 시각(KST 초) — 수집 시작(또는 보관 기간 시작) 시점."""
        with self.lock:
            c = self._c()
            r = c.execute("SELECT MIN(ts) FROM prof").fetchone()
            c.close()
        return r[0] if r else None

    def count(self):
        with self.lock:
            c = self._c()
            n = c.execute("SELECT COUNT(*), MAX(ts) FROM prof").fetchone()
            c.close()
        return n


class Sampler:
    """라인이 움직일 때만 초당 FPS장. ts = 프레임 받은 시각(KST 기준 초, DB 시각과 같은 눈금)."""

    def __init__(self, ll, store, moving_fn):
        self.ll, self.store, self.moving_fn = ll, store, moving_fn
        self.last = None
        self.stat = {"ok": 0, "miss": 0, "err": None, "running": False, "moving": None, "ms": None}
        self._state = threading.Lock()
        self._next = self._moved = 0.0
        self._seen = collections.deque(maxlen=12)     # 최근 그림 지문
        self._times = collections.deque(maxlen=300)   # 최근 읽은 시각
        self._wide = []          # 최근 단면의 (x0, x1) — 판 실제 폭(고정 칸 나눔) 추정용

    def span(self):
        """판 실제 폭(카메라 px): 최근 600 단면 중 넓게 보인 것(폭 상위 30%)의 x0·x1 중앙값. 코일(판 폭)이 바뀌면 몇 분 안에 따라감."""
        w = self._wide
        if len(w) < 60:
            return None
        top = sorted(w, key=lambda r: r[1] - r[0])[int(len(w) * 0.7):]
        xa = sorted(r[0] for r in top)[len(top) // 2]
        xb = sorted(r[1] for r in top)[len(top) // 2]
        self.stat["span"] = [xa, xb]
        return (xa, xb)

    def start(self):
        threading.Thread(target=self._run, daemon=True).start()
        threading.Thread(target=self._reread, daemon=True).start()

    def _reread(self):
        """못 읽어서 보관해 둔 그림(data/miss) 다시 읽기(12/24): 노출을 올린 뒤 11:21부터 한 장도 못 읽던 판을 되살림.
        굵은 선으로 새로 읽히게 된 장면만 넣고, 날짜마다 어디까지 했는지 적어 두어 서버를 다시 켜도 두 번 넣지 않음. 실시간 읽기를 막지 않게 천천히."""
        try:
            time.sleep(20)
            root = os.path.join(os.path.dirname(self.store.path), "miss")
            now = time.strftime("%Y-%m-%d_%H%M%S", time.gmtime(time.time() + 9 * 3600))   # 켜진 뒤에 못 읽은 그림은 이미 새 방법으로 본 것
            n = got = 0
            for day in sorted(d for d in (os.listdir(root) if os.path.isdir(root) else []) if d >= REREAD_FROM):
                mark = os.path.join(root, day, "reread.txt")
                done = ""
                if os.path.exists(mark):
                    with open(mark, encoding="ascii") as f:
                        done = f.read().strip()
                base = calendar.timegm(time.strptime(day, "%Y-%m-%d"))
                for k, name in enumerate(sorted(x for x in os.listdir(os.path.join(root, day)) if x.endswith(".jpg"))):
                    if name <= done or day + "_" + name[:6] >= now:
                        continue
                    try:
                        with open(os.path.join(root, day, name), "rb") as f:
                            p = extract(f.read(), raw=True)
                        if p and p.get("bold"):
                            ts = base + int(name[:2]) * 3600 + int(name[2:4]) * 60 + int(name[4:6]) + int(name[7:10]) / 1000.0
                            self.store.add(ts, p)
                            got += 1
                    except Exception:  # noqa: BLE001  (깨진 그림 1장은 건너뜀)
                        pass
                    n += 1
                    self.stat["reread"] = [n, got]
                    if n % 20 == 0:
                        with open(mark, "w", encoding="ascii") as f:
                            f.write(name)
                    done = name
                    time.sleep(0.05)
                if done:
                    with open(mark, "w", encoding="ascii") as f:
                        f.write(done)
        except Exception as e:  # noqa: BLE001
            self.stat["rereadErr"] = str(e)[:80]

    def _run(self):
        """그림 받기 WORKERS개를 겹쳐 돌림. 라인이 움직이는 동안(멈춘 뒤 60초까지) 초당 FPS장, 서 있으면 1개가 초당 2장."""
        self.stat["running"] = True
        for k in range(1, WORKERS):
            threading.Thread(target=self._work, args=(k,), daemon=True).start()
        next_move_chk, next_prune = 0.0, time.time() + 60
        threading.Thread(target=self._work, args=(0,), daemon=True).start()
        while True:
            now = time.time()
            if now >= next_move_chk:
                try:
                    moving = bool(self.moving_fn())
                except Exception as e:  # noqa: BLE001
                    moving, self.stat["err"] = False, "line " + str(e)[:60]
                self.stat["moving"] = moving
                if moving:
                    self._moved = now
                next_move_chk = now + 5
            if now >= next_prune:
                try:
                    self.store.prune()
                except Exception as e:  # noqa: BLE001
                    self.stat["err"] = str(e)[:80]
                next_prune = now + 3600
            n = len([t for t in list(self._times) if now - t < 30])
            self.stat["fps"] = round(n / 30, 1)       # 최근 30초에 실제로 읽은 초당 장수(health에 보임)
            time.sleep(1)

    def _turn(self, rate):
        """다음 받을 차례를 기다림(모든 받기가 같은 시계를 나눠 써서 합쳐서 초당 rate장을 넘지 않음)."""
        with self._state:
            now = time.time()
            at = self._next = max(now, self._next + 1.0 / rate)
        if at > now:
            time.sleep(at - now)

    def _work(self, k):
        while True:
            try:
                fast = time.time() - self._moved < 60
                # 2026-12-16: PLC 기록상 멈춤이어도 저장 시간(기본 항상)에는 계속 저장(DB 지연·출발 직후 몇 초에 짧은 판이 통째로 비던 문제)
                if not fast and (k or not work_hours()):
                    time.sleep(1)
                    continue
                self._turn(FPS if fast else 2)
                # 2026-12-22: 카메라 원본을 먼저 읽음. 판정 그림은 초록 맞춤선이 레이저 위에 겹치고(12/22 한줌 화면 바뀜·노출 낮춤 뒤
                # 오늘 판 274장 중 233장 '레이저 없음'), 한줌이 '유휴'일 땐 아예 안 나옴(12/14·12/17). 원본이 없을 때만 판정 그림.
                body, fa = self.ll.grab("flatraw")
                src = "raw"
                if not body and k == 0:
                    body, inf = self.ll.frame("flat", hq=True)
                    fa, src = inf.get("frameAt"), "flat"
                if not body or not fa:
                    time.sleep(0.5)
                    continue
                hsh = hashlib.md5(body).digest()
                with self._state:
                    if hsh in self._seen:             # 같은 그림을 두 번 받으면 건너뜀
                        continue
                    self._seen.append(hsh)
                    span = self.span() if src == "raw" else None
                t = time.time()
                p = extract(body, raw=(src == "raw"), span=span)
                self.stat["ms"] = round((time.time() - t) * 1000)
                if not p:
                    with self._state:
                        self.stat["miss"] += 1
                        if src == "raw":
                            self.stat["rawMiss"] = self.stat.get("rawMiss", 0) + 1
                    self.store.keep_miss(fa + 9 * 3600, body)   # 레이저 선 못 찾은 원본 그림도 버리지 않고 보관(1초 1장)
                    continue
                ts = fa + 9 * 3600       # KST naive 초(DB 시각과 같은 눈금)
                self.store.add(ts, p)
                if src == "raw" and p.get("er") is not None and p["er"] < BELT_ER:
                    self.store.keep_shot(ts, body if len(body) < 90000 else self.ll._shrink(body))
                with self._state:
                    if not self.last or ts > self.last["ts"]:
                        self.last = dict(p, ts=ts)
                    self._times.append(fa)
                    self.stat["ok"] += 1
                    if src == "raw" and (p.get("er") is None or p["er"] < BELT_ER):   # 판 폭은 판 장면으로만(빈 벨트 제외)
                        self._wide.append((p["x0"], p["x1"]))
                        del self._wide[:-600]
                    if p.get("glare"):   # 조명 반사로 일부 열을 건너뛴 단면 수(health에 보임)
                        self.stat["glare"] = self.stat.get("glare", 0) + 1
                    if src == "raw":
                        self.stat["raw"] = self.stat.get("raw", 0) + 1
            except Exception as e:  # noqa: BLE001
                self.stat["err"] = str(e)[:80]
                time.sleep(2)
