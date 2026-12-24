# -*- coding: utf-8 -*-
"""표면 AI 카메라(흠집검사) 검출 사진이 '철판'인지 '컨베이어 벨트'인지 다시 보는 곳 (2026-12-24)

왜: 한줌은 면적 약 750px까지는 무엇이 찍혔든 DEFECT(결함)로, 그보다 크면 OBSTRUCTION_SUSPECTED(이물질의심)로 적는다(12/15~12/24 766건).
    그래서 빈 벨트에 붙은 테이프의 가장자리(약 700px)가 '결함'으로 남는다. 테이프는 당장 뗄 수 없음(사용자 12/24).
무엇을: 한줌 기록은 그대로 두고, 우리 화면에서만 아래 두 경우를 '철판 아님'으로 나눈다.
    belt = 결함 표시가 있는 높이의 화면 가운데가 '빈 벨트' 기준 그림과 같음(판은 벨트 폭 가운데를 반드시 덮으므로 판이 없다는 뜻)
    tape = 벨트의 테이프와 철판 앞·뒤 끝이 맞닿은 자리(테이프 바로 옆이 벨트, 반대쪽은 벨트가 아님),
           또는 오른쪽 테이프 조각이 철판 옆 끝 밖으로 삐져나와 보이는 자리
    near = 표시 둘레가 고른 철판 면이 아님: 장갑·사람·줄자 막대·판 가장자리·하얗게 날아간 조명 반사에 걸린 것(사용자 12/24 "불량 난 철판만 보여줘").
           진짜 흠집은 네모 안에 다 들어 있어 네모 바로 바깥이 고르다. 손이나 막대는 네모 밖으로 이어진다.
    None = 고른 철판 면 위의 표시 = 불량 의심으로 보여 줄 것.
    '이물질의심'도 같은 눈으로 본다(면적이 큰 진짜 흠집이 숨지 않게). 이때는 사람이 라인 안으로 들어온 장면을 더 뺀다.
시험(12/24, 눈으로 나눈 12/21~12/24 240건): 철판 위 표시 7건은 모두 남고, 233건 중 2건만 잘못 남음. 가짜 흠집 401개를 판에 그려 넣으면 345개(86%)가 남음.
못 하는 것: 하얗게 날아간 곳(가운데 조명, 흰 무광 판)과 그 바로 옆의 흠집은 사진에서 알 수 없다. '흠집 없음'이라는 뜻이 아니다.
한계: 12/15~12/24 사진으로 만들었다. 카메라·조명·벨트를 바꾸거나, 벨트처럼 보이는 푸른 회색 무광 판을 처음 작업하면 다시 확인할 것.
"""
import base64
import io
import math
import zlib

try:
    from PIL import Image
except Exception:  # noqa: BLE001
    Image = None

VER = 3                       # 규칙을 바꾸면 올릴 것(저장해 둔 결과를 다시 계산)
GW, GH = 64, 36               # 사진을 이 칸 수로 줄여서 봄(1칸 = 원본 20px)
R0, R1, C0, C1 = 5, 27, 16, 52            # 벨트가 보이는 칸(검사 영역 초록 틀 안쪽)
MID = range(25, 45)                       # 판이 있으면 반드시 덮는 가운데 칸
TAPES = ((0.235, 0.385), (0.695, 0.815))  # 벨트에 붙은 두 조각의 좌우 위치(사진 폭 비율)
_REF = zlib.decompress(base64.b64decode(
    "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"))  # 빈 벨트 기준 그림(17장 중간값, 값은 1/2로 줄임)


def _ref(r, c):
    i = ((r - R0) * (C1 - C0) + (c - C0)) * 3
    return _REF[i] * 2, _REF[i + 1] * 2, _REF[i + 2] * 2


