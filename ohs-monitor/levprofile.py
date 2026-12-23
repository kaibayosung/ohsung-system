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
import hashlib
import io
import os
import sqlite3
import threading
import time

try:
    from PIL import Image
except Exception:  # noqa: BLE001
    Image = None

N = 64                                   # 폭 방향 표본 수(판 폭 전체를 64칸)
REF_W = 1280                             # 좌표 기준 해상도
Y0 = int(os.environ.get("OHS_LASER_Y0", "262"))   # 레이저 찾는 세로 범위(판정 그림 기준, 아래 잔차 그래프·위 글씨 제외)
Y1 = int(os.environ.get("OHS_LASER_Y1", "408"))
X0, X1, STEP = 120, 1160, 4
FPS = float(os.environ.get("OHS_PROFILE_FPS", "5"))   # 중계가 위쪽에 묻는 최대 횟수(초당 5장)와 맞춤
KEEP_DAYS = 14
MISS_KEEP_DAYS = int(os.environ.get("OHS_MISS_KEEP_DAYS", "3"))   # 레이저 선 못 찾은 원본 그림 보관 일수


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


def _raw_cols(lum, cols, h, win, vs, glare):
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


BELT_ER = float(os.environ.get("OHS_BELT_ER", "0.33"))   # er 이 값 이상 = 빈 벨트(12/23 실측 벨트 0.43~0.64, 판 0.12~0.25)
EXT_MIN = int(os.environ.get("OHS_LASER_EXT_MIN", "24"))   # 판 끝 이어 읽기 최소 대비(r+g+b 합, 회색 약 8)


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
    # 2) 열마다 밝기 가중 중심
    pts = []
    glare = set()
    if raw:
        pts = _raw_cols(lum, cols, h, win, vs, glare)
        if pts is None:
            return None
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
    if raw and len(best) > 40:
        ext_l = _extend(best, lum, cols, h, vs, win, glare, -1)
        ext_r = _extend(best, lum, cols, h, vs, win, glare, +1)
        best = ext_l[::-1] + best + ext_r
        # 원본: 구간 양 끝 몇 열은 선이 흐리거나 판 밖(컨베이어)으로 걸쳐 높이가 1~3px 튐(12/22 녹화) → 양끝 3열(≈12px) 버림
        best = best[3:-3]
    # 판/빈 벨트 구분값(12/23): 빈 녹색 벨트는 선이 폭 전체에서 고르게 밝고, 거울 같은 철판은 가운데만 밝음
    # → 양끝 15% 대비 중앙값 ÷ 가운데 30% 대비 중앙값(벨트 ≈0.5↑, 판 ≈0.1~0.2). 폭으로 가르면 판 끝까지 읽은 뒤엔 판·벨트 폭이 같아짐
    nb_ = len(best)
    q = max(3, int(nb_ * 0.15))
    ends_ = sorted(p[2] for p in best[:q] + best[-q:])
    mid_ = sorted(p[2] for p in best[int(nb_ * 0.35):int(nb_ * 0.65)]) or [1]
    er = round(ends_[len(ends_) // 2] / max(1, mid_[len(mid_) // 2]), 3)
    # 4) 직선 맞춤(양 끝 5% 제외) → 높이
    k = max(1, int(len(best) * 0.05))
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
    if span and span[1] - span[0] > 50:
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
            "y": round((y0 + mys) / vs, 1), "slope": round(slope * s / vs, 5), "peak": round(ref / 3), "cols": len(best), "er": er if raw else None}


class Store:
    def __init__(self, path):
        os.makedirs(os.path.dirname(path), exist_ok=True)
        self.path = path
        self.lock = threading.Lock()
        c = self._c()
        c.execute("CREATE TABLE IF NOT EXISTS prof (ts REAL, x0 REAL, x1 REAL, y REAL, slope REAL, peak INT, h BLOB)")
        c.execute("CREATE INDEX IF NOT EXISTS prof_ts ON prof(ts)")
        try:   # 12/23: 판/빈 벨트 구분값(er) 칸 추가 — 예전 기록은 NULL
            c.execute("ALTER TABLE prof ADD COLUMN er REAL")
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
            c.execute("INSERT INTO prof (ts,x0,x1,y,slope,peak,h,er) VALUES (?,?,?,?,?,?,?,?)",
                      (ts, p["x0"], p["x1"], p["y"], p["slope"], p["peak"], hv, p.get("er")))
            c.commit()
            c.close()

    def between(self, t0, t1, limit=20000):
        with self.lock:
            c = self._c()
            rows = c.execute("SELECT ts,x0,x1,y,h FROM prof WHERE ts>=? AND ts<=? ORDER BY ts LIMIT ?", (t0, t1, limit)).fetchall()
            c.close()
        out = []
        for ts, x0, x1, y, hb in rows:
            a = array.array("h")
            a.frombytes(hb)
            out.append((ts, x0, x1, y, [v / 100 for v in a]))
        return out

    def kinds(self, t0, t1, limit=20000):
        """{ts: er} — 판/빈 벨트 구분값(12/23부터 기록, 벨트 ≈0.5, 판 ≈0.15). between()과 같은 범위."""
        with self.lock:
            c = self._c()
            rows = c.execute("SELECT ts,er FROM prof WHERE ts>=? AND ts<=? AND er IS NOT NULL ORDER BY ts LIMIT ?", (t0, t1, limit)).fetchall()
            c.close()
        return {round(ts, 2): er for ts, er in rows}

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

    def prune(self, keep_days=KEEP_DAYS):
        with self.lock:
            c = self._c()
            c.execute("DELETE FROM prof WHERE ts<?", (time.time() + 9 * 3600 - keep_days * 86400,))
            c.commit()
            c.close()
        try:
            root = os.path.join(os.path.dirname(self.path), "miss")
            old = time.strftime("%Y-%m-%d", time.gmtime(time.time() + 9 * 3600 - MISS_KEEP_DAYS * 86400))
            for name in os.listdir(root) if os.path.isdir(root) else []:
                if name < old:
                    import shutil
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
        self._last_frame_at = None
        self._last_hash = None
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

    def _run(self):
        self.stat["running"] = True
        next_move_chk, moving, next_prune = 0.0, False, time.time() + 60
        while True:
            try:
                now = time.time()
                if now >= next_move_chk:
                    try:
                        moving = bool(self.moving_fn())
                    except Exception as e:  # noqa: BLE001
                        moving, self.stat["err"] = False, "line " + str(e)[:60]
                    self.stat["moving"] = moving
                    next_move_chk = now + 5
                if now >= next_prune:
                    self.store.prune()
                    next_prune = now + 3600
                # 2026-12-16: PLC 기록상 멈춤이어도 저장 시간(기본 항상)에는 계속 저장(DB 지연·출발 직후 몇 초에 짧은 판이 통째로 비던 문제)
                if not moving and not work_hours():
                    time.sleep(2)
                    continue
                # 2026-12-22: 카메라 원본을 먼저 읽음. 판정 그림은 초록 맞춤선이 레이저 위에 겹치고(12/22 한줌 화면 바뀜·노출 낮춤 뒤
                # 오늘 판 274장 중 233장 '레이저 없음'), 한줌이 '유휴'일 땐 아예 안 나옴(12/14·12/17). 원본이 없을 때만 판정 그림.
                body, inf = self.ll.frame("flatraw", hq=True)
                src = "raw"
                if not body:
                    body, inf = self.ll.frame("flat", hq=True)
                    src = "flat"
                fa = inf.get("frameAt")
                hsh = hashlib.md5(body).digest() if body else None
                if body and fa and fa != self._last_frame_at and hsh != self._last_hash:   # 같은 그림을 두 번 받으면 건너뜀
                    self._last_frame_at, self._last_hash = fa, hsh
                    t = time.time()
                    p = extract(body, raw=(src == "raw"), span=self.span() if src == "raw" else None)
                    self.stat["ms"] = round((time.time() - t) * 1000)
                    if p:
                        ts = fa + 9 * 3600       # KST naive 초(DB 시각과 같은 눈금)
                        self.store.add(ts, p)
                        self.last = dict(p, ts=ts)
                        self.stat["ok"] += 1
                        if src == "raw" and (p.get("er") is None or p["er"] < BELT_ER):   # 판 폭은 판 장면으로만(빈 벨트 제외)
                            self._wide.append((p["x0"], p["x1"]))
                            del self._wide[:-600]
                        if p.get("glare"):   # 조명 반사로 일부 열을 건너뛴 단면 수(health에 보임)
                            self.stat["glare"] = self.stat.get("glare", 0) + 1
                        if src == "raw":
                            self.stat["raw"] = self.stat.get("raw", 0) + 1
                    else:
                        self.stat["miss"] += 1
                        if src == "raw":
                            self.stat["rawMiss"] = self.stat.get("rawMiss", 0) + 1
                        self.store.keep_miss(fa + 9 * 3600, body)   # 레이저 선 못 찾은 원본 그림도 버리지 않고 보관(1초 1장)
                time.sleep(max(0.05, 1.0 / FPS - (time.time() - now)))
            except Exception as e:  # noqa: BLE001
                self.stat["err"] = str(e)[:80]
                time.sleep(2)