def _median(v):
    v = sorted(v)
    return v[len(v) // 2] if v else 0


def _same_as_belt(px, rows, skip):
    """이 줄들의 가운데 칸 중 빈 벨트 기준과 같은 칸의 비율. 비교할 칸이 모자라면 None."""
    cells = [(r, c) for r in rows for c in MID if c not in skip and sum(_ref(r, c)) >= 105]
    if len(cells) < 12:
        return None
    g = _median([sum(px[c, r]) / sum(_ref(r, c)) for r, c in cells])     # 전체 밝기 차이만 맞춤
    if not 0.75 <= g <= 1.5:
        return 0.0
    ok = sum(1 for r, c in cells if all(abs(p - q * g) <= 14 + 0.25 * q * g for p, q in zip(px[c, r], _ref(r, c))))
    return ok / len(cells)


def _belt_colour(px, rows, skip, lit=0.5):
    """가운데 칸 중 벨트 색(푸른 회색)인 비율. 노출이 달라 기준 그림과 못 맞출 때 씀."""
    n = ok = total = 0
    for r in rows:
        for c in MID:
            if c in skip:
                continue
            a, b, d = px[c, r]
            total += 1
            if a + b + d < 60:            # 너무 어두운 칸은 색을 알 수 없음
                continue
            n += 1
            ok += b >= a * 0.97 and d >= a * 0.8
    return ok / n if n >= max(8, total * lit) else 0.0


def _on_belt(px, x, y, w, h):
    """표시의 위·아래·왼쪽·오른쪽 중 한 곳이라도 바로 옆이 빈 벨트인가. 사람이 든 철판이 벨트 위로 들어온 장면을 빼지 않으려는 것."""
    a, b, l, t = int(y * GH), int((y + h) * GH), int(x * GW), int((x + w) * GW)
    rows, cols = range(max(R0, a), min(R1, b + 1)), range(max(C0, l), min(C1, t + 1))
    for cells in ([(r, c) for r in (a - 3, a - 2) for c in cols], [(r, c) for r in (b + 2, b + 3) for c in cols],
                  [(r, c) for r in rows for c in (l - 3, l - 2)], [(r, c) for r in rows for c in (t + 2, t + 3)]):
        cells = [(r, c) for r, c in cells if R0 <= r < R1 and C0 <= c < C1 and sum(_ref(r, c)) >= 45]
        ok = 0
        for r, c in cells:
            p, q = px[c, r], _ref(r, c)
            ok += 0.6 * sum(q) <= sum(p) <= 1.7 * sum(q) and p[1] >= p[0] * 0.72 and p[2] >= p[0] * 0.6
        if cells and ok >= 0.7 * len(cells):
            return True
    return False


def _beside_plate(img, xr, y, h):
    """표시 바로 오른쪽 벨트 띠에 밝은 조각이 있고, 그 위아래 띠는 어두운 벨트 색인가(위아래로 길게 이어진 반사는 아님)."""
    q = img.resize((320, 180), Image.BOX).load()
    a, b = int(y * 180), int((y + h) * 180)
    cols = range(int(xr * 320) + 1, int(xr * 320) + 3)
    if a < 8 or b > 170:
        return False
    blob = max(sum(q[c, r]) for r in range(a, b + 1) for c in cols)
    for rows in (range(a - 7, a - 4), range(b + 5, b + 8)):
        v = [q[c, r] for r in rows for c in cols]
        m = [_median([p[i] for p in v]) for i in range(3)]
        if not (25 <= sum(m) <= 0.6 * blob and m[1] >= m[0] * 0.72 and m[2] >= m[0] * 0.45):
            return False
    return blob >= 240


def _even_around(px, x, y, w, h):
    """표시 네모 바로 바깥 한 바퀴가 고른 면인가(px = 320×180)."""
    x0, x1 = int(x * 320) - 3, math.ceil((x + w) * 320) + 3
    y0, y1 = int(y * 180) - 3, math.ceil((y + h) * 180) + 3
    path = ([(c, y0) for c in range(x0, x1)] + [(x1, r) for r in range(y0, y1)]
            + [(c, y1) for c in range(x1, x0, -1)] + [(x0, r) for r in range(y1, y0, -1)])
    v = [sum(px[c, r]) for c, r in path if 0 <= c < 320 and 0 <= r < 180]
    mid, lo, hi = _median(v), min(v), max(v)
    if hi >= 700 or hi > 3 * mid + 100 or lo < mid / 3 - 20:                # 700 = 거의 하얗게 날아간 밝기(최대 765)
        return False
    return max(abs(v[i] - v[i - 2]) for i in range(len(v))) <= 0.3 * mid + 50   # 손·막대·가장자리가 지나가면 한 곳에서 뚝 바뀜(조명은 서서히)


def _rails_seen(px):
    """벨트 양옆 쇠 레일이 다 보이는가. 사람이 몸을 넣으면 가려진다(px = 320×180)."""
    return all(sum(max(sum(px[c, r]) for c in range(a, b)) > 250 for r in range(20, 136)) >= 0.65 * 116 for a, b in ((64, 76), (262, 276)))


def classify(img, roi, big=False):
    """img = 사진(bytes 또는 PIL), roi = [x, y, w, h](0~1), big = 한줌 '이물질의심'(면적 큼).
    'belt' / 'tape' / 'near' / None(철판 면 위의 표시)."""
    if Image is None or not roi or any(v is None for v in roi):
        return None
    if isinstance(img, (bytes, bytearray)):
        img = Image.open(io.BytesIO(img))
    img = img.convert("RGB")
    px = img.resize((GW, GH), Image.BOX).load()
    x, y, w, h = (float(v) for v in roi)
    top, bot = int(y * GH), int(min(0.999, y + h) * GH)
    skip = set(range(int(x * GW) - 1, int((x + w) * GW) + 2))
    side = set(range(0, 29)) if x < 0.5 else set(range(44, GW))      # 테이프 빛 번짐이 닿는 가운데 가장자리
    up = [r for r in range(top - 4, top) if r >= R0]
    dn = [r for r in range(bot + 1, bot + 5) if r < R1]
    box = [r for r in range(top, bot + 1) if R0 <= r < R1]
    # ① 결함 표시 위·아래가 모두 빈 벨트
    parts = [_same_as_belt(px, p, skip) for p in (up, box, dn)]
    seen = [p for p in parts if p is not None]
    whole = _same_as_belt(px, range(R0, R1), skip)
    if len(seen) >= 2 and min(seen) >= 0.7 and (whole or 0) >= 0.5 and _on_belt(px, x, y, w, h):
        return "belt"
    # ② 테이프가 철판 끝과 맞닿은 자리: 테이프 쪽은 벨트, 반대쪽은 벨트가 아님
    if h <= 0.06 and any(a <= x and x + w <= b for a, b in TAPES):
        cols = range(int(x * GW), int((x + w) * GW) + 1)
        for near, far in ((up, dn), (dn, up)):
            near = sorted(near, key=lambda r: min(abs(r - top), abs(r - bot)))[:2]
            if len(near) < 2 or _belt_colour(px, near, side) < 0.8 or _belt_colour(px, far, side) > 0.4:
                continue
            row = sorted(sum(px[c, near[0]]) for c in MID if c not in side)
            if row[len(row) // 10] < 0.15 * row[len(row) // 2]:      # 벨트는 가운데가 고르게 보임(판에 비친 조명은 한 곳만 밝음)
                continue
            tape = _median([sum(px[c, r]) for r in near for c in cols])
            belt = _median([sum(px[c, r]) for r in near for c in MID])
            if tape >= 270 and tape >= 1.5 * belt:
                return "tape"
    # ②-1 왼쪽 테이프의 오른쪽 가장자리(철판이 가까이 있어 노출이 달라 ①로 못 본 것): 같은 높이의 가운데가 벨트 색
    if w <= 0.012 and 0.34 <= x <= 0.385 and h >= 0.05 and len(box) >= 2 and _belt_colour(px, box, side, 0.3) >= 0.8:
        tape = _median([sum(px[c, r]) for r in box for c in range(17, int(x * GW) - 1)])
        if tape >= 270 and tape >= 1.5 * _median([sum(px[c, r]) for r in box for c in MID]):
            return "tape"
    # ③ 철판 오른쪽 옆 끝 밖으로 오른쪽 테이프 조각이 삐져나와 보이는 자리
    if w <= 0.012 and 0.765 <= x and x + w <= TAPES[1][1] and _beside_plate(img, x + w, y, h):
        return "tape"
    # ④ 나머지: 표시 둘레가 고른 철판 면이어야 '불량 의심'
    q = img.resize((320, 180), Image.BOX).load() if img.size != (320, 180) else img.load()
    if not _even_around(q, x, y, w, h) or (big and not _rails_seen(q)):
        return "near"
    if big and w <= 0.02 and h >= 0.2 and 0.765 <= x and x + w <= 0.815:    # 철판 오른쪽 옆 끝을 따라 길게 잡힌 선
        return "near"
    if (_same_as_belt(px, sorted({*up, *box, *dn}), skip) or 0) >= 0.7 and (whole or 0) >= 0.5 and _on_belt(px, x, y, w, h):
        return "belt"                                                       # 벨트 위 얼룩(판이 가까워 노출이 달라진 장면)
    return None
