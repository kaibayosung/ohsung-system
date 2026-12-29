# -*- coding: utf-8 -*-
"""
절단 판 입체 (2026-12-11) — 실제로 잘린 판 1장마다 레이저 실측 표면을 보여 주는 새 서비스

기존 화면(flat-pc·flat-3tab 등)은 그대로 두고, 이 모듈이 /api/cut/* 와 /flat-cut 화면을 따로 제공한다.
기존 API(api/map·api/surface)의 계산은 바꾸지 않는다.

정확도를 위해 다시 짠 부분 (기존 계산과 다른 점)
1) 절단 장수
   - 기존: MOVELENSV가 100mm 넘게 줄면 무조건 '절단 1장' → 거꾸로 보내기(역송)·수동 리셋·머리 자르기까지 장수로 셈.
   - 새 규칙: 줄기 직전 값이 절단 길이에서 600mm 안(2초 샘플 사이 최대 이송 ≈ 500mm)이고, 줄어든 뒤 값이 600mm 미만일 때만 절단.
     12/10 QJ3CXB: 기존 282장 → 새 규칙 278장 = 작업지시(68+68+68+73) + 「처음부분 1장」. AU01729A: 279 → 262장(무게 환산 약 260장).
   - 코일 번호가 비어(0000…) 기록된 구간(QJ3CXB 2번째 박스 68장)도 시간 범위로 포함.
2) 시간 → 위치(mm)
   - PLC는 2~3초마다 1줄. 그 사이를 단순 직선으로 이으면 절단·정지·재출발이 낀 구간에서 수백 mm 틀어짐.
   - 새 계산: 정상 이송 속도(코일별 실측)를 구해, 절단은 '절단 길이까지 간 뒤 멈춤 → 다음 판 출발', 짧게 움직인 구간은
     앞·뒤 구간이 움직였는지로 '움직이다 섬'/'섰다가 출발'을 판단해 그 순간에 맞춰 놓는다. 역송(뒤로 보냄)은 위치도 뒤로.
     카운터만 0으로 되돌린 경우(수동 리셋)는 판이 움직이지 않은 것으로 본다.
3) 카메라 시각 ↔ PLC 시각 차이(지연)
   - 단면이 바뀌는 정도(판이 움직이면 레이저 모양이 변함)와 PLC 이송 여부가 가장 잘 맞는 시간 차이를 코일마다 찾는다(−3~+6초, 0.1초 간격).
     맞춤 정도가 약하면(평평한 판뿐이라 구분이 안 되면) 설정값(OHS_CUT_LAG_S, 기본 0) 사용 + 화면에 「미확인」.
4) 절단 나이프 ~ 레이저 거리
   - 2026-12-22 사용자 정정: 레이저는 나이프 '뒤'(적재 쪽) 2m, 거기서 1m 더 가면 쌓임. → OHS_CUT_CAM_MM 기본 −2000(음수 = 나이프 뒤).
     (12/11의 '코일 쪽 2m'는 잘못 전달된 것. 양수로 두면 예전 계산.)
   - 나이프 뒤일 때 판 하나가 레이저를 지나는 방식(판 길이 L > 2m):
     ① 붙어 있는 동안: 판 앞 끝 ~ (L−2m)까지는 아직 안 잘린 철판이 레벨러 이송으로 지나감 → 위치 = PLC 누적 − 2m
     ② 절단하느라 멈춤: 레이저는 판 (L−2m) 자리에 서 있음
     ③ 잘린 뒤: 나머지 2m는 컨베이어가 끌고 감(레벨러가 서도 계속 움직임) → 위치 = (L−2m) + 컨베이어 속도 × (재출발 뒤 시간)
       컨베이어 속도는 PLC에 없음 → OHS_CONV_MM_S, 없으면 레벨러 정상 이송 속도로 가정(화면에 '가정' 표시).
     12/10 AU01729A 카메라 기록 확인: 판마다 약 4.5초 '처진 상태'(오른쪽 끝 −1.4px)가 PLC 기준 판 앞 끝 도착(누적 2,000mm) ~ 절단 멈춤 끝과 맞음.
5) 판 표면
   - 멈춘 동안 같은 자리를 수십 장 찍은 단면은 1장으로 합침(한 자리만 무겁게 보이지 않게).
   - 50mm 칸마다 실측 단면의 중앙값. 빈 칸은 150mm 이하만 이어 그리고, 그보다 긴 빈 곳은 '측정 없음'으로 남김(지어내지 않음).
   - 판마다 측정 단면 수·덮은 비율·가장 긴 빈 곳을 함께 보여 준다.
"""
import bisect
import datetime as dt
import json
import math
import re
import threading
import time

import coilfix as CF

# 패치 기록(화면 머리에 「패치 날짜·시간」으로 보임). 고칠 때마다 맨 위 줄을 바꿈.
# 버전 기록: v1.0 첫 공개(12/10) · v1.1~1.3 장수=가공규격·매끈하게·태블릿 실시간 · v1.4 나이프~레이저 2m · v1.5 멈춤 제외
#            · v1.6 판마다 위치 맞춤·예측 포함(12/11 09:19 반영) · v1.7 버전·패치 시각 표시
PATCH = {"ver": "v1.7", "at": "2026-12-11 10:10", "note": "패치 시각 표시 · 판마다 '절단 멈춤'으로 위치 맞춤 · 예측 포함(빈칸 없이) · 나이프~레이저 2m"}

C = {}            # register()가 monitor_app의 도구를 넣어 줌
_lock = threading.Lock()
_memo = {}        # 코일 계산 결과(지난 작업은 오래, 진행 중은 짧게)
_flight = {}      # 코일별 계산 자물쇠: 같은 코일을 여러 화면이 동시에 물어도 계산은 한 번만
_took = {}        # 코일별 마지막 계산에 걸린 시간(초)
STALE_S = 60      # 진행 중 코일: 직전 결과가 이 시간 안이면 바로 주고 새 계산은 뒤에서
_calib = {}       # 코일별 기준면·시간 차(진행 중 코일은 2분마다만 다시 계산)
_last_lag = {}    # 마지막으로 확실히 맞춘 카메라↔PLC 시간 차
_last_off = {}          # 빈 벨트로 잰 카메라-PLC 시계 차이(그날 마지막 코일)

BIN_MM = 50
NOISE_PX = 0.4        # 칸 흔들림(중앙 절대 편차×1.48) 기준: 이보다 크면 그 받침 상태에서 그 칸은 판정에 안 씀
FILL_MAX_MM = 150
LAG_RANGE = (-3.0, 6.0)


def _env_f(name, dflt):
    try:
        return float(C["env"](name, str(dflt)) or dflt)
    except Exception:  # noqa: BLE001
        return float(dflt)


def _num(v):
    try:
        return float(v)
    except Exception:  # noqa: BLE001
        return None


def _ts(sec):
    return C["fmt"](dt.datetime(1970, 1, 1) + dt.timedelta(seconds=sec))


def _med(v):
    v = sorted(v)
    n = len(v)
    return 0.0 if not n else (v[n // 2] if n % 2 else (v[n // 2 - 1] + v[n // 2]) / 2)


def _pct(v, p):
    v = sorted(v)
    return v[min(len(v) - 1, max(0, int(round((len(v) - 1) * p))))] if v else None


# ───────────────────────── 작업지시(ERP) ─────────────────────────
def erp_info(coil):
    r = C["db"].q("SELECT product_name p,company_name c,specification s,process_rule r,original_weight w,status st,"
                  "DATE_FORMAT(started_at,'%Y-%m-%d %H:%i:%s') a,DATE_FORMAT(update_time,'%Y-%m-%d %H:%i:%s') u "
                  f"FROM erp_data WHERE product_name={C['lit'](coil)} ORDER BY id DESC LIMIT 1")
    if not r:
        return None
    e = r[0]
    spec = str(e.get("s") or "").upper().replace(" ", "")
    m = re.match(r"^([\d.]+)X([\d.]+)", spec)
    t = w = None
    if m:
        t, w = float(m.group(1)), float(m.group(2))
        if w < 20:               # 폭이 피트(3·4·5)로 적힌 규격
            w = round(w * 304.8, 1)
    rule = str(e.get("r") or "")
    counts = []
    for part in re.split(r"[,，\n]", rule):
        mm = re.search(r"나머지\s*\(\s*(\d+)\s*\)", part) or re.search(r"=\s*(\d+)\s*(?:장)?\s*$", part.strip())
        if mm:
            counts.append(int(mm.group(1)))
    extra = 1 if re.search(r"처음\s*부분\s*1\s*장", rule) else 0
    wt = _num(e.get("w"))
    est = None
    if t and w and wt:
        est = wt / (t * w * 7.85e-6)        # 무게 → 길이(mm), 비중 7.85
    ml = re.search(r"X\s*(\d{3,5}(?:\.\d+)?)(?![\d.])", rule)   # 가공규격의 절단 길이(예: 970.6X2438, 4X2438=68)
    rlen = float(ml.group(1)) if ml else None
    return {"coil": e.get("p"), "company": e.get("c"), "spec": e.get("s"), "rule": rule, "t": t, "wd": w, "weight": wt,
            "boxPlan": counts, "planTotal": (sum(counts) + extra) if counts else None, "headExtra": extra,
            "estLen": round(est) if est else None, "ruleLen": rlen,
            "estSheets": math.floor(est / rlen) if est and rlen else None, "status": e.get("st"), "started": e.get("a"), "updated": e.get("u")}


# ───────────────────────── PLC → 절단·위치 ─────────────────────────
def _window(coil, day):
    db, lit = C["db"], C["lit"]
    d0, d1 = day + " 00:00:00", (dt.datetime.strptime(day, "%Y-%m-%d") + dt.timedelta(days=1)).strftime("%Y-%m-%d") + " 00:00:00"
    a = db.q("SELECT DATE_FORMAT(MIN(TIMESTAMP),'%Y-%m-%d %H:%i:%s') a,DATE_FORMAT(MAX(TIMESTAMP),'%Y-%m-%d %H:%i:%s') b FROM LEVELING_DATA "
             f"WHERE COIL_ID={lit(coil)} AND TIMESTAMP>={lit(d0)} AND TIMESTAMP<{lit(d1)}")
    ts = [C["parse"](x[k]) for x in a for k in ("a", "b") if x.get(k)]
    ts += [C["parse"](f[k]) for f in CF.rows() if f["coil"] == coil and f["from"][:10] == day for k in ("from", "to")]   # 번호 없이 잘린 판(coilfix.py)
    if not ts:
        b = db.q("SELECT DATE_FORMAT(MIN(captured_at),'%Y-%m-%d %H:%i:%s') a,DATE_FORMAT(MAX(captured_at),'%Y-%m-%d %H:%i:%s') b "
                 f"FROM flatness_plate WHERE coil_id={lit(coil)} AND captured_at>={lit(d0)} AND captured_at<{lit(d1)}")
        ts = [C["parse"](x[k]) for x in b for k in ("a", "b") if x.get(k)]
    if not ts:
        return None
    return min(ts) - dt.timedelta(seconds=40), max(ts) + dt.timedelta(seconds=20)


def _rows(t0, t1):
    rows = C["db"].q("SELECT DATE_FORMAT(TIMESTAMP,'%Y-%m-%d %H:%i:%s') t,MOVELENSV mv,CUTLENSET cut,BOXIDX b,COIL_ID c,SPEEDSET sp "
                     f"FROM LEVELING_DATA WHERE TIMESTAMP BETWEEN {C['lit'](C['fmt'](t0))} AND {C['lit'](C['fmt'](t1))} ORDER BY TIMESTAMP")
    out = []
    for r in rows:
        f = CF.find(r["t"])
        if f:
            r["c"], r["b"] = f[0], str(f[1]).zfill(4)
        out.append({"t": C["esec"](C["parse"](r["t"])), "mv": _num(r.get("mv")) or 0.0, "cut": _num(r.get("cut")) or 0.0,
                    "b": r.get("b"), "c": (r.get("c") or "").strip(), "sp": _num(r.get("sp"))})
    return out


def is_cut(pm, pc, mv):
    """절단 1장: 직전 값이 절단 길이 600mm 안까지 왔고(2초 사이 최대 이송 ≈ 500mm), 줄어든 뒤 600mm 미만."""
    return pm - mv > 100 and 100 <= pc < 20000 and pm >= pc - 600 and mv < 600


def is_cut_sparse(pm, pc, mv, dtt, v):
    """PLC 줄이 드문 구간(3초 이상 간격)의 절단: 절단 길이까지 남은 이송 + 다음 판 이송이 그 사이에 갈 수 있는 거리 안이면 절단.
    12/24 09:47~09:57 간격이 2초 → 4~6초로 벌어져 101장 중 59장만 세던 것(직전 값·줄어든 값이 600mm를 넘음)."""
    return pm - mv > 100 and 100 <= pc < 20000 and max(0.0, pc - pm) + max(0.0, mv) <= v * (dtt + 1)


def build_track(coil, rows):
    """PLC 줄 → 움직임 매듭(시각, 누적 위치 mm)·절단 목록. 누적 위치 = 칼날을 지나간 판 길이."""
    # 다른 코일 번호(0000·빈 값 제외)가 섞이면 그 앞뒤로 자름
    own = [i for i, r in enumerate(rows) if r["c"] == coil]
    if own:
        blank = lambda c: (not c) or re.fullmatch(r"0+", c) is not None   # noqa: E731
        # 이 코일 번호가 다른 코일을 사이에 두고 여러 번 나오면, 한 장도 안 자른 맨 앞·맨 뒤 토막은 버림
        # (12/24 08:48 C-705 가 20초 잘못 찍힌 뒤 FPH14807C02 를 돌려, C-705 목록에 앞 코일 판 176장이 섞이던 것)
        runs = [[own[0], own[0]]]
        for i, k in zip(own, own[1:]):
            if any(rows[q]["c"] != coil and not blank(rows[q]["c"]) for q in range(i + 1, k)):
                runs.append([k, k])
            else:
                runs[-1][1] = k
        cut_in = lambda r: any(is_cut(rows[q]["mv"], rows[q]["cut"], rows[q + 1]["mv"]) for q in range(r[0], r[1]))   # noqa: E731
        if len(runs) > 1:
            has = [cut_in(r) for r in runs]
            if any(has):
                runs = runs[has.index(True):len(has) - has[::-1].index(True)]
            else:
                runs = runs[-1:]
        lo, hi = runs[0][0], runs[-1][1]
        # 절단 길이가 다르면 다음 코일 판(12/29 유창 3,000 뒤에 번호 없이 자른 2,000·2,700mm 10장이 유창에 붙던 것)
        same = lambda q, k: abs(rows[q]["cut"] - rows[k]["cut"]) <= 10   # noqa: E731
        lo0, hi0 = lo, hi
        while lo > 0 and blank(rows[lo - 1]["c"]) and same(lo - 1, lo0):
            lo -= 1
        while hi < len(rows) - 1 and blank(rows[hi + 1]["c"]) and same(hi + 1, hi0):
            hi += 1
        rows = rows[lo:hi + 1]
    if len(rows) < 2:
        return None
    # 정상 이송 속도(mm/s): 절단·리셋 없는 구간의 Δmv/Δt 상위 값(가속·감속 구간 제외)
    sp = []
    for a, b in zip(rows, rows[1:]):
        dtt, d = b["t"] - a["t"], b["mv"] - a["mv"]
        if 0 < dtt <= 4 and d > 30 and not is_cut(a["mv"], a["cut"], b["mv"]):
            sp.append(d / dtt)
    v = _pct(sp, 0.8) if len(sp) >= 5 else None
    spset = next((r["sp"] for r in rows if r["sp"]), None)
    if not v:
        v = (spset or 15) * 1000 / 60
    v = max(50.0, min(1500.0, v))
    D = [b["mv"] - a["mv"] for a, b in zip(rows, rows[1:])]
    gap = [b["t"] - a["t"] for a, b in zip(rows, rows[1:])]
    sparse = [sorted(gap[max(0, k - 5):k + 6])[len(gap[max(0, k - 5):k + 6]) // 2] >= 3 for k in range(len(gap))]   # 앞뒤 10줄 간격 중간값
    knots = [(rows[0]["t"], rows[0]["mv"])]
    done = 0.0                       # 지금 판 시작 위치(누적)
    L = rows[0]["mv"]
    cuts, resets = [], []
    for k, (a, b) in enumerate(zip(rows, rows[1:])):
        ta, tb = a["t"], b["t"]
        dtt = max(0.1, tb - ta)
        La = done + a["mv"]
        if is_cut(a["mv"], a["cut"], b["mv"]) or (sparse[k] and is_cut_sparse(a["mv"], a["cut"], b["mv"], dtt, v)):
            go1 = max(0.0, a["cut"] - a["mv"])           # 절단 길이까지 남은 이송
            go2 = max(0.0, b["mv"])                      # 다음 판 출발 후 이송
            t1, t2 = go1 / v, go2 / v
            if t1 + t2 > dtt:
                t1, t2 = dtt * t1 / (t1 + t2), dtt * t2 / (t1 + t2)
            tc = ta + t1
            Lc = La + go1
            knots.append((tc, Lc))
            knots.append((max(tc, tb - t2), Lc))
            done = Lc
            cuts.append({"t": tc, "t2": max(tc, tb - t2), "at": Lc, "cut": a["cut"], "b": a["b"], "c": a["c"], "row": k})
            L = done + b["mv"]
            knots.append((tb, L))
            continue
        d = b["mv"] - a["mv"]
        if d > v * dtt * 1.3 + 50 and d / v - dtt <= 4 and (not a["cut"] or b["mv"] <= a["cut"] + 5):
            # 12/24 대산 CR: DB가 느릴 때 앞 줄이 늦게 찍혀(2초에 780~925mm, 실제 이송은 2초에 540mm) '카운터만 바뀜'으로 잘못 보고 판을 세워 두던 것
            # → 뒤 줄에서 정상 속도로 거꾸로 그은 선까지 앞 위치를 당김(카메라가 본 판 앞 끝 도착과 0.3초 안에서 맞음)
            Lb, floor = La + d, cuts[-1]["t2"] if cuts else -1e18
            on = lambda t: Lb - v * (tb - t)   # noqa: E731
            low = None
            while len(knots) > 1 and knots[-1][0] > floor and knots[-1][1] < on(knots[-1][0]):
                low = knots.pop()
            if low:
                (t0, l0), (t1, l1) = knots[-1], low
                g0, g1 = l0 - on(t0), l1 - on(t1)          # 앞은 선 위(>=0), 뒤는 선 아래 → 만나는 점
                if g0 > 0 > g1:
                    f = g0 / (g0 - g1)
                    knots.append((t0 + (t1 - t0) * f, l0 + (l1 - l0) * f))
            knots.append((tb, Lb))
            L = Lb
            continue
        if abs(d) > v * dtt * 1.3 + 50:                  # 카운터만 바뀜(수동 리셋·머리 자르기) → 판은 그 자리
            if a["mv"] > 100 and b["mv"] < 600 and d < 0:
                resets.append({"t": ta, "at": La, "mv": a["mv"]})
            done = La - b["mv"]
            knots.append((tb, La))
            L = La
            continue
        if abs(d) < 1:
            knots.append((tb, La))
            continue
        tau = abs(d) / v
        if tau >= dtt * 0.85:
            knots.append((tb, La + d))
        else:
            prev_mv = k > 0 and abs(D[k - 1]) >= 1
            next_mv = k + 1 < len(D) and abs(D[k + 1]) >= 1
            if b["cut"] and abs(b["mv"] - b["cut"]) <= 2:      # 절단 길이까지 다 옴 = 칼질하느라 서 있음(다음 줄 값이 줄어드는 것은 절단이지 이동이 아님)
                next_mv, prev_mv = False, True
            if prev_mv and not next_mv:      # 움직이다 섰음 → 앞쪽에서 이동
                knots.append((ta + tau, La + d))
                knots.append((tb, La + d))
            elif next_mv and not prev_mv:    # 섰다가 출발 → 뒤쪽에서 이동
                knots.append((tb - tau, La))
                knots.append((tb, La + d))
            else:
                knots.append((tb, La + d))
        L = La + d
    # 진행 중(마지막 절단 뒤 이송)
    last = rows[-1]
    partial = None
    if last["mv"] > 50:
        partial = {"at0": done, "mv": last["mv"], "cut": last["cut"], "t": last["t"]}
    T = [x[0] for x in knots]
    Lv = [x[1] for x in knots]
    # 시각이 같은 매듭 정리(뒤 값이 이김)
    TT, LL = [], []
    for t, l in zip(T, Lv):
        if TT and t <= TT[-1]:
            LL[-1] = l
            continue
        TT.append(t)
        LL.append(l)
    return {"T": TT, "L": LL, "v": v, "spset": spset, "cuts": cuts, "resets": resets, "partial": partial,
            "t0": rows[0]["t"], "t1": rows[-1]["t"], "rows": len(rows)}


def pos_at(tr, t):
    T, L = tr["T"], tr["L"]
    i = bisect.bisect_left(T, t)
    if i <= 0:
        return L[0]
    if i >= len(T):
        return L[-1]
    a, b = T[i - 1], T[i]
    f = 0.0 if b == a else (t - a) / (b - a)
    return L[i - 1] + (L[i] - L[i - 1]) * f


def speed_at(tr, t, w=0.25):
    return abs(pos_at(tr, t + w) - pos_at(tr, t - w)) / (2 * w)


# ───────────────────────── 판(절단) 목록 · 박스 ─────────────────────────
def sheets_of(tr, erp, live=False, cam_mm=0.0):
    cuts = tr["cuts"]
    sheets = []
    for i, c in enumerate(cuts):
        ln = c["cut"]
        sheets.append({"i": i + 1, "t": c["t"], "t2": c.get("t2", c["t"]), "end": c["at"], "start": c["at"] - ln, "cut": ln, "bx": c["b"]})
    if live and cam_mm > 0:
        # 진행 중: 레이저는 칼날보다 cam_mm 앞 → 아직 안 잘린 판(칼날에 걸린 판, 그 다음 판)까지 레이저가 이미 보고 있음
        last = tr["cuts"][-1] if tr["cuts"] else None
        start = last["at"] if last else tr["L"][0]
        ln = (tr["partial"] or {}).get("cut") or (last or {}).get("cut") or 2438
        laser = tr["L"][-1] + cam_mm
        k = 0
        while start < laser and k < 4:
            sheets.append({"i": len(cuts) + 1 + k, "t": tr["t1"], "end": start + ln, "start": start, "cut": ln, "bx": None,
                           "partial": True, "fed": max(0.0, min(ln, laser - start)), "atKnife": k == 0})
            start += ln
            k += 1
    elif tr["partial"]:
        p = tr["partial"]
        sheets.append({"i": len(cuts) + 1, "t": p["t"], "end": p["at0"] + p["cut"], "start": p["at0"], "cut": p["cut"], "bx": None,
                       "partial": True, "fed": p["mv"]})
    # 박스: BOXIDX가 바뀌는 곳(빈 값도 하나의 묶음) — 값이 하나뿐이면 절단 길이가 바뀌는 곳
    vals = [s["bx"] for s in sheets if not s.get("partial")]
    use_box = len({v for v in vals if v not in (None, "", 0)}) >= 2 or (None in vals and len(set(vals)) >= 2)
    boxes, cur = [], None
    for s in sheets:
        if s.get("partial") and cur is not None:
            key = cur["key"]
        elif use_box:
            key = s["bx"]
        else:   # 박스 번호가 하나뿐 → 절단 길이가 3mm 넘게 바뀌면 새 박스(작은 보정값 변화는 같은 박스)
            key = cur["key"] if cur is not None and abs(s["cut"] - cur["cut"]) <= 3 else round(s["cut"])
        if cur is None or key != cur["key"]:
            cur = {"n": len(boxes) + 1, "key": key, "raw": s["bx"], "s1": s["i"], "s2": s["i"], "cut": s["cut"]}
            boxes.append(cur)
        cur["s2"] = s["i"]
        s["box"] = cur["n"]
    plan = (erp or {}).get("boxPlan") or []
    for bx in boxes:
        bx["count"] = sum(1 for s in sheets if s["box"] == bx["n"] and not s.get("partial"))
        bx["plan"] = plan[bx["n"] - 1] if bx["n"] - 1 < len(plan) else None
        if bx["n"] == 1 and (erp or {}).get("headExtra") and bx["plan"] is not None:
            bx["planNote"] = "처음부분 1장 포함"
    for s in sheets:
        bx = boxes[s["box"] - 1]
        top = max([x["i"] for x in sheets if x["box"] == bx["n"] and not x.get("partial")] or [s["i"]])
        s["fromTop"] = max(1, top - s["i"] + 1)      # 박스에 쌓인 순서: 마지막으로 잘린 판이 맨 위
    return sheets, boxes


# ───────────────────────── 단면 → 판 위치 ─────────────────────────
STRUCT_PX = 0.7


def _changes(P):
    """연속 단면 사이 모양 변화(px, 가운데 열 평균 절댓값 차이)."""
    out = []
    for a, b in zip(P, P[1:]):
        if b[0] - a[0] > 1.5:
            continue
        ha, hb = a[4], b[4]
        n = len(ha)
        lo, hi = max(2, n // 32), n - max(2, n // 32)
        # 모양이 있는(굴곡이 지나가는) 순간만: 판이 평평하면 움직여도 단면이 안 바뀌어 시간 맞춤에 도움이 안 됨
        sa = sorted(abs(ha[j - 1] + ha[j] + ha[j + 1]) / 3 for j in range(lo, hi))
        sb = sorted(abs(hb[j - 1] + hb[j] + hb[j + 1]) / 3 for j in range(lo, hi))
        if max(sa[int(len(sa) * 0.95)], sb[int(len(sb) * 0.95)]) < STRUCT_PX:
            continue
        # 3칸 평균으로 잡음을 줄인 뒤 열별 차이의 90% 값(가장자리 물결처럼 일부 열만 변해도 잡히게)
        dd = sorted(abs((hb[j - 1] + hb[j] + hb[j + 1]) - (ha[j - 1] + ha[j] + ha[j + 1])) / 3 for j in range(lo, hi))
        out.append(((a[0] + b[0]) / 2, dd[int(len(dd) * 0.9)] if dd else 0.0))
    return out


def _events(tr):
    """PLC 기준 판이 서는/출발하는 순간들."""
    T, L = tr["T"], tr["L"]
    ev, prev = [], None
    for k in range(1, len(T)):
        mv = abs(L[k] - L[k - 1]) / max(1e-3, T[k] - T[k - 1]) > 40
        if prev is not None and mv != prev:
            ev.append(T[k - 1])
        prev = mv
    return ev


def _lag_score(tr, ch, lag):
    mv, st = [], []
    for t, d in ch:
        (mv if speed_at(tr, t - lag) > 40 else st).append(d)
    if len(mv) < 30 or len(st) < 30:
        return None
    m1, m0 = sum(mv) / len(mv), sum(st) / len(st)
    v1 = sum((x - m1) ** 2 for x in mv) / len(mv)
    v0 = sum((x - m0) ** 2 for x in st) / len(st)
    return (m1 - m0) / math.sqrt((v1 + v0) / 2 + 1e-6)


def estimate_lag(tr, P, curve=None):
    """카메라 시각 − PLC 시각(초). 판이 서고 출발하는 순간 앞뒤 4초 안의 단면 변화로 맞춤.
    반환: (lag, 점수, 표본 수, 뚜렷함). 뚜렷함 = 최고 점수 − 2초 어긋났을 때 점수(클수록 확실)."""
    ev = _events(tr)
    ch = _changes(P)
    if ev:
        lo, hi = LAG_RANGE

        def near(t):   # 카메라 시각 t가 어떤 순간(PLC) + 시간 차 범위의 앞뒤 4초 안인지
            k = bisect.bisect_left(ev, t - hi - 4)
            return k < len(ev) and ev[k] <= t - lo + 4
        ch = [(t, d) for t, d in ch if near(t)]
    if len(ch) < 60:
        return None, 0.0, len(ch), 0.0
    lo, hi = LAG_RANGE
    sc = {}
    for s in range(int(round((hi - lo) / 0.1)) + 1):
        lag = round(lo + s * 0.1, 1)
        v = _lag_score(tr, ch, lag)
        if v is not None:
            sc[lag] = v
            if curve is not None:
                curve.append([lag, round(v, 3)])
    if not sc:
        return None, 0.0, len(ch), 0.0
    best = max(sc, key=sc.get)
    side = [sc.get(round(best + d, 1)) for d in (-2.0, 2.0)]
    side = [x for x in side if x is not None]
    sharp = sc[best] - (sum(side) / len(side) if side else 0.0)
    return best, round(sc[best], 2), len(ch), round(sharp, 2)


# ───────────────────────── 카메라에 보이는 '멈춤'으로 판마다 시각 맞춤 ─────────────────────────
# 12/10 AU01729A 실측: 판을 자르려고 라인이 서는 동안 레이저 선 전체가 약 1px 내려가고 양쪽 가장자리가 처짐(C자).
# 이 '멈춤 표시'가 판 1장마다 한 번씩 카메라에 찍힘(91번/PLC 절단 93번, 15:00~15:20) → 카메라 스스로 '지금 절단 중'을 앎.
# 이 순간을 PLC 절단 순간과 1:1로 짝지으면, 두 컴퓨터 시계 차이·카메라 지연과 상관없이 판마다 시각을 다시 맞출 수 있음.
def detect_events(P):
    """카메라 단면만으로 '멈춤(절단 중)' 구간 찾기 → [(시작, 끝, 단면 수)]."""
    if len(P) < 200:
        return []
    ys = [p[3] for p in P]
    e1 = [sum(p[4][-9:-2]) / 7 for p in P]
    e0 = [sum(p[4][2:9]) / 7 for p in P]
    # 평소(움직일 때) 값: 멈춤 단면이 많아도 끌려가지 않게 위쪽 분위수
    ym, m1, m0 = _pct(ys, 0.75), _pct(e1, 0.7), _pct(e0, 0.7)
    ev, cur = [], None
    for p, y, a, b in zip(P, ys, e1, e0):
        if y <= ym - 0.5 and (a <= m1 - 0.5 or b <= m0 - 0.5):
            if cur and p[0] - cur[1] <= 1.5:
                cur[1] = p[0]
                cur[2] += 1
            else:
                if cur:
                    ev.append(cur)
                cur = [p[0], p[0], 1]
    if cur:
        ev.append(cur)
    ev = [e for e in ev if e[2] >= 2]
    # 멈춤 앞뒤로 서서히 처지고 펴지는 단면까지(감속·재출발 중) 넓힘: 기준의 절반만 넘어도 이어 붙임(최대 2초)
    tsl = [p[0] for p in P]
    soft = [(y <= ym - 0.25) or (a <= m1 - 0.25) or (b <= m0 - 0.25) for y, a, b in zip(ys, e1, e0)]
    for e in ev:
        i = bisect.bisect_left(tsl, e[0])
        while i > 0 and soft[i - 1] and e[0] - tsl[i - 1] <= 2.0 and tsl[i] - tsl[i - 1] <= 1.5:
            i -= 1
        e0_ = tsl[i]
        k = bisect.bisect_right(tsl, e[1]) - 1
        while k < len(tsl) - 1 and soft[k + 1] and tsl[k + 1] - e[1] <= 2.0 and tsl[k + 1] - tsl[k] <= 1.5:
            k += 1
        e[0], e[1] = e0_, tsl[k]
    out = []
    for e in ev:                       # 3초 안으로 끊긴 것은 한 번의 멈춤
        if out and e[0] - out[-1][1] <= 3:
            out[-1] = [out[-1][0], e[1], out[-1][2] + e[2]]
        else:
            out.append(list(e))
    return out


def match_events(ev, tr, P):
    """카메라 멈춤 ↔ PLC 절단을 짝지음. 반환: (짝 [(카메라 가운데, PLC 멈춤 가운데)], 중앙 차이, 범위 안 절단 수) 또는 None."""
    cuts = tr["cuts"]
    if len(ev) < 8 or not cuts or not P:
        return None
    cm = [(c["t"] + c.get("t2", c["t"])) / 2 for c in cuts]
    em = [(a + b) / 2 for a, b, n in ev]
    off = []
    for x in em:
        k = min(range(len(cm)), key=lambda i: abs(cm[i] - (x)))
        if abs(cm[k] - x) <= 8:
            off.append(x - cm[k])
    if len(off) < 8:
        return None
    md = _med(off)
    pairs, used = [], set()
    for x in em:
        k = min(range(len(cm)), key=lambda i: abs(cm[i] + md - x))
        if abs(cm[k] + md - x) <= 4 and k not in used:
            used.add(k)
            pairs.append((x, cm[k]))
    pairs.sort()
    inr = sum(1 for c in cm if P[0][0] - md - 5 <= c <= P[-1][0] - md + 5)
    return pairs, md, inr


def make_tmap(pairs):
    """카메라 시각 → PLC 시각(앞뒤 짝 사이를 직선으로)."""
    ca = [a for a, b in pairs]
    def f(ts):
        i = bisect.bisect_left(ca, ts)
        if i <= 0:
            return ts - (pairs[0][0] - pairs[0][1])
        if i >= len(ca):
            return ts - (pairs[-1][0] - pairs[-1][1])
        (a1, b1), (a2, b2) = pairs[i - 1], pairs[i]
        if a2 - a1 > 120:   # 짝 사이가 너무 멀면(긴 멈춤 등) 가까운 쪽 차이 그대로
            return ts - ((a1 - b1) if ts - a1 < a2 - ts else (a2 - b2))
        return b1 + (ts - a1) / (a2 - a1) * (b2 - b1)
    return f


def conv_speed(tr):
    """잘린 판을 끌고 가는 컨베이어 속도(mm/s). PLC에 없어 설정값, 없으면 레벨러 정상 이송 속도로 가정."""
    v = _env_f("OHS_CONV_MM_S", 0)
    if v > 0:
        return v, True
    if tr.get("vc_est"):
        return tr["vc_est"], "est"      # 빈 벨트가 시작되는 시각(잘린 판 뒤 끝이 레이저를 지난 때)으로 잰 값
    return tr["v"], False


def laser_pos(tr, tp, cam_mm, cut_t2=None, vc=None):
    """PLC 시각 tp에 레이저 아래 있는 철판 자리(누적 좌표 mm)와 '붙어 있음' 여부. 판이 없으면 (None, None).
    cam_mm > 0: 레이저가 나이프보다 코일 쪽(예전 가정). cam_mm < 0: 나이프 뒤 −cam_mm(12/22 사용자 확인)."""
    pos = pos_at(tr, tp)
    if cam_mm >= 0:
        return pos + cam_mm, True
    D = -cam_mm
    cuts = tr["cuts"]
    t2s = cut_t2 if cut_t2 is not None else [c["t2"] for c in cuts]
    k = bisect.bisect_right(t2s, tp) - 1          # tp 전에 끝난 마지막 절단
    last_end = cuts[k]["at"] if k >= 0 else None
    c_att = pos - D
    if last_end is None or c_att >= last_end:     # 레이저 아래가 아직 안 잘린 철판(레벨러 이송으로 움직임)
        return c_att, True
    # 잘린 판 k가 컨베이어로 지나가는 중
    Lk = cuts[k]["cut"]
    rp = (tr.get("rear") or {}).get(k)
    if rp and rp - cuts[k]["t2"] > 0.3:
        # 카메라가 본 '빈 벨트 시작'(= 이 판 뒤 끝이 레이저를 지난 때)까지 남은 D를 고르게 나눔 — 컨베이어 속도 가정 없이
        u = (Lk - D) + D * (tp - cuts[k]["t2"]) / (rp - cuts[k]["t2"])
    else:
        u = (Lk - D) + (vc or tr["v"]) * (tp - cuts[k]["t2"])
    if 0 <= u <= Lk:
        return last_end - Lk + u, False
    return None, None


EDGE_TRIM = 14   # px — 판 끝에서 선이 끝나는 자리(가장자리 몇 열은 선 끝 번짐·판 끝 단면)라 판정에 쓰지 않음(약 30mm)


def _belt_split(P, kinds=None, wd=None):
    """판 사이 빈 벨트 장면 골라내기. 12/23 확인: 레이저가 나이프 뒤 컨베이어 위라 잘린 판이 빠져나간 뒤 다음 판 앞 끝이
    올 때까지(한 주기 10초 중 약 3초) 레이저가 빈 파란 벨트를 비춤. 벨트는 판보다 넓고(712px vs 572px) 무늬 없이 고르게 보여
    선이 벨트 폭 끝까지 잡힘 → 이 장면을 판으로 넣으면 판 앞쪽에 벨트 모양(끝 꺼짐)이 들어가고, 판 폭 칸도 벨트 폭으로 잡힘.
    반환: (판 장면만, 빈 벨트 구간 [(시작, 끝, 장면 수)], 정보) — 폭이 두 무리로 뚜렷이 나뉠 때만 나눔."""
    if len(P) < 100:
        return P, [], None
    ws = [p[2] - p[1] for p in P]
    bw = _pct(ws, 0.95)
    if not bw or bw <= 0:
        return P, [], None
    how = "width"
    nk = sum(1 for p in P if round(p[0], 2) in kinds) if kinds else 0
    if kinds and nk < len(P) * 0.5 and nk >= len(P) * 0.1:
        # 12/23 13시: 코일 앞부분(이어 읽기 전, er 없음)과 뒷부분(er 있음)이 섞여 er 비율이 50% 아래 → 폭 방식으로 떨어져
        # 나누기 실패(판도 넓게 읽혀 폭으로 구분 안 됨). 장면마다 er 있으면 er, 없으면 폭(벨트 폭 98.5% 이상 = 읽기 범위 끝까지 = 벨트)으로 가름.
        thr = _env_f("OHS_BELT_ER", 0.33)
        belt = [(kinds[round(p[0], 2)] >= thr) if round(p[0], 2) in kinds else (w >= bw * 0.985) for p, w in zip(P, ws)]
        how = "er+width"
    elif kinds and nk >= len(P) * 0.5:
        # 12/23 정정: 판 끝 약한 선까지 읽게 된 뒤(levprofile 이어 읽기)에는 판과 벨트 선 폭이 같아짐 → 폭 대신
        # 선 밝기 모양(er = 양끝 대비 ÷ 가운데 대비: 벨트 0.43~0.64 고르게 밝음, 철판 0.12~0.25 가운데만 밝음)으로 가름
        thr = _env_f("OHS_BELT_ER", 0.33)
        belt = [kinds.get(round(p[0], 2), 0) >= thr for p in P]
        how = "er"
    else:
        belt = [w >= bw * 0.88 for w in ws]     # 예전 기록(er 없음): 판(벨트의 약 80%)과 벨트 사이 — 섞인 장면도 뺌
    # 12/24: 선이 철판 폭보다 12cm 넘게 넓으면 철판일 수 없음 = 빈 벨트. 노출을 올린 뒤 벨트 장면만 읽힌 C-705(폭 1,040)에서
    # 벨트 위 선(약 1,240mm)이 판 모양으로 들어가 '솟음'까지 표시되던 것
    wmax = (wd + 120) / _env_f("OHS_LASER_MM_PX", 1.70) if wd and wd > 300 else None
    over = [bool(wmax) and w > wmax for w in ws]
    belt = [b or o for b, o in zip(belt, over)]
    frac = sum(belt) / len(belt)
    rest = [w for w, b in zip(ws, belt) if not b]
    # 12/23: er로 가를 때는 장면마다 직접 판단하므로 빈 벨트 비율 상한을 넓힘 — 라인이 오래 선 날(11:43~12:31 빈 벨트만)
    # 벨트 비율이 0.6을 넘어 나누기를 통째로 건너뛰어, 벨트 장면이 판에 섞이고 시각 맞춤도 사라졌던 것
    hi = 0.6 if how == "width" else 0.95
    if frac > hi and sum(over) > len(over) * 0.5:      # 거의 다 폭으로 확인된 벨트 → 판으로 돌려보내지 않음
        return ([p for p, b in zip(P, belt) if not b], [],
                {"frac": round(frac, 2), "beltW": round(bw), "plateW": round(_med(rest)) if rest else 0, "gaps": 0, "by": "wide", "erPct": round(nk / len(P) * 100)})
    if not rest or not (0.05 <= frac <= hi) or (how == "width" and _med(rest) > bw * 0.9):
        return P, [], None
    gaps, cur = [], None
    for p, b in zip(P, belt):
        if b:
            if cur and p[0] - cur[1] <= 1.5:
                cur[1] = p[0]
                cur[2] += 1
            else:
                if cur:
                    gaps.append(tuple(cur))
                cur = [p[0], p[0], 1]
    if cur:
        gaps.append(tuple(cur))
    gaps = [g for g in gaps if g[2] >= 2]
    return [p for p, b in zip(P, belt) if not b], gaps, {"frac": round(frac, 2), "beltW": round(bw), "plateW": round(_med(rest)), "gaps": len(gaps), "by": how, "erPct": round(nk / len(P) * 100)}


def _arrive_times(tr, cam_mm):
    """판마다 앞 끝이 레이저에 닿는 PLC 시각(나이프 뒤 D: 앞 절단 끝 위치 + D 를 보냈을 때) = 빈 벨트가 끝나는 때."""
    D = -cam_mm
    T, L = tr["T"], tr["L"]
    out = []
    for c in tr["cuts"]:
        coord = c["at"] + D
        i = bisect.bisect_left(L, coord)
        if 0 < i < len(L) and L[i] > L[i - 1]:
            out.append(T[i - 1] + (coord - L[i - 1]) / (L[i] - L[i - 1]) * (T[i] - T[i - 1]))
    return out


def gap_anchor(tr, gaps, cam_mm):
    """빈 벨트 끝(카메라) ↔ 다음 판 앞 끝 도착(PLC) 짝짓기 + 빈 벨트 시작으로 컨베이어 속도 재기.
    반환: (짝 [(카메라, PLC)], 시계 차 중앙값, 컨베이어 속도 mm/s 또는 None) 또는 None."""
    if cam_mm >= 0 or len(gaps) < 6:
        return None
    ar = _arrive_times(tr, cam_mm)
    if len(ar) < 6:
        return None
    ge = [g[1] for g in gaps]
    off = []
    for x in ge:
        k = min(range(len(ar)), key=lambda i: abs(ar[i] - x))
        if abs(ar[k] - x) <= 8:
            off.append(x - ar[k])
    if len(off) < 6:
        return None
    md = _med(off)
    pairs, used = [], set()
    for x in ge:
        k = min(range(len(ar)), key=lambda i: abs(ar[i] + md - x))
        if abs(ar[k] + md - x) <= 2.5 and k not in used:
            used.add(k)
            pairs.append((x, ar[k]))
    pairs.sort()
    if len(pairs) < 6:
        return None
    # 컨베이어 속도: 잘린 판 뒤 끝(절단 때 나이프 자리)이 D를 가서 레이저를 지나면 빈 벨트 시작
    tm = make_tmap(pairs)
    t2s = [c["t2"] for c in tr["cuts"]]
    vs = []
    for g in gaps:
        tp = tm(g[0])
        k = bisect.bisect_right(t2s, tp) - 1
        if k >= 0 and tp - t2s[k] > 0.3:
            v = -cam_mm / (tp - t2s[k])
            if 150 <= v <= 3000:
                vs.append(v)
    vc = round(_med(vs)) if len(vs) >= 5 else None
    return pairs, md, vc


def assign(tr, P, lag, cam_mm, stats=None, tmap=None, events=None, sig=None):
    """단면마다 (판 위치 mm, 이동 중 여부). 판이 서 있는 동안(절단 중) 찍힌 단면은 뺌:
    12/10 실측 — 절단하느라 서 있는 3~4초 동안은 카메라 쪽 가장자리가 −1.2px 처지고 레이저 선 전체가 1px 내려감
    (판이 움직일 때는 0 근처) → 판 모양이 아니라 '서 있을 때 상태'라 모든 판 양 끝에 가짜 꺼짐이 생김."""
    out = []
    still = conv = gone = 0
    evs = [e[0] - 0.3 for e in events or []]
    t2s = [c["t2"] for c in tr["cuts"]]
    vc = conv_speed(tr)[0]
    for ts, x0, x1, y, h in P:
        tp = tmap(ts) if tmap else ts - lag
        if tp < tr["T"][0] - 5 or tp > tr["T"][-1] + 5:
            continue
        c, att = laser_pos(tr, tp, cam_mm, t2s, vc)
        if c is None:                    # 잘린 판이 이미 지나갔고 다음 판 앞 끝은 아직 안 옴 → 레이저 아래 판 없음
            gone += 1
            continue
        k = bisect.bisect_right(evs, ts) - 1
        in_ev = k >= 0 and ts <= events[k][1] + 0.3
        if not att:                      # 컨베이어가 끄는 잘린 판: 레벨러가 서 있어도 움직임(PLC 정지로 빼지 않음)
            conv += 1
            # 단, 카메라가 '멈춤 모양'(절단 직후 처짐)을 보고 있으면 멈춤과 같이 다룸 — 12/10 실측: 재출발 뒤 약 1초까지 오른쪽 끝 −1.2px
            stop = in_ev
        else:
            stop = in_ev or speed_at(tr, tp) <= 40   # 카메라 멈춤 구간(앞뒤 0.3초) 또는 PLC 정지
        if stop:
            still += 1
            if not sig:
                continue
            # 멈춰 있을 때 모양(코일 평균 '멈춤 − 움직임' 차이)을 빼서 그 자리 판 모양을 추정
            out.append([c, [hv - sv for hv, sv in zip(h, sig)], ts, False])
            continue
        out.append([c, h, ts, True])
    if stats is not None:
        stats["still"] = still
        stats["moving"] = len(out)
        stats["conv"], stats["gone"] = conv, gone
    # 같은 자리(5mm 안) 연속 단면 → 중앙값 1개
    merged, grp = [], []
    def flush():
        if not grp:
            return
        sgn = 1 if any(g[3] for g in grp) else -1      # 음수 = 멈춤 보정(예측) 단면
        if len(grp) == 1:
            merged.append((grp[0][0], grp[0][1], grp[0][2], sgn))
        else:
            n = len(grp[0][1])
            merged.append((_med([g[0] for g in grp]), [round(_med([g[1][j] for g in grp]), 2) for j in range(n)], grp[0][2], sgn * len(grp)))
    for r in out:
        if grp and abs(r[0] - grp[-1][0]) <= 5 and r[2] - grp[-1][2] < 3 and r[3] == grp[-1][3]:
            grp.append(r)
        else:
            flush()
            grp = [r]
    flush()
    return merged


def _tilt_ref(P, slopes):
    """_untilt이 비교할 코일 중앙값(기울기, 높이, 왼쪽 끝, 오른쪽 끝). 지나가는 판(passing)도 같은 기준으로 봄."""
    S = [slopes.get(round(p[0], 2)) for p in P]
    if len(P) < 100 or any(x is None for x in S):
        return None
    wide = sorted(P, key=lambda p: p[2] - p[1])[int(len(P) * 0.7):]
    return _med(S), _med([p[3] for p in P]), _med([p[1] for p in wide]), _med([p[2] for p in wide])


def _untilt(P, slopes, ref=None):
    """단면은 직선을 뺀 모양으로 저장됨 → 한쪽 옆이 통째로 들리면 그만큼 기울기로 빠져 실제보다 작게(또는 반대쪽이 솟은 것처럼) 나옴.
    12/24 녹화: 작업자 쪽이 들린 54·55·61장째가 '카메라 쪽 +1.5~1.8'로 나왔음. 평평한 판은 기울기·높이가 장면마다 거의 같으므로
    (폭 전체에서 ±0.3px) 코일 중앙값과의 차이만 되돌림.
    양쪽 끝이 같은 방향으로 함께 움직인 만큼은 뺌: 절단 순간 판이 통째로 떠오른 것이지 휜 것이 아님
    (12/23 9번째 판 11:24:00~02 선 전체가 3px 떠올라 앞쪽이 양 끝 다 빨갛게 나왔음)."""
    Q = [(p, slopes.get(round(p[0], 2))) for p in P]
    ref = ref or _tilt_ref(P, slopes)
    if not ref or any(s is None for _, s in Q):
        return P
    ms, my, A, B = ref
    out = []
    for (ts, x0, x1, y, h), s in Q:
        n, xm = len(h), (x0 + x1) / 2
        la, lb = -(y - my) - (s - ms) * (A - xm), -(y - my) - (s - ms) * (B - xm)      # 양 끝이 들린 높이
        up = min(la, lb) if la > 0 and lb > 0 else max(la, lb) if la < 0 and lb < 0 else 0.0
        out.append((ts, x0, x1, y, [v + la - up + (lb - la) * j / (n - 1) for j, v in enumerate(h)]))
    return out


def _drop_mixed(P, gaps, info, slopes, near=0.45, thr=0.8):
    """판 앞·뒤 끝이 레이저를 지나는 순간 철판과 벨트가 한 장면에 같이 찍힌 단면 빼기. 12/24 녹화(61장)에서 이런 장면이
    −1.2~+1.7px 가짜 휨을 만듦: ① 선이 벨트 폭까지 이어진 장면 ② 빈 벨트 바로 옆 장면인데 그 안쪽 장면과 모양이 크게 다른 것.
    판 모서리가 정말 들리면 안쪽 장면에도 이어서 보이므로 남음. 기울기 되돌리기(_untilt)도 여기서 함. 반환: (단면, 뺀 수)"""
    bw, pw = (info or {}).get("beltW") or 0, (info or {}).get("plateW") or 0
    if bw - pw >= 20:
        Q = [p for p in P if p[2] - p[1] <= (bw + pw) / 2]
    else:
        Q = list(P)
    Q = _untilt(Q, slopes)
    ts = [p[0] for p in Q]
    bad = set()

    def far(u, v):                                 # 두 장면의 모양 차이(3칸 평균의 최대)
        return max(abs(u[x - 1] + u[x] + u[x + 1] - v[x - 1] - v[x] - v[x + 1]) / 3 for x in range(1, len(u) - 1))

    for a, b, _ in gaps or []:
        k = bisect.bisect_left(ts, a) - 1          # 벨트가 보이기 바로 앞 장면(판 뒤 끝)
        q = bisect.bisect_right(ts, b)             # 벨트 바로 뒤 장면(다음 판 앞 끝)
        for i, j, d in ((k, k - 1, a - ts[k] if k >= 0 else 9), (q, q + 1, ts[q] - b if q < len(ts) else 9)):
            if d > near or not (0 <= j < len(Q)) or abs(ts[i] - ts[j]) > near:
                continue
            u, v = Q[i][4], Q[j][4]
            if far(u, v) > thr:
                bad.add(i)
            # 끝에서 두 번째 장면도 그 안쪽 장면과 크게 다르면 뺌(12/24 FPH14807C02 15·100번째: 앞 끝 20cm의 한 줄만 1.7, 10cm 안쪽은 0.2).
            # 정말 들린 끝(같은 코일 172~177번째 2.2 → 1.9 → 1.6)은 안쪽으로 이어지므로 남음
            g = 2 * j - i
            if 0 <= g < len(Q) and abs(ts[j] - ts[g]) <= near and far(v, Q[g][4]) > thr:
                bad.update((i, j))
    return [p for i, p in enumerate(Q) if i not in bad], len(P) - len(Q) + len(bad)


BELT_ROUND_S = 10.5     # 컨베이어 벨트 한 바퀴(초). 12/24 녹화 97번 중 95번이 10.2~10.9초 간격


def _belt_lump(P, Pbelt, slopes, seen=None):
    """벨트의 볼록한 곳(이음·덧댄 테이프)이 레이저 밑을 지날 때 판 옆이 들려 휜 것처럼 보이는 장면 빼기.
    12/24 FPH14807C02: 현장은 '좋다'인데 59장 중 28장이 휜 판으로 나옴 → 들림이 판 자르는 간격(8~12초로 들쭉날쭉)이 아니라 정확히 벨트
    한 바퀴마다, 판이 없는 빈 벨트에서도 같은 때에 나옴 = 판이 아니라 벨트. 같은 쪽 들림이 한 바퀴 앞이나 뒤에도 있을 때만 뺌
    (판에만 있는 들림·계속 이어지는 웨이브는 남음). 반환: (남은 단면, 뺀 수, 벨트가 볼록했던 때 수)"""
    if len(P) < 60:
        return P, 0, 0
    per = _env_f("OHS_BELT_ROUND_S", BELT_ROUND_S)
    n = len(P[0][4])
    sides = ((range(2, 7), 1.0), (range(n - 7, n - 2), 0.45))
    seq = []
    for q, isb in ((P, False), (_untilt(Pbelt, slopes) if len(Pbelt) >= 30 else [], True)):
        if not q:
            continue
        e = [[_med([p[4][j] for j in js]) for p in q] for js, _ in sides]
        m = [_med(v) for v in e]
        seq += [(p[0], e[0][i] - m[0], e[1][i] - m[1], isb) for i, p in enumerate(q)]
    seq.sort()
    cut, cnt = [], 0
    for sd, (_, thr) in enumerate(sides):
        ev = []                                   # [시작, 끝, 가장 높은 값]
        for r in seq:
            if r[1 + sd] > thr:
                if ev and r[0] - ev[-1][1] <= 1.0:
                    ev[-1][1], ev[-1][2] = r[0], max(ev[-1][2], r[1 + sd])
                else:
                    ev.append([r[0], r[0], r[1 + sd], []])
                ev[-1][3].append(r[1 + sd])
        # 혼자 떨어져 시작한 들림만 봄: 앞 들림에 4초 안으로 이어 나오면 판이 흔들리거나 판 자체의 웨이브라 건드리지 않음
        iso = [e for i, e in enumerate(ev) if (i == 0 or e[0] - ev[i - 1][1] > 4)
               and (e[1] - e[0] > 2.5 or i == len(ev) - 1 or ev[i + 1][0] - e[1] > 4)]
        # 벨트가 도는 시각으로 맞춤: 볼록한 곳이 레이저 밑에 온 채 라인·벨트가 서면 들림이 몇 분씩 이어짐(12/24 C-705 3·5·10·11번째).
        # 그래서 길이가 아니라 '시작한 때'가 앞 들림의 시작 + 벨트 한 바퀴(두 바퀴)인지로 봄. 판을 자르며 잠깐 서는 만큼(약 1.5초) 늦어질 수 있음
        for e in iso:
            lng = e[1] - e[0] > 2.5
            for o in iso:
                d = e[0] - o[0]
                if o is e or (o[1] - o[0] > 2.5 and (lng or d > 0)) or not any(-0.4 - 0.1 * k <= abs(d) - k * per <= 1.6 + 0.2 * (k - 1) for k in (1, 2)):
                    continue
                if lng and (d < 0 or not (0.5 * o[2] <= _med(e[3]) <= 1.8 * o[2])):
                    continue
                cnt += 1
                cut.append((e[0] - 0.2, e[1] + 0.2))
                break
    more = _lump_more(seq, cut, P, Pbelt, slopes, per)
    cut += more
    cnt += len(more)
    if not cut:
        return P, 0, 0
    cut.sort()
    if seen is not None:
        seen[:] = cut
    st = [c[0] for c in cut]
    far = []
    hi = -1e18
    for c in cut:
        hi = max(hi, c[1])
        far.append(hi)
    out = [p for p in P if not (lambda k: k >= 0 and p[0] <= far[k])(bisect.bisect_right(st, p[0]) - 1)]
    return out, len(P) - len(out), cnt


def _lump_more(seq, cut, P, Pbelt, slopes, per, hi=2.0, lo=0.5):
    """_belt_lump가 놓친 작업자 쪽 볼록한 곳 더 찾기(12/24 FPH14807C02). 이미 찾은 볼록한 곳의 모양(폭 방향)·높이를 본보기로,
    ① 92번째: 바로 옆의 작은 흔들림 때문에 '혼자 떨어진 들림'이 아니라고 본 것 → 앞이나 뒤 한 바퀴에 같은 모양이 있으면 뺌
    ② 99번째: 10분 섰다가 다시 돌아 앞뒤 한 바퀴를 못 맞춘 것 → 한 바퀴 안에 다른 볼록한 곳이 하나도 없으면(벨트 한 바퀴에 꼭 한 번 나옴) 이것이 그것
    ③ 127번째: 볼록한 곳의 끝자락 한 줄이 남은 것 → 들림이 lo 아래로 내려갈 때까지(0.6초까지) 이어서 뺌
    모양이 본보기와 다르거나 1.6초보다 긴 들림(판 자체의 웨이브)은 건드리지 않음. 반환: [(시작, 끝)]"""
    T = [r[0] for r in seq]
    shp = {round(p[0], 3): p[4] for p in P}
    shp.update({round(p[0], 3): p[4] for p in (_untilt(Pbelt, slopes) if len(Pbelt) >= 30 else [])})
    n = len(P[0][4])
    flat = [_med([p[4][j] for p in P]) for j in range(n)]
    ev = []                                        # 높은 부분(hi 넘는 곳)만으로 묶은 들림 [시작, 끝, 높이, 그때 모양]
    for r in seq:
        if r[1] > hi:
            if ev and r[0] - ev[-1][1] <= 0.6:
                ev[-1][1] = r[0]
            else:
                ev.append([r[0], r[0], 0, None])
            if r[1] > ev[-1][2]:
                ev[-1][2], ev[-1][3] = r[1], [v - f for v, f in zip(shp[round(r[0], 3)], flat)]
    inside = lambda t: any(a <= t <= b for a, b in cut)          # noqa: E731
    known = [e for e in ev if inside(e[0]) and e[1] - e[0] <= 1.6]
    if len(known) < 6:
        return []
    top = _med([e[2] for e in known])
    tpl = [_med([e[3][j] for e in known]) for j in range(n)]

    def like(h):                                   # 본보기 모양과 닮은 정도(상관)
        ma, mb = sum(h) / n, sum(tpl) / n
        a, b = [v - ma for v in h], [v - mb for v in tpl]
        d = (sum(v * v for v in a) * sum(v * v for v in b)) ** 0.5
        return sum(x * y for x, y in zip(a, b)) / d if d > 0 else 0

    same = [e for e in ev if e[1] - e[0] <= 1.6 and 0.6 * top <= e[2] <= 1.7 * top and like(e[3]) >= 0.9]
    out, ok = [], [e[0] for e in known]
    for e in same:
        if not inside(e[0]) and any(-0.6 <= abs(e[0] - t) - per <= 1.6 for t in ok):
            out.append(e)
            ok.append(e[0])
    for e in same:
        if not inside(e[0]) and e not in out and not any(abs(e[0] - t) < per - 1 for t in ok) \
                and not any(o is not e and abs(o[0] - e[0]) < per - 1 for o in same):
            out.append(e)
            ok.append(e[0])
    add = [(e[0] - 0.2, e[1] + 0.2) for e in out]
    for e in known + out:                          # 끝자락
        i, j = bisect.bisect_left(T, e[0]), bisect.bisect_right(T, e[1]) - 1
        a, b = i, j
        while a > 0 and T[a] - T[a - 1] <= 0.6 and T[i] - T[a - 1] <= 0.8 and seq[a - 1][1] > lo:
            a -= 1
        while b + 1 < len(T) and T[b + 1] - T[b] <= 0.6 and T[b + 1] - T[j] <= 0.8 and seq[b + 1][1] > lo:
            b += 1
        add.append((T[a] - 0.01, T[b] + 0.01))
    return add


def _refit(x0, x1, y, h, sl, a, b):
    """단면에서 a~b(px)만 남겨 다시 같은 칸 수로 나누고 직선을 새로 뺌. 반환 (y, h, 기울기). h는 위가 +, y·기울기는 그림 좌표(아래가 +)."""
    n = len(h)
    st = (x1 - x0) / (n - 1)
    v = []
    for j in range(n):
        u = min(n - 1.001, max(0.0, (a + (b - a) * j / (n - 1) - x0) / st))
        k = int(u)
        v.append(h[k] + (h[k + 1] - h[k]) * (u - k))
    m = sum(v) / n
    c = (n - 1) / 2
    g = sum((j - c) * (q - m) for j, q in enumerate(v)) / sum((j - c) ** 2 for j in range(n))
    return y + sl * ((a + b) / 2 - (x0 + x1) / 2) - m, [q - m - g * (j - c) for j, q in enumerate(v)], sl - g * (n - 1) / (b - a)


def _cut_belt(P, slopes, wd, at=None):
    """선이 철판 옆 벨트까지 이어져 읽힌 장면에서 벨트 부분을 잘라냄(12/29 CSKC159B 1,128mm: 선 폭 1,244mm. 판 끝과 벨트의 높이 차가
    판이 튀거나 할 때 5px까지 벌어져 50장 중 15장이 '많이 휨'). 판 폭(가공 규격)만큼의 자리를, 양 옆에서 높이가 계단처럼 뛰는 곳에 맞춤.
    slopes는 새 기울기로 고쳐 씀. at = 이미 찾은 판 왼쪽 끝 자리(px). 반환: (단면, 판 왼쪽 끝 자리 또는 None)"""
    W = wd / _env_f("OHS_LASER_MM_PX", 1.70) if wd and wd > 300 else 0
    if not W:
        return P, None
    big = [p for p in P if p[2] - p[1] > W + 24]
    if at is None and (len(big) < 0.3 * len(P) or len(big) < 30):
        return P, None
    def step(p, x):                                # 자리 x 바로 안쪽과 바깥쪽의 높이 차
        st = (p[2] - p[1]) / (len(p[4]) - 1)
        k = (x - p[1]) / st
        i, j = int(math.floor(k - 0.75)), int(math.ceil(k + 0.75))
        return abs(p[4][j] - p[4][i]) if i >= 0 and j < len(p[4]) else 0.0
    def best(p, lo, hi):
        c, x = [], lo
        while x <= hi:
            c.append((step(p, x) + step(p, x + W), x))
            x += 3
        return max(c) if c else (0, lo)
    A = at
    if A is None:
        c = [best(p, p[1], p[2] - W) for p in big]
        A = _med([x for v, x in c if v > 0.6] or [0])
        if sum(1 for v, x in c if v > 0.6 and abs(x - A) <= 18) < 0.5 * len(big):   # 계단이 한 자리에 모이지 않으면 벨트가 아님
            return P, None
    out = []
    for p in P:
        sl = slopes.get(round(p[0], 2))
        if p[2] - p[1] <= W + 12 and p[1] >= A - 12 or sl is None:
            out.append(p)
            continue
        v, a = best(p, A - 15, A + 15)
        if v < 0.4:
            a = A
        a, b = max(p[1], a + 9), min(p[2], a + W - 9)            # 끝 한 칸은 벨트와 섞임
        y, h, q = _refit(p[1], p[2], p[3], p[4], sl, a, b)
        slopes[round(p[0], 2)] = q
        out.append((p[0], a, b, y, h))
    return out, A


def _drop_hop(P, ref=None, up=0.9, most=1.2):
    """판이 통째로 잠깐 튀어 오른 장면 빼기. 12/29 유창 126·240·243·245·253·254·256·257번째: 자르는 순간 등에 레이저 선 전체가 1~2.7px 올라갔다가
    0.5초쯤 뒤 제자리로 돌아옴 → 그 사이 한쪽만 더 들린 모양이 '많이 휨'으로 나왔음. 판이 정말 휜 곳(12/23 4·8번째, 12/24 C02 끝)은 선 전체 높이가 그대로임.
    라인이 서서 같은 장면이 되풀이되는 동안은 시간이 흐르지 않은 것으로 셈(126번째: 튀어 오른 채 14초 서 있었음). ref = 비교할 선 높이(없으면 앞뒤 45초 중앙값). 반환: (단면, 뺀 수)"""
    if not P or (ref is None and len(P) < 60):
        return P, 0
    grp = []                                       # [대표 장면, 포함된 번호들] — 서 있는 동안 되풀이된 장면은 하나로
    for i, p in enumerate(P):
        if grp and p[0] - P[i - 1][0] < 2:
            q = grp[-1][0]
            d = [abs(a - b) for a, b in zip(p[4][3:-3], q[4][3:-3])]
            if abs(p[3] - q[3]) < 0.5 and _med(d) < 0.08 and max(d) < 0.35:
                grp[-1][1].append(i)
                continue
        grp.append((p, [i]))
    T = [g[0][0] for g in grp]
    Y = [g[0][3] for g in grp]
    hi = []
    for t, y in zip(T, Y):
        m = ref
        if m is None:
            m = _med(Y[bisect.bisect_left(T, t - 45):bisect.bisect_right(T, t + 45)])
        hi.append(y < m - up)
    bad, k = set(), 0
    while k < len(grp):
        if not hi[k]:
            k += 1
            continue
        j, mv = k, 0.0
        while j + 1 < len(grp) and hi[j + 1]:
            g = P[grp[j + 1][1][0]][0] - P[grp[j][1][-1]][0]
            if g > 0.8:
                break
            mv += g
            j += 1
        if mv <= most:
            for q in range(k, j + 1):
                bad.update(grp[q][1])
        k = j + 1
    return [p for i, p in enumerate(P) if i not in bad], len(bad)


def _edge_jump(P, thr=2.0, k=5):
    """판 맨 끝 몇 칸만 옆 칸보다 thr(px) 넘게 뛴 것 지우기. 한 칸은 폭 약 19mm라 철판이 그 안에서 그만큼 꺾일 수 없음:
    작업자 손·판 밖 벨트에 비친 선이 판 끝에 이어 붙은 것(12/28 유창 22번째: 끝 두 칸만 +6, 바로 안쪽은 0 → '많이 휨' 3.98)."""
    out = []
    for p in P:
        h, n, new = p[4], len(p[4]), None
        for j in range(k, 0, -1):
            if abs(h[j - 1] - h[j]) > thr:
                new = [h[j]] * j + list(h[j:])
                break
        g = new or h
        for j in range(n - 1 - k, n - 1):
            if abs(g[j + 1] - g[j]) > thr:
                new = list(g[:j + 1]) + [g[j]] * (n - 1 - j)
                break
        out.append((p[0], p[1], p[2], p[3], new) if new else p)
    return out


def _despike(P, thr=0.6, gap=1.0):
    """한 장면에만 튄 칸 없애기(시간 방향 3장 중앙값). 철판 굴곡은 길이 방향 수백 mm라 연속 여러 장면에 이어서 보이는데,
    레이저 선이 반사·흐림으로 한 장면만 1~3px 튀는 경우(12/22 녹화)가 판정 최대값을 만들던 것을 막음."""
    if len(P) < 3:
        return P
    out = [P[0]]
    for i in range(1, len(P) - 1):
        a, b, c = P[i - 1], P[i], P[i + 1]
        if b[0] - a[0] > gap or c[0] - b[0] > gap:
            out.append(b)
            continue
        h = list(b[4])
        ch = False
        for j, (x, y, z) in enumerate(zip(a[4], b[4], c[4])):
            m = sorted((x, y, z))[1]
            if abs(y - m) > thr:
                h[j] = m
                ch = True
        out.append((b[0], b[1], b[2], b[3], h) if ch else b)
    out.append(P[-1])
    return out


def _phases(P, tr, cam_mm, tpf):
    """단면마다 True(붙어 있는 판 앞쪽) / False(잘려서 컨베이어로 가는 판) / None(판 없음·계산 밖)."""
    t2s = [c["t2"] for c in tr["cuts"]]
    vc = conv_speed(tr)[0]
    out = []
    for p in P:
        tp = tpf(p[0])
        if tp < tr["T"][0] - 5 or tp > tr["T"][-1] + 5:
            out.append(None)
            continue
        c, att = laser_pos(tr, tp, cam_mm, t2s, vc)
        out.append(None if c is None else att)
    return out


def _sub_base(P0, base, bph, tr, cam_mm, tpf):
    """기준면 빼기. bph=(앞쪽, 뒤쪽) 이면 단면이 어느 쪽인지에 따라 따로 뺌."""
    if not bph:
        return [(ts, x0, x1, y, [hv - bv for hv, bv in zip(h, base)]) for ts, x0, x1, y, h in P0]
    ph = _phases(P0, tr, cam_mm, tpf)
    out = []
    for (ts, x0, x1, y, h), f in zip(P0, ph):
        b = bph[0] if f is True else bph[1] if f is False else base
        out.append((ts, x0, x1, y, [hv - bv for hv, bv in zip(h, b)]))
    return out


def coil_calc(coil, day, live=False):
    """코일 계산 결과. 전체 계산은 수 초 걸리므로(코일이 길수록 늘어남) 한 번에 하나만 돌리고,
    진행 중 코일은 직전 결과를 바로 준 뒤 뒤에서 새로 계산한다(12/24: 요청마다 다시 계산해 판 하나에 3~24초 걸렸음)."""
    key = (coil, day)
    with _lock:
        hit = _memo.get(key)
        age = time.time() - hit[0] if hit else None
        ttl = max(4, 3 * _took.get(key, 0)) if live else 300
        if hit and age < ttl:
            return hit[1]
        fl = _flight.setdefault(key, threading.Lock())
    if hit and live and age < STALE_S:
        if fl.acquire(blocking=False):
            def bg():
                try:
                    _coil_calc(coil, day, live)
                except Exception:  # noqa: BLE001  (다음 요청이 다시 시도)
                    pass
                finally:
                    fl.release()
            try:
                threading.Thread(target=bg, name="coil-calc", daemon=True).start()
            except RuntimeError:
                fl.release()
        return hit[1]
    asked = time.time()
    with fl:
        with _lock:
            now = _memo.get(key)
        if now and (now[0] >= asked or time.time() - now[0] < (4 if live else 300)):   # 기다리는 동안 끝난 계산을 씀
            return now[1]
        return _coil_calc(coil, day, live)


def _same_state(prev, tr):
    """라인이 서 있어 새로 계산할 것이 없나: 절단 수·이송 위치가 그대로이고, 마지막 절단 뒤 60초(판이 레이저를 다 지날 시간)가 지난 뒤의 결과."""
    if time.time() - prev["at"] > 600:      # 서 있어도 10분에 한 번은 새로 계산(못 읽은 그림을 나중에 다시 읽어 넣은 단면이 보이게)
        return False
    p = prev["tr"]
    if len(p["cuts"]) != len(tr["cuts"]) or abs(p["L"][-1] - tr["L"][-1]) > 1:
        return False
    k = len(tr["T"]) - 1                                  # 마지막으로 움직인 시각
    while k > 0 and abs(tr["L"][k - 1] - tr["L"][-1]) <= 1:
        k -= 1
    return p["t1"] - tr["T"][k] > 60


def _coil_calc(coil, day, live=False):
    key = (coil, day)
    t_start = time.time()
    w = _window(coil, day)
    if not w:
        return None
    t0, t1 = w
    if live:
        t1 = max(t1, C["now_kst"]())
    tr = build_track(coil, _rows(t0, t1))
    if not tr:
        return None
    with _lock:
        prev = _memo.get(key)
    if live and prev and _same_state(prev[1], tr):
        with _lock:
            _memo[key] = (time.time(), prev[1])
        return prev[1]
    erp = erp_info(coil)
    cam_mm = _env_f("OHS_CUT_CAM_MM", -2000)  # 나이프 ~ 레이저 2m, 레이저가 나이프 뒤(적재 쪽) — 12/22 사용자 확인(음수 = 나이프 뒤)
    sheets, boxes = sheets_of(tr, erp, live, cam_mm)
    Pall = C["prof"].between(tr["t0"] - 10, tr["t1"] + 10)
    kinds = C["prof"].kinds(tr["t0"] - 10, tr["t1"] + 10) if hasattr(C["prof"], "kinds") else None
    P, gaps, binfo = _belt_split(Pall, kinds, (erp or {}).get("wd")) if cam_mm < 0 else (Pall, [], None)
    if binfo and str(binfo.get("by", "")) == "er":
        slopes = C["prof"].tilts(tr["t0"] - 10, tr["t1"] + 10) if hasattr(C["prof"], "tilts") else {}
        keep = {p[0] for p in P}
        P, binfo["side"] = _cut_belt(P, slopes, (erp or {}).get("wd"))      # side = 판 왼쪽 끝 자리(벨트까지 이어 읽힌 코일만)
        _refs[key], seen = _tilt_ref(P, slopes), []
        P, binfo["mixed"] = _drop_mixed(P, gaps, binfo, slopes)
        P, binfo["lump"], binfo["lumps"] = _belt_lump(P, [p for p in Pall if p[0] not in keep], slopes, seen)
    if binfo and str(binfo.get("by", "")) == "er":
        _lumps[key] = seen
        P, binfo["hop"] = _drop_hop(P)
    Pplate = P
    # 폭은 코일마다 가공 규격(예: 0.751X1040XC)에서 가져옴. 규격에 폭이 없으면 1,219로 어림하지 않고 레이저로 읽은 철판 폭을 씀(화면에 '레이저로 잰 폭'으로 표시)
    wd_read = None
    if binfo and str(binfo.get("by", "")).startswith("er") and len(P) >= 50:
        wd_read = round(_pct([p[2] - p[1] for p in P], 0.7) * _env_f("OHS_LASER_MM_PX", 1.70))
    ga = gap_anchor(tr, gaps, cam_mm) if gaps else None
    if ga and ga[2] and not _env_f("OHS_CONV_MM_S", 0):
        tr["vc_est"] = ga[2]
    lag_set = _env_f("OHS_CUT_LAG_S", -2.2)   # 12/10 AU01729A 실측 자동 맞춤 값(점수 1.05) — 코일마다 다시 맞춤
    base = None
    P0 = P
    cal = _calib.get(key)
    if live and cal and time.time() - cal[0] < 120 and len(P0) >= 200:
        base, (lag, score, nch, sharp), use_lag, lag_ok = cal[1], cal[2], cal[3], cal[4]
        bph = cal[5] if len(cal) > 5 else None
        cal_warm = len(cal) > 6 and cal[6]
        P = _sub_base(P0, base, bph, tr, cam_mm, lambda ts: ts - use_lag)
        P0 = None
    if P0 is not None and len(P) >= 200:
        n = len(P[0][4])
        b0 = _smooth_w([_med([p[4][x] for p in P]) for x in range(n)])      # 1차: 전체 중앙값(시간 맞춤용)
        P = [(ts, x0, x1, y, [hv - bv for hv, bv in zip(h, b0)]) for ts, x0, x1, y, h in P0]
    if P0 is not None:
        lag, score, nch, sharp = estimate_lag(tr, P)
        use_lag, lag_ok = lag_set, False
        if lag is not None and score >= 0.3 and sharp >= 0.12 and nch >= 120:
            use_lag, lag_ok = lag, True
            _last_lag["v"], _last_lag["coil"] = lag, coil
        elif _last_lag.get("v") is not None:
            # 코일 시작 직후처럼 단면이 적으면, 앞서 확실히 맞춘 시간 차(장비 고유 값)를 이어 씀
            use_lag = _last_lag["v"]
        # 12/28: 빈 벨트로 잰 두 시계 차이(ga)가 있으면 그것과 크게 어긋난 자동 맞춤은 쓰지 않음
        # (유창 H3D263063902 앞부분: 실제 -4.4초인데 자동 맞춤이 +4.5초를 골라 판마다 줄이 옆 판으로 넘어감). 코일 시작이면 같은 날 앞 코일 값
        off = ga[1] if ga else _last_off["v"] if _last_off.get("day") == day else None
        if off is not None and (not lag_ok or abs(use_lag - off) > 1.5):
            use_lag, lag_ok = round(off, 1), bool(ga)
        if ga and len(ga[0]) >= 8:
            _last_off["v"], _last_off["day"] = ga[1], day
    Praw = Pplate
    events = [] if gaps else detect_events(Praw)
    mt = None if gaps else match_events(events, tr, Praw)
    tmap, anchor = None, None
    if ga:
        inr = sum(1 for x in _arrive_times(tr, cam_mm) if Praw and Praw[0][0] - ga[1] - 5 <= x <= Praw[-1][0] - ga[1] + 5)
        if len(ga[0]) >= max(6, 0.6 * inr):
            tmap = make_tmap(ga[0])
            # 판마다 뒤 끝이 레이저를 지난 PLC 시각(빈 벨트 시작) — 절단 끝 뒤 0.3~8초 안의 첫 빈 벨트
            t1s = [c["t"] for c in tr["cuts"]]
            run = -cam_mm / conv_speed(tr)[0]                 # 잘린 판 뒤 끝이 나이프에서 레이저까지 가는 시간(초)
            rear = {}
            for g in gaps:
                tp = tmap(g[0])
                k = bisect.bisect_right(t1s, tp) - 1
                if k < 0 or k in rear:
                    continue
                c = tr["cuts"][k]
                if 0.3 < tp - c["t2"] < 8 or (tp <= c["t2"] + 0.3 and tp - c["t"] >= run * 0.8):
                    rear[k] = tp
                    # PLC 줄이 늦게 찍히면 '다시 출발한 때'가 실제보다 늦어 컨베이어로 지나간 장면이 '서 있음'으로 빠짐
                    # → 카메라가 본 뒤 끝 시각에서 거꾸로 계산한 출발 시각으로 당김(나중으로 미루지는 않음)
                    if tp - run < c["t2"]:
                        c["t2"] = max(c["t"], tp - run)
            tr["rear"] = rear
        anchor = {"n": len(ga[0]), "cuts": inr, "off": round(ga[1], 1), "events": len(gaps), "belt": True, "vc": ga[2], **({} if tmap else {"unused": True})}
    elif mt and mt[2] and len(mt[0]) >= max(8, 0.6 * mt[2]):
        tmap = make_tmap(mt[0])
        anchor = {"n": len(mt[0]), "cuts": mt[2], "off": round(mt[1], 1), "events": len(events)}
    elif events:
        anchor = {"n": len(mt[0]) if mt else 0, "cuts": mt[2] if mt else 0, "off": round(mt[1], 1) if mt else None, "events": len(events), "unused": True}
    # 코일 앞부분: 비교할 기준면이 아직 없으면(판 장면 200개, 앞·뒤쪽 각 60개 전) 카메라에 늘 찍히는 옆 끝 처짐(-2px)이 그대로 남아
    # 멀쩡한 판이 '많이 휨'으로 나옴(12/28 유창 2·3번째) → 기준이 쌓일 때까지 판정하지 않음
    warm = base is None or (P0 is None and cal_warm)
    if P0 is not None and len(P0) >= 200:
        # 2차 기준면: 판이 움직일 때 단면만(멈춤 표시·서 있을 때 처짐이 기준면에 섞이지 않게)
        evs = [e[0] - 0.5 for e in events]
        def _in_ev(ts):
            k = bisect.bisect_right(evs, ts) - 1
            return k >= 0 and ts <= events[k][1] + 0.5
        tpf = (lambda ts: tmap(ts)) if tmap else (lambda ts: ts - use_lag)
        n = len(P0[0][4])
        bph = None
        if cam_mm < 0:
            # 나이프 뒤 레이저: 판 앞쪽(아직 붙어 레벨러에 잡힌 채 컨베이어 위로 내민 상태)과 뒤쪽(잘려서 컨베이어에 놓인 상태)은
            # 받침이 달라 같은 판도 모양이 다르게 찍힘(12/22 녹화: 앞쪽 오른쪽 끝 −1.4px, 뒤쪽 양끝 +0.5px) → 기준면을 둘로 나눠 뺌
            ph = _phases(P0, tr, cam_mm, tpf)
            ga = [p for p, f in zip(P0, ph) if f is True and not _in_ev(p[0]) and speed_at(tr, tpf(p[0])) > 40]
            gc = [p for p, f in zip(P0, ph) if f is False and not _in_ev(p[0])]
            mv = ga + gc
            warm = 5 <= min(len(ga), len(gc)) < 60
            if len(ga) >= 60 and len(gc) >= 60:
                bph = (_smooth_w([_med([p[4][x] for p in ga]) for x in range(n)]), _smooth_w([_med([p[4][x] for p in gc]) for x in range(n)]))
        else:
            mv = [p for p in P0 if not _in_ev(p[0]) and speed_at(tr, tpf(p[0])) > 40]
        src = mv if len(mv) >= 100 else P0
        base = _smooth_w([_med([p[4][x] for p in src]) for x in range(n)])
        if cam_mm >= 0:
            warm = False
        P = _sub_base(P0, base, bph, tr, cam_mm, tpf)
        _calib[key] = (time.time(), base, (lag, score, nch, sharp), use_lag, lag_ok, bph, warm)
    # 멈춤 모양 = (멈춤 단면 중앙값) − (움직일 때 단면 중앙값), 열마다. 멈춤 단면에서 빼면 그 자리 판 모양 추정
    sig = None
    if events and len(P) >= 200:
        evs2 = [e[0] - 0.3 for e in events]
        def _ev(ts):
            k = bisect.bisect_right(evs2, ts) - 1
            return k >= 0 and ts <= events[k][1] + 0.3
        stp = [p[4] for p in P if _ev(p[0])]
        mvp = [p[4] for p in P if not _ev(p[0])]
        if len(stp) >= 50 and len(mvp) >= 100:
            n = len(P[0][4])
            sig = _smooth_w([_med([h[x] for h in stp]) - _med([h[x] for h in mvp]) for x in range(n)])
    st = {}
    P = _despike(_edge_jump(P))
    prof = assign(tr, P, use_lag, cam_mm, st, tmap, events, sig)
    starts = [s["start"] for s in sheets]
    per = {}
    for p in prof:
        i = bisect.bisect_right(starts, p[0]) - 1
        if i < 0:
            continue
        s = sheets[i]
        u = p[0] - s["start"]
        if 0 <= u <= s["cut"]:
            per.setdefault(s["i"], []).append((u, p[1], p[2], p[3]))
    skey = (coil, day, round(use_lag, 1), cam_mm, (anchor or {}).get("n"))
    # 판 폭 중 레이저 선이 보인 비율(12/22 녹화 확인: 잘린 판이 컨베이어로 갈 때 판 왼쪽 약 1/3은 선이 안 보임 → 그 칸은 끝 값 유지라 '평평'처럼 보임)
    # 12/24: 밝기(er)로 벨트를 갈라낸 코일은 저장 칸이 판 폭 기준(levprofile span = 판 장면만)이라 판 장면으로만 폭을 잡음.
    # (벨트까지 넣으면 판에서 실제로 읽은 바깥 칸을 '안 보임'으로 잘못 가림)
    by_er = bool(binfo) and str(binfo.get("by", "")).startswith("er") and len(Pplate) >= 50
    geo = None
    Pw = Pplate if by_er else Pall      # 빈 벨트 장면 포함: 칸 좌표(벨트 폭 = 저장된 단면의 칸 범위)와 판 장면의 보인 범위를 비교해 판 밖 칸을 뺌
    ws = sorted(x1 - x0 for ts, x0, x1, y, h in Pw) if Pw else []
    full = ws[int(len(ws) * 0.85)] if len(ws) >= 50 else None
    wmap = {round(ts, 2): (x1 - x0) for ts, x0, x1, y, h in Pw} if full else {}
    # 칸마다 '선이 실제로 보였나' 표시: 판 폭(넓게 보인 단면들의 x0·x1 중앙값)을 64칸으로 나눠, 그 단면의 x0~x1 밖 칸은 측정 안 함
    mk = {}
    if full and Pw:
        wide = [(x0, x1) for ts, x0, x1, y, h in Pw if x1 - x0 >= full * 0.95]
        if len(wide) >= 20:
            A, B = _med([w[0] for w in wide]), _med([w[1] for w in wide])
            geo = (A, B)
            n = len(Pw[0][4])
            cx = [A + (B - A) * j / (n - 1) for j in range(n)]
            for ts, x0, x1, y, h in Pw:
                if x1 - x0 < full * 0.9:
                    mk[round(ts, 2)] = [x0 + EDGE_TRIM <= x <= x1 - EDGE_TRIM for x in cx]   # 보인 구간 끝 바로 옆 칸도 믿지 않음
    # 받침 상태별로 칸마다 흔들림이 너무 큰 칸(12/22 녹화: 판 앞쪽 오른쪽 끝 5칸 표준편차 0.7~0.9px)은 판정에 쓰지 않음
    noisy = {}
    if cam_mm < 0 and len(P) >= 200:
        tpf2 = (lambda ts: tmap(ts)) if tmap else (lambda ts: ts - use_lag)
        ph2 = _phases(P, tr, cam_mm, tpf2)
        n = len(P[0][4])
        for f in (True, False):
            g = [p[4] for p, q in zip(P, ph2) if q is f]
            if len(g) >= 60:
                sd = []
                for j in range(n):
                    col = [h[j] for h in g]
                    m = _med(col)
                    sd.append(1.4826 * _med([abs(v - m) for v in col]))
                noisy[f] = [x > NOISE_PX for x in sd]
        if noisy:
            for (ts, x0, x1, y, h), q in zip(P, ph2):
                bad = noisy.get(q)
                if bad and any(bad):
                    k = round(ts, 2)
                    base_m = mk.get(k) or [True] * n
                    mk[k] = [a and not b for a, b in zip(base_m, bad)]
    xmap = {round(ts, 2): (x0, x1) for ts, x0, x1, y, h in Pw}
    for s in sheets:
        s["prof"] = per.get(s["i"], [])
        s["_mask"] = {round(p[2], 2): mk[round(p[2], 2)] for p in s["prof"] if round(p[2], 2) in mk}
        s.update(_summary(s, skey))
        if full:
            wv = sorted(min(1.0, wmap.get(round(p[2], 2), full) / full) for p in s["prof"])
            s["wcov"] = round(wv[len(wv) // 2], 2) if wv else None
        # 12/23: 판 장면에서 실제로 읽힌 선 폭(px, 중앙값) — 화면에서 '옆 끝 측정 안 됨'을 판 폭(mm)과 비교해 판단
        wp = sorted(wmap[round(p[2], 2)] for p in s["prof"] if round(p[2], 2) in wmap)
        s["wpx"] = round(wp[len(wp) // 2]) if wp else None
        xs = [xmap[round(p[2], 2)] for p in s["prof"] if round(p[2], 2) in xmap]
        s["rx"] = [round(_med([x[0] for x in xs])), round(_med([x[1] for x in xs]))] if xs else None   # 카메라 그림에서 읽은 자리(px)
        s["geo"] = geo
    res = {"coil": coil, "day": day, "tr": tr, "erp": erp, "sheets": sheets, "boxes": boxes, "nprof": len(P),
           "lag": {"used": use_lag, "auto": lag, "score": score, "sharp": sharp, "samples": nch, "ok": lag_ok, "set": lag_set},
           "camMm": cam_mm, "camSet": cam_mm != 0, "at": time.time(), "still": st.get("still", 0), "moving": st.get("moving", 0),
           "conv": {"n": st.get("conv", 0), "gone": st.get("gone", 0), "v": round(conv_speed(tr)[0]), "set": conv_speed(tr)[1]} if cam_mm < 0 else None,
           "wdRead": wd_read, "belt": binfo, "anchor": anchor, "stopSig": [round(x, 2) for x in sig] if sig else None,
           "warm": warm, "base": {"v": [round(x, 2) for x in base], "max": round(max(base, key=abs), 2)} if base else None}
    with _lock:
        _memo[key] = (time.time(), res)
        _took[key] = time.time() - t_start
        if len(_memo) > 30:
            for k in sorted(_memo, key=lambda k: _memo[k][0])[:10]:
                _memo.pop(k, None)
                _took.pop(k, None)
    return res


# ───────────────────────── 판 표면 ─────────────────────────
def _edge():
    return max(0, min(8, int(_env_f("OHS_EDGE_TRIM", 2))))


def _levels():
    try:
        v = [float(x) for x in str(C["env"]("OHS_FLAT_LV_PX", "0.6,1.0,1.5,2.5")).split(",")]
        return v if len(v) == 4 else [0.6, 1.0, 1.5, 2.5]
    except Exception:  # noqa: BLE001
        return [0.6, 1.0, 1.5, 2.5]


LV_NAME = ["평평", "조금", "주의", "많이", "불량"]


def _lv(v):
    a, k, cuts = abs(v or 0), 0, _levels()
    while k < 4 and a >= cuts[k]:
        k += 1
    return k


def _peak(h):
    e = max(1, _edge())
    best, at = 0.0, 0
    for j in range(e, len(h) - e):
        v = _med(h[j - 1:j + 2])
        if abs(v) > abs(best):
            best, at = v, j
    return best, at


SIG_MM = 45           # 길이 방향 매끄럽게: 가우스 폭(mm) — 가장자리 물결(간격 300mm~)이 깎이지 않게 작게
W_AVG = 3             # 폭 방향 매끄럽게: 칸 수(64칸 중 3칸)
_sumcache = {}


def _smooth_w(h):
    """폭 방향: 3칸 중앙값(튀는 점 제거) → 5칸 이동 평균. 철판 굴곡은 수백 mm 단위라 이 정도는 모양을 지우지 않음."""
    n = len(h)
    m = [_med(h[max(0, j - 1):j + 2]) for j in range(n)]
    r = W_AVG // 2
    out = []
    for j in range(n):
        a, b = max(0, j - r), min(n, j + r + 1)
        out.append(sum(m[a:b]) / (b - a))
    return out


def _grid(s, smooth=True, fill_all=True):
    """판 1장 → 50mm 칸 × 폭 64칸. smooth: 폭 방향 평활 + 길이 방향 가우스(실제 단면 위치 기준) 가중 평균.
    측정 단면이 150mm 안에 없는 칸은 None(측정 없음)."""
    L = s["cut"] or 2438
    nb = max(6, int(round(L / BIN_MM)))
    pr = sorted(s["prof"], key=lambda x: x[0])
    N = len(pr[0][1]) if pr else C["N"]
    us = [p[0] for p in pr]
    grid, have, filled = [], [], []
    mm = s.get("_mask") or {}
    masks = [mm.get(round(p[2], 2)) for p in pr] if mm else None
    s["_gok"] = None          # 줄마다 실제로 본 칸(폭 일부만 측정된 판). 판정 최대값은 이 칸에서만 고름
    if smooth:
        hs = [_smooth_w(p[1]) for p in pr]
        for k in range(nb):
            c = (k + 0.5) * L / nb
            a, b = bisect.bisect_left(us, c - 3 * SIG_MM), bisect.bisect_right(us, c + 3 * SIG_MM)
            near = min((abs(us[x] - c) for x in range(a, b)), default=None)
            inbin = sum(1 for x in range(a, b) if abs(us[x] - c) <= L / nb / 2)
            if near is None or near > FILL_MAX_MM / 2 + L / nb / 2:
                grid.append(None)
                have.append(0)
                filled.append(0)
                continue
            ws = [math.exp(-0.5 * ((us[x] - c) / SIG_MM) ** 2) * math.sqrt(abs(pr[x][3])) * (1.0 if pr[x][3] > 0 else 0.5) for x in range(a, b)]
            if not masks:
                sw = sum(ws) or 1.0
                grid.append([round(sum(w * hs[x][jj] for w, x in zip(ws, range(a, b))) / sw, 2) for jj in range(N)])
            else:
                # 폭 일부만 보인 단면은 안 보인 칸을 빼고 평균. 그 칸을 본 단면이 하나도 없으면 같은 줄 가장 가까운 측정 칸 값
                row, okj = [], []
                for jj in range(N):
                    pw = [(w, x) for w, x in zip(ws, range(a, b)) if masks[x] is None or masks[x][jj]]
                    sw = sum(w for w, x in pw)
                    row.append(round(sum(w * hs[x][jj] for w, x in pw) / sw, 2) if sw > 0 else None)
                    if sw > 0:
                        okj.append(jj)
                if s.get("_gok") is None:
                    s["_gok"] = {}
                s["_gok"][len(grid)] = set(okj)
                if not okj:
                    row = [round(sum(w * hs[x][jj] for w, x in zip(ws, range(a, b))) / (sum(ws) or 1.0), 2) for jj in range(N)]
                else:
                    for jj in range(N):
                        if row[jj] is None:
                            row[jj] = row[min(okj, key=lambda q: abs(q - jj))]
                grid.append(row)
            have.append(inbin)
            nm = min((abs(us[x] - c) for x in range(a, b) if pr[x][3] > 0), default=None)
            filled.append(0 if nm is not None and nm <= 75 else 1)     # 75mm 안에 실측 단면이 있으면 '측정', 아니면 '예측'(빗금)
        # 빈 칸 예측: 앞뒤 칸을 직선으로 이음(판 모양은 길이 방향으로 이어져 있음), 판 끝 바깥은 가장 가까운 칸
        idx = [k for k, g in enumerate(grid) if g is not None]
        if idx and fill_all:
            for k in range(nb):
                if grid[k] is not None:
                    continue
                lo = max((x for x in idx if x < k), default=None)
                hi = min((x for x in idx if x > k), default=None)
                if lo is not None and hi is not None:
                    w = (k - lo) / (hi - lo)
                    grid[k] = [round(x + (y - x) * w, 2) for x, y in zip(grid[lo], grid[hi])]
                    filled[k] = 1
                else:
                    grid[k] = list(grid[lo if lo is not None else hi])
                    filled[k] = 2
        return grid, have, filled, nb, N
    bins = [[] for _ in range(nb)]
    for u, h, ts, kk in pr:
        bins[min(nb - 1, int(u / L * nb))].append(h)
    for b in bins:
        if b:
            grid.append([round(_med([h[x] for h in b]), 2) for x in range(N)])
            have.append(len(b))
        else:
            grid.append(None)
            have.append(0)
    fill = max(1, int(FILL_MAX_MM / (L / nb)))
    idx = [k for k, g in enumerate(grid) if g is not None]
    filled = [0] * nb
    for a, b in zip(idx, idx[1:]):
        if 1 < b - a <= fill + 1:
            for k in range(a + 1, b):
                w = (k - a) / (b - a)
                grid[k] = [round(x + (y - x) * w, 2) for x, y in zip(grid[a], grid[b])]
                filled[k] = 1
    return grid, have, filled, nb, N


def _gpeak(grid, filled, N, gok=None):
    e = max(1, _edge())
    best = (0.0, 0, e)
    for k, r in enumerate(grid):
        if r is None or filled[k]:
            continue
        ok = gok.get(k) if gok else None
        for j in range(e, N - e):
            if ok is not None and j not in ok:
                continue
            if abs(r[j]) > abs(best[0]):
                best = (r[j], k, j)
    return best


def _summary(s, key=None):
    pr = s["prof"]
    L = s["cut"] or 1
    nb = max(6, int(round(L / BIN_MM)))
    ck = (key, s["i"], len(pr), round(s["start"]), round(sum(p[0] for p in pr), 1)) if key else None
    if ck and ck in _sumcache:
        return _sumcache[ck]
    have = set(min(nb - 1, int(u / L * nb)) for u, *_ in pr)
    cov = len(have) / nb
    pos = sorted(u for u, *_ in pr)
    gaps = [b - a for a, b in zip([0.0] + pos, pos + [L])]
    o = {"n": len(pr), "cov": round(cov, 2), "gap": round(max(gaps)) if pos else round(L)}
    if pr:
        g, hv, fl, nb2, N = _grid(s, True)
        v = _gpeak(g, fl, N, s.get("_gok"))[0]
        o.update(hmax=round(v, 2), lv=_lv(v))
    if ck and not s.get("partial"):
        if len(_sumcache) > 5000:
            _sumcache.clear()
        _sumcache[ck] = o
    return o


def _regions(grid, filled, N, nb, L, thr, sides):
    """기준(thr) 넘는 칸이 이어진 곳 = 웨이브·솟음 구역. 큰 것부터 최대 6곳."""
    e = max(1, _edge())
    seen, out = set(), []
    for k, r in enumerate(grid):
        if r is None or filled[k] == 2:
            continue
        for j in range(e, N - e):
            if (k, j) in seen or abs(r[j]) < thr:
                continue
            st, cells = [(k, j)], []
            seen.add((k, j))
            while st:
                a, b = st.pop()
                cells.append((a, b))
                for da, dbb in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                    x, y = a + da, b + dbb
                    if 0 <= x < nb and e <= y < N - e and (x, y) not in seen and grid[x] is not None and filled[x] != 2 and abs(grid[x][y]) >= thr * 0.8:
                        seen.add((x, y))
                        st.append((x, y))
            if len(cells) < 3:
                continue
            pk = max(cells, key=lambda c: abs(grid[c[0]][c[1]]))
            v = grid[pk[0]][pk[1]]
            ks, js = [c[0] for c in cells], [c[1] for c in cells]
            sg = {1 if grid[a][b] > 0 else -1 for a, b in cells}
            jm = (min(js) + max(js)) / 2
            zone = 0 if jm < N * 0.25 else 2 if jm > N * 0.75 else 1
            # 길이 방향으로 오르내림이 2번 넘으면 물결
            line = [grid[x][pk[1]] for x in range(min(ks), max(ks) + 1) if grid[x] is not None]
            turns = sum(1 for a, b, c in zip(line, line[1:], line[2:]) if (b - a) * (c - b) < 0 and abs(b) >= thr * 0.8)
            kind = "물결" if turns >= 2 or len(sg) > 1 else ("솟음" if v > 0 else "꺼짐")
            out.append({"k0": min(ks), "k1": max(ks), "j0": min(js), "j1": max(js), "k": pk[0], "j": pk[1], "v": round(v, 2),
                        "lv": _lv(v), "f0": round(min(ks) * L / nb), "f1": round((max(ks) + 1) * L / nb), "kind": kind,
                        "where": [sides[0] + " 가장자리", "가운데", sides[1] + " 가장자리"][zone], "cells": len(cells)})
    # 같은 쪽(가장자리/가운데)에서 300mm 안으로 이어지는 솟음·꺼짐은 물결 1곳으로 합침
    out.sort(key=lambda r: (r["where"], r["k0"]))
    gap = max(1, int(round(300 / (L / nb))))
    merged = []
    for r in out:
        m = merged[-1] if merged else None
        if m and m["where"] == r["where"] and r["k0"] - m["k1"] <= gap:
            if abs(r["v"]) > abs(m["v"]):
                m.update(k=r["k"], j=r["j"], v=r["v"], lv=r["lv"])
            m.update(k0=min(m["k0"], r["k0"]), k1=max(m["k1"], r["k1"]), j0=min(m["j0"], r["j0"]), j1=max(m["j1"], r["j1"]),
                     cells=m["cells"] + r["cells"], kind="물결")
            m["f0"], m["f1"] = round(m["k0"] * L / nb), round((m["k1"] + 1) * L / nb)
        else:
            merged.append(dict(r))
    merged.sort(key=lambda r: -abs(r["v"]))
    return merged[:6]


# ───────────────────────── 시험 점수(12/25) ─────────────────────────
# 지금 판정(가장 튄 한 곳의 높이)과 따로 내는 점수. 판정·장수에는 쓰지 않고 화면에 '시험'으로만 보여 줌(12/25 사용자 선택).
#   옆 끝 = 줄마다 (끝 4칸 − 안쪽 10칸)의 평균 크기(가장 튄 줄 1개는 뺌) · 가운데 = (가운데 − 양옆)의 중앙값, 단위 px
#   기준 = 12/24 첫 코일 좋은 판(홀수 번) 최대값 × 1.2. 같은 날 CR 102장(기준을 정할 때 안 씀)에서 잘못 잡은 판 0장.
TRIAL_EDGE, TRIAL_CEN, TRIAL_MIN_N = 0.33, 0.59, 8
_LUMP_T = (4.7, 3.9, 3.1, 2.1, 1.1, 0.3, 0.0, -0.2, -0.2, -0.1, -0.1, -0.4, -0.4, -0.4, -0.7, -0.6)   # 벨트 볼록한 곳의 모양(4칸마다)


def _lump_like(h, r=0.95):
    """작업자 쪽 끝이 벨트 볼록한 곳과 똑같은 모양으로 들린 줄인가(상관 0.95 초과)."""
    x = [h[k * 4] for k in range(16)]
    mx, mt = sum(x) / 16, sum(_LUMP_T) / 16
    sxt = sum((a - mx) * (b - mt) for a, b in zip(x, _LUMP_T))
    sxx, stt = sum((a - mx) ** 2 for a in x), sum((b - mt) ** 2 for b in _LUMP_T)
    return sxx > 0 and sxt / math.sqrt(sxx * stt) > r


def trial(s):
    """판 1장의 시험 점수 {edge, side, cen, hit, n}. 줄이 모자라면 hit=None(점수 없음)."""
    pr = sorted((p for p in s["prof"] if p[3] > 0 and len(p[1]) == 64), key=lambda p: p[2])
    keep = []
    for p in pr:                                   # 라인이 선 채 되풀이해 찍힌 줄은 1줄로
        if keep:
            d = [abs(a - b) for a, b in zip(p[1], keep[-1][1])]
            if _med(d) < 0.03 and max(d) < 0.12:
                continue
        keep.append(p)
    o = {"n": len(keep), "edge": None, "side": None, "cen": None, "hit": None}
    if len(keep) < TRIAL_MIN_N:
        return o
    at = ({}, {}, {})                              # 작업자 쪽 · 카메라 쪽 · 가운데, 길이 5cm마다
    for u, h, _, _ in keep:
        k = round(u / 50)
        el = _med(h[0:4]) - _med(h[10:20])
        if not (el > 0.8 and _lump_like(h)):
            at[0].setdefault(k, []).append(el)
        at[1].setdefault(k, []).append(_med(h[60:64]) - _med(h[44:54]))
        at[2].setdefault(k, []).append(_med(h[26:38]) - (_med(h[8:14]) + _med(h[50:56])) / 2)
    size = []
    for side in (0, 1):
        q = sorted(_med(v) ** 2 for v in at[side].values())
        size.append(math.sqrt(sum(q[:-1]) / (len(q) - 1)) if len(q) > 6 else None)
    got = [(v, k) for k, v in enumerate(size) if v is not None]
    if not got:
        return o
    edge, side = max(got)
    cen = _med([_med(v) for v in at[2].values()])
    o.update(edge=round(edge, 2), side=side, cen=round(cen, 2),
             hit="edge" if edge > TRIAL_EDGE else "cen" if abs(cen) > TRIAL_CEN else "")
    return o


_lumps = {}             # (코일, 날짜) → 벨트 볼록한 곳이 지나간 때 [(시작, 끝)]
_refs = {}              # (코일, 날짜) → _tilt_ref
_pass = {}              # (코일, 날짜) → (계산한 때, 결과)
_pass_lock = threading.Lock()


def passing(coil, day, now=None):
    """지금 레이저 밑을 지나는 판의 입체(12/29, 사용자 12/28 "실시간으로 나와야 하는데"). 자른 기록(PLC)을 기다리지 않고
    빈 벨트가 끝난 때부터 들어온 줄만으로 그림. 자리는 바로 앞 판들이 지나간 속도로 어림한 것이라 판정(휨·괜찮음)은 하지 않음:
    판정은 자른 기록과 맞춘 뒤 surface가 함. 벨트 볼록한 곳에 얹혀 들린 줄은 뺌(모름). 반환 None = 그릴 것이 없음."""
    key = (coil, day)
    with _pass_lock:
        hit = _pass.get(key)
        if now is None and hit and time.time() - hit[0] < 0.7:
            return hit[1]
        res, cal, ref = (_memo.get(key) or (0, None))[1], _calib.get(key), _refs.get(key)
        out = _passing(res, cal, ref, C["esec"](C["now_kst"]()) if now is None else now, _lumps.get(key) or ()) if res and cal and ref else None
        if out is None and res and (res.get("warm") or not cal):
            out = {"wait": 1}
        if now is None:
            if len(_pass) > 20:
                _pass.clear()
            _pass[key] = (time.time(), out)
        return out


def _passing(res, cal, ref, now, lumps=()):
    bph = cal[5] if len(cal) > 5 else None
    if not bph or res.get("warm") or res["camMm"] >= 0:
        return None
    thr = _env_f("OHS_BELT_ER", 0.33)
    wd = (res["erp"] or {}).get("wd") or 0
    wmax = (wd + 120) / _env_f("OHS_LASER_MM_PX", 1.70) if wd > 300 else 1e9
    for back in (45, 600):                         # 라인이 서 있으면 판 앞 끝이 한참 전에 지나감
        A = C["prof"].between(now - back, now + 0.3)
        kinds = C["prof"].kinds(now - back, now + 0.3)
        # 빈 벨트가 2장 넘게 이어진 곳을 판 사이로 봄
        seg, segs, run = [], [], 0
        for p in A:
            if kinds.get(round(p[0], 2), 0) >= thr or p[2] - p[1] > wmax:
                run += 1
                if run == 2 and seg:
                    segs.append((seg, True))
                    seg = []
            else:
                if run >= 2 or seg:
                    seg.append(p)                  # 앞 끝을 본 판만(조회 구간 맨 앞에서 잘린 판은 버림)
                run = 0
        if seg:
            segs.append((seg, False))
        segs = [x for x in segs if len(x[0]) >= 3]
        if segs:
            break
    else:
        return None
    seg, done = segs[-1]
    t0 = seg[0][0]
    slopes = C["prof"].tilts(t0 - 1, now + 0.3)
    side = (res.get("belt") or {}).get("side")
    if side is not None:
        seg = _cut_belt(seg, slopes, wd, side)[0]
    Q = _untilt(seg, slopes, ref)
    if done and len(Q) > 3:
        Q = Q[:-1]                                 # 뒤 끝 = 철판과 벨트가 한 장면에 섞임
    Q = Q[1:]                                      # 앞 끝도 같음
    Q = _drop_hop(Q, ref[1])[0]
    if not Q:
        return None
    # 앞쪽(아직 붙어 있음)·뒤쪽(잘린 뒤)은 받침이 달라 기준면이 다름. 자른 때를 아직 모르므로 두 기준에 가장 잘 맞는 자리에서 나눔
    F, B = bph
    n = len(F)
    cf = [sum(abs(a - b) for a, b in zip(p[4], F)) for p in Q]
    cb = [sum(abs(a - b) for a, b in zip(p[4], B)) for p in Q]
    best, cut, acc = sum(cb), 0, sum(cb)
    for k in range(len(Q)):
        acc += cf[k] - cb[k]
        if acc < best:
            best, cut = acc, k + 1
    P = [(p[0], p[1], p[2], p[3], [a - b for a, b in zip(p[4], F if k < cut else B)]) for k, p in enumerate(Q)]
    P = _despike(_edge_jump(P))
    # 앞 판들이 지나간 때 → 자리(mm)
    C0 = []
    for s in [x for x in res["sheets"] if not x.get("partial")][-16:]:
        pr = sorted((p[2], p[0]) for p in s["prof"] if p[3] > 0)
        if len(pr) >= 8 and pr[-1][0] - pr[0][0] < 30 and pr[0][1] < 500 and pr[-1][1] > s["cut"] * 0.8:
            C0.append((pr, s["cut"]))
    if not C0:
        return None
    L = _med([c for _, c in C0])

    def pos(d):
        v = []
        for pr, c in C0:
            T = [x[0] - pr[0][0] for x in pr]
            k = bisect.bisect_right(T, d)
            if k >= len(T):
                v.append(c)
            else:
                a, b = max(0, k - 1), k
                w = (d - T[a]) / ((T[b] - T[a]) or 1)
                v.append((pr[a][1] + (pr[b][1] - pr[a][1]) * w) * L / c)
        return _med(v)
    per = _env_f("OHS_BELT_ROUND_S", BELT_ROUND_S)
    near = [x for x in lumps if t0 - 3.5 * per <= x[0] <= now]      # 벨트 볼록한 곳이 바로 앞 바퀴에 지나간 때 → 이번 바퀴에 올 때를 앎
    rows, lump, hold, last, st = [], 0, 0.0, None, None
    for p in P:
        h = p[4]
        if last is not None:                       # 라인이 선 동안(같은 줄이 3초 넘게 되풀이)은 시간이 흐르지 않은 것으로 봄
            d = [abs(a - b) for a, b in zip(h, last[4])]
            if _med(d) < 0.03 and max(d) < 0.12:
                st = st or last[0]
                if p[0] - st > 3:
                    hold += p[0] - max(st + 3, prev)
                prev = p[0]
                continue
        st, last, prev = None, p, p[0]
        if _med(h[0:4]) - _med(h[10:20]) > 0.6 and (_lump_like(h, 0.88) or any(a - 0.5 <= p[0] - k * per <= b + 0.4 + 0.5 * k for a, b in near for k in range(4))):
            lump += 1
            continue
        rows.append((min(L - 1, max(0, pos(p[0] - t0 - hold))), h, p[0], 1))
    # 한 줄만 크게 튄 것(판 앞뒤 끝에서 벨트와 섞인 장면 등)은 옆 줄이 받쳐 주지 않으면 뺌. 막 들어온 마지막 줄은 다음 줄이 올 때까지 기다림
    keep = []
    for k, r in enumerate(rows):
        j = max(range(2, n - 2), key=lambda x: abs(r[1][x]))
        v = r[1][j]
        if abs(v) < 1.0 or any(0 <= q < len(rows) and abs(rows[q][2] - r[2]) < 1.2 and rows[q][1][j] * v > 0.5 * v * v for q in (k - 1, k + 1)):
            keep.append(r)
    rows = keep
    if not rows:
        return None
    s = {"prof": rows, "cut": L}
    grid, have, filled, nb, N = _grid(s)
    return {"id": round(t0 % 86400, 1), "at": round(seg[-1][0] % 86400, 1), "now": round(now % 86400, 1), "done": done, "cut": round(L), "N": N, "nb": nb, "n": len(rows),
            "lump": lump, "rows": grid, "have": have, "filled": filled, "wd": wd or res.get("wdRead"), "rx": [round(_med([p[1] for p in Q])), round(_med([p[2] for p in Q]))],
            "sides": [C["env"]("OHS_SIDE0", "작업자 쪽") or "작업자 쪽", C["env"]("OHS_SIDE1", "카메라 쪽") or "카메라 쪽"], "_rows": rows}


def surface(res, i, smooth=True):
    s = next((x for x in res["sheets"] if x["i"] == i), None)
    if not s:
        return {"error": "그 판이 없습니다"}
    L = s["cut"] or 2438
    pr = s["prof"]
    grid, have, filled, nb, N = _grid(s, smooth)
    idx = [k for k, g in enumerate(grid) if g is not None]
    out = {"i": i, "box": s["box"], "fromTop": s["fromTop"], "cut": L, "t": _ts(s["t"]), "partial": bool(s.get("partial")),
           "fed": round(s["fed"]) if s.get("partial") else None,
           "rows": grid, "have": have, "filled": filled, "N": N, "nb": nb, "binMm": round(L / nb, 1), "smooth": smooth,
           "pos": [round(p[0]) for p in sorted(pr) if p[3] > 0], "posStop": [round(p[0]) for p in sorted(pr) if p[3] < 0],
           "warm": bool(res.get("warm")), "n": sum(1 for p in pr if p[3] > 0), "nStop": sum(1 for p in pr if p[3] < 0), "cov": s["cov"], "wcov": s.get("wcov"), "wpx": s.get("wpx"), "gap": s["gap"],
           "wd": (res["erp"] or {}).get("wd") or res.get("wdRead"), "wdEst": not (res["erp"] or {}).get("wd") and bool(res.get("wdRead")), "wdRead": res.get("wdRead"), "unit": "px", "levels": _levels(), "levelNames": LV_NAME,
           "sides": [C["env"]("OHS_SIDE0", "작업자 쪽") or "작업자 쪽", C["env"]("OHS_SIDE1", "카메라 쪽") or "카메라 쪽"]}
    # 줄마다 레이저가 실제로 본 폭 칸 [처음, 끝] — 그 밖의 칸은 옆 칸 값을 복사한 것(화면에서 '모름'으로 그림, 12/24)
    out["rx"] = s.get("rx")
    out["lt"] = {}                    # 읽은 줄마다 카메라 시각(그날 0시부터 초) — 화면이 '휜 순간' 녹화 장면을 찾는 데 씀
    for p in s["prof"]:
        out["lt"][min(nb - 1, max(0, int(p[0] / (s["cut"] or 2438) * nb)))] = round(p[2] % 86400, 1)
    out["trial"] = trial(s)           # 시험 점수(12/25) — 판정에는 쓰지 않음
    g, wd = s.get("geo"), out["wd"] or 0
    mmpx = _env_f("OHS_LASER_MM_PX", 1.70)
    out["pad"] = round(max(0.0, (wd - (g[1] - g[0]) * mmpx) / 2)) if g and wd > 300 else 0    # 64칸 바깥, 한 번도 못 읽은 폭(한쪽 mm)
    gk = s.get("_gok")
    if gk:
        out["okw"] = [[min(gk[k]), max(gk[k])] if gk.get(k) else None for k in range(nb)]
    if not idx:
        return out
    e = max(1, _edge())
    vals = [v for k, r in enumerate(grid) if r is not None and not filled[k] for v in r[e:N - e]]
    md = _med(vals)
    noise = 1.4826 * _med([abs(v - md) for v in vals])
    # 화면용 '평평' 범위: 잡음 바닥(2σ)은 평평하게 그려 일부 웨이브가 눈에 띄게 (숫자는 실제 값 그대로)
    out["noise"] = round(noise, 2)
    out["db"] = round(max(0.15, min(0.5, 2 * noise)), 2) if smooth else 0.0
    thr = max(_levels()[0], out["db"] + 0.2)
    out["regions"] = _regions(grid, filled, N, nb, L, thr, out["sides"])
    out["regionThr"] = round(thr, 2)
    v, li, wi = _gpeak(grid, filled, N, s.get("_gok"))
    out["max"] = {"v": round(v, 2), "li": li, "wi": wi, "fromFront": round((li + 0.5) / nb * L), "level": _lv(v), "levelName": LV_NAME[_lv(v)]}
    zone = 0 if wi < N * 0.25 else 2 if wi > N * 0.75 else 1
    out["max"]["zone"] = zone
    out["max"]["where"] = [out["sides"][0] + " 가장자리", "가운데", out["sides"][1] + " 가장자리"][zone]
    out["cross"] = grid[li]
    out["line"] = [None if r is None else r[wi] for r in grid]
    return out


def thumb(res, i, nw=16, nl=24):
    d = surface(res, i)
    if d.get("error"):
        return None
    R, N = d["rows"], d["N"]
    g = []
    for k in range(nl):
        a, b = int(k * len(R) / nl), max(int(k * len(R) / nl) + 1, int((k + 1) * len(R) / nl))
        rs = [r for r in R[a:b] if r is not None]
        if not rs:
            g.append(None)
            continue
        row = []
        for j in range(nw):
            c0, c1 = int(j * N / nw), max(int(j * N / nw) + 1, int((j + 1) * N / nw))
            vals = [r[x] for r in rs for x in range(c0, c1)]
            row.append(round(max(vals, key=abs), 1) if vals else 0)
        g.append(row)
    return {"i": i, "g": g, "max": (d.get("max") or {}).get("v"), "lv": (d.get("max") or {}).get("level"), "n": d["n"], "cov": d["cov"],
            "db": d.get("db", 0), "nreg": len(d.get("regions") or [])}


# ───────────────────────── 녹화 영상 · 판정 그림 ─────────────────────────
def _time_at(tr, coord):
    """누적 위치가 coord에 처음 닿는 PLC 시각(초)."""
    T, L = tr["T"], tr["L"]
    for k in range(1, len(T)):
        a, b = L[k - 1], L[k]
        if a < coord <= b and b > a:
            return T[k - 1] + (coord - a) / (b - a) * (T[k] - T[k - 1])
    return None


def media_of(res, i):
    """판이 레이저 아래를 지나간 시간(카메라 시각) → 녹화 영상(카메라 2) 위치 + 그 사이 평탄도 판정 그림."""
    s = next((x for x in res["sheets"] if x["i"] == i), None)
    if not s:
        return {"error": "그 판이 없습니다"}
    tr, lag, cam = res["tr"], res["lag"]["used"], res["camMm"]
    an = res.get("anchor")
    if an and not an.get("unused") and an.get("off") is not None:
        lag = an["off"]          # 판마다 맞춘 카메라−PLC 시각 차(중앙값)
    ta = _time_at(tr, s["start"] - cam)    # 판 앞 끝이 레이저에 온 때(코일 쪽: 앞 끝 − 2m, 나이프 뒤: 앞 끝 + 2m를 보냈을 때)
    tb = _time_at(tr, s["end"] - cam)
    if cam < 0 and s.get("t2") is not None:   # 나이프 뒤: 뒤 끝은 잘린 뒤 컨베이어로 2m 가서 지나감
        vc = conv_speed(tr)[0]
        tb = s["t2"] - cam / vc
        if s["cut"] <= -cam or ta is None:     # 2m보다 짧은 판은 잘린 뒤에야 앞 끝이 옴
            ta = s["t2"] + (-cam - s["cut"]) / vc
    if ta is None:
        return {"error": "이 판이 레이저를 지난 시각을 찾지 못했습니다"}
    ta += lag
    tb = (tb + lag) if tb is not None else ta + (s["cut"] or 2438) / tr["v"]
    db, lit = C["db"], C["lit"]
    out = {"i": i, "from": _ts(ta), "to": _ts(tb), "sec": round(tb - ta, 1)}
    sg = db.q("SELECT segment_id seg,DATE_FORMAT(started_at,'%Y-%m-%d %H:%i:%s') st,DATE_FORMAT(ended_at,'%Y-%m-%d %H:%i:%s') en,files "
              f"FROM recording_segment WHERE started_at<={lit(_ts(ta))} AND ended_at>={lit(_ts(ta))} ORDER BY started_at DESC LIMIT 1")
    if sg:
        g = sg[0]
        try:
            files = json.loads(g.get("files") or "[]")
        except Exception:  # noqa: BLE001
            files = []
        f2 = next((x for x in files if x.get("camera") == 2), None)
        if f2:
            st = C["esec"](C["parse"](g["st"]))
            # 녹화 시간 = 녹화 시작부터 흐른 실제 시간(12/10 판정 163건으로 확인: 기울기 1.0000, ±0.5초)
            out["video"] = {"seg": g["seg"], "file": f2.get("name"), "st": g["st"][11:19], "en": (g.get("en") or "")[11:19],
                            "t": max(0, int(ta - st - 3)), "dur": round(tb - ta + 6)}
    if "video" not in out and db.q("SELECT segment_id seg FROM recording_segment "
                                   f"WHERE started_at BETWEEN {lit(_ts(ta - 43200))} AND {lit(_ts(ta))} AND ended_at IS NULL LIMIT 1"):
        out["recOpen"] = True        # 아직 녹화 중인 파일은 끝나야 열림(12/24 C-705)
    det = db.q("SELECT id,DATE_FORMAT(captured_at,'%H:%i:%s') t,metric m,score sc FROM detection_alert WHERE camera_id=2 AND captured_at BETWEEN "
               f"{lit(_ts(ta - 2))} AND {lit(_ts(tb + 2))} ORDER BY captured_at LIMIT 12")
    out["det"] = [{"id": r["id"], "t": r["t"], "m": r.get("m"), "sc": _num(r.get("sc"))} for r in det]
    fl = db.q("SELECT id,DATE_FORMAT(captured_at,'%H:%i:%s') t,final_judge j,worst_feature w FROM flatness_plate WHERE captured_at BETWEEN "
              f"{lit(_ts(ta - 2))} AND {lit(_ts(tb + 30))} ORDER BY captured_at LIMIT 4")
    out["judge"] = [{"id": r["id"], "t": r["t"], "j": r.get("j"), "w": r.get("w")} for r in fl]
    return out


# ───────────────────────── 응답용 ─────────────────────────
def sheet_list(res):
    out = []
    for s in res["sheets"]:
        out.append({"i": s["i"], "box": s["box"], "fromTop": s["fromTop"], "t": _ts(s["t"]), "cut": s["cut"], "partial": bool(s.get("partial")),
                    "n": s["n"], "cov": s["cov"], "wcov": s.get("wcov"), "wpx": s.get("wpx"), "gap": s["gap"], "hmax": s.get("hmax"), "lv": s.get("lv"),
                    "fed": round(s["fed"]) if s.get("partial") else None})
    return out


def meta(res):
    tr, erp = res["tr"], res["erp"] or {}
    done = sum(1 for s in res["sheets"] if not s.get("partial"))
    est = erp.get("estSheets")
    if est is None and erp.get("estLen") and res["sheets"]:
        est = math.floor(erp["estLen"] / (res["sheets"][0]["cut"] or 2438))
    # 장수 기준 = 가공규격(작업지시에 적힌 박스별 장수). 장수가 안 적혀 있으면 가공규격 길이 + 코일 무게로 환산
    basis = ("rule", erp.get("planTotal"), "가공규격 " + " + ".join(str(x) for x in erp.get("boxPlan") or []) + (" + 처음 1장" if erp.get("headExtra") else "")) \
        if erp.get("planTotal") is not None else (("weight", est, f"가공규격 {erp.get('rule') or ''} · 무게 {erp.get('weight') or 0:,.0f}kg 환산") if est is not None else (None, None, "가공규격 장수 정보 없음"))
    acc = []
    lg = res["lag"]
    an = res.get("anchor")
    if an and not an.get("unused"):
        if an.get("belt"):
            acc.append({"k": "anchor", "ok": True, "text": f"판마다 시각 맞춤: 판 사이 빈 벨트가 끝나는 때(다음 판 앞 끝 도착) {an['n']}번 ↔ PLC 판 {an['cuts']}장 짝지음(두 시계 차이 중앙값 {an['off']:+.1f}초), 판 뒤 끝은 빈 벨트가 시작되는 때로 맞춤"})
        else:
          acc.append({"k": "anchor", "ok": True, "text": f"판마다 시각 맞춤: 카메라에 찍힌 '절단 멈춤' {an['n']}번 ↔ PLC 절단 {an['cuts']}번 짝지음(두 시계 차이 중앙값 {an['off']:+.1f}초) — 판 앞 끝·뒤 끝 기준 위치를 매 판 다시 맞춤"})
    elif an:
        acc.append({"k": "anchor", "ok": False, "text": f"카메라 '절단 멈춤' {an['events']}번 찾았으나 PLC 절단과 짝이 부족 → 시간 차 방식 사용"})
    if not (an and not an.get("unused")):
      acc.append({"k": "lag", "ok": lg["ok"], "text": (f"카메라↔PLC 시간 차 {lg['used']:+.1f}초 (자동 맞춤, 점수 {lg['score']})" if lg["ok"]
                                                    else f"카메라↔PLC 시간 차: 이 코일은 아직 맞춤 전 → {lg['used']:+.1f}초 사용 ({'앞 코일에서 맞춘 값' if lg['used'] != lg['set'] else '설정값'})")})
    cv = res.get("conv") or {}
    if res["camMm"] < 0:
        acc.append({"k": "cam", "ok": True, "text": f"레이저 = 나이프 뒤 {-res['camMm']:,.0f} mm(12/22 사용자 확인): 판 앞쪽은 레벨러 이송, 잘린 뒤 나머지는 컨베이어로 지나감"})
        bl = res.get("belt")
        if bl:
            acc.append({"k": "belt", "ok": True, "text": (f"판 사이 빈 벨트 장면 {round(bl['frac'] * 100)}% 빼고 계산(선 밝기 모양으로 구분: 벨트는 폭 전체가 고르게 밝고 철판은 가운데만 밝음)" if bl.get("by") == "er" else f"판 사이 빈 벨트 장면 {round(bl['frac'] * 100)}% 빼고 계산(벨트 위 선 {bl['beltW']}px, 판 위 선 {bl['plateW']}px로 구분)")})
        acc.append({"k": "conv", "ok": bool(cv.get("set")), "text": (f"컨베이어 속도 약 {cv.get('v')} mm/s (빈 벨트 시작 시각으로 잰 값)" if cv.get("set") == "est" else f"컨베이어 속도 {cv.get('v')} mm/s (설정값)" if cv.get("set")
                    else f"컨베이어 속도 PLC에 없음 → 레벨러 이송 속도 {cv.get('v')} mm/s로 가정 — 판 뒤쪽 2m 위치는 추정")})
    else:
        acc.append({"k": "cam", "ok": res["camSet"], "text": (f"절단 나이프 ~ 레이저 거리 {res['camMm']:,.0f} mm 반영(레이저가 코일 쪽)" if res["camSet"]
                                                              else "카메라~절단 칼날 거리 미보정(0 mm) — 판 경계가 그만큼 밀려 있을 수 있음")})
    err = 80 if (an and not an.get("unused")) else round(tr["v"] * (0.3 if lg["ok"] else 1.0))   # 판마다 맞춤: 합성 시험 위치 오차 중앙 45~67mm
    return {"coil": res["coil"], "day": res["day"], "company": erp.get("company"), "spec": erp.get("spec"), "rule": erp.get("rule"),
            "wd": erp.get("wd"), "planTotal": erp.get("planTotal"), "estSheets": est, "done": done,
            "count": {"basis": basis[0], "n": basis[1], "text": basis[2], "plc": done},
            "base": res.get("base"), "boxes": res["boxes"],
            "speed": round(tr["v"] * 0.06, 1), "speedSet": tr["spset"], "resets": len(tr["resets"]), "profiles": res["nprof"],
            "lag": res["lag"], "camMm": res["camMm"], "accuracy": acc, "anchor": res.get("anchor"), "posErr": err, "still": res.get("still", 0), "movingN": res.get("moving", 0),
            "from": _ts(tr["t0"]), "to": _ts(tr["t1"])}


# ───────────────────────── 등록 ─────────────────────────
def _day_of(coil):
    r = C["db"].q("SELECT DATE_FORMAT(MAX(TIMESTAMP),'%Y-%m-%d') d FROM LEVELING_DATA WHERE COIL_ID=" + C["lit"](coil))
    return (r[0].get("d") if r else None) or C["now_kst"]().strftime("%Y-%m-%d")


def current_coil():
    """지금 작업 코일: 최근 10분 PLC 코일 번호(0000 제외) → 없으면 작업지시 진행중."""
    n = C["now_kst"]()
    r = C["db"].q("SELECT COIL_ID c FROM LEVELING_DATA WHERE TIMESTAMP>=" + C["lit"](C["fmt"](n - dt.timedelta(minutes=10))) +
                  " AND COIL_ID NOT REGEXP '^0*$' ORDER BY TIMESTAMP DESC LIMIT 1")
    if r and r[0].get("c"):
        return r[0]["c"], True
    a = C["db"].q("SELECT product_name p FROM erp_data WHERE work_type='LEVELLING' AND status='진행중' ORDER BY update_time DESC LIMIT 1")
    if a:
        return a[0]["p"], True
    # 지금 작업이 없으면 최근 하루 안 마지막 작업
    r = C["db"].q("SELECT COIL_ID c,DATE_FORMAT(TIMESTAMP,'%Y-%m-%d') d FROM LEVELING_DATA WHERE TIMESTAMP>=" + C["lit"](C["fmt"](n - dt.timedelta(hours=36))) +
                  " AND COIL_ID NOT REGEXP '^0*$' ORDER BY TIMESTAMP DESC LIMIT 1")
    return (r[0]["c"], False) if r and r[0].get("c") else (None, False)


def register(app, ctx):
    C.update(ctx)
    from fastapi.responses import FileResponse
    j, safe = ctx["json"], ctx["safe_day"]

    def _get(coil, date, live=False):
        day = safe(date) if date else _day_of(coil)
        return coil_calc(coil, day, live=live)

    @app.get("/flat-cut")
    def page_flat_cut():
        """절단 판 입체 — 실제로 잘린 판 1장마다 레이저 실측 표면, 지금 작업·지난 작업 (2026-12-11)."""
        return FileResponse(str(ctx["static"] / "flat-cut.html"), media_type="text/html", headers={"Cache-Control": "no-store"})

    @app.get("/api/cut/version")
    def api_cut_version():
        """이 서비스가 지금 어떤 패치로 돌고 있는지: 패치 시각(코드에 적은 값)·개발 PC 반영 시각(파일 시각)·배포 버전."""
        import os
        here = os.path.dirname(os.path.abspath(__file__))
        def mt(name):
            try:
                return C["fmt"](dt.datetime(1970, 1, 1) + dt.timedelta(seconds=os.path.getmtime(os.path.join(here, name)) + 9 * 3600))
            except Exception:  # noqa: BLE001
                return None
        ver = None
        try:
            with open(os.path.join(here, "deployed.txt"), encoding="ascii", errors="ignore") as f:
                ver = f.read().strip()[:7] or None
        except Exception:  # noqa: BLE001
            pass
        return j({"ver": PATCH["ver"], "patch": PATCH["at"], "note": PATCH["note"], "deployed": max(filter(None, [mt("levcut.py"), mt("static/flat-cut.html")]), default=None),
                  "v": ver})

    @app.get("/api/cut/now")
    def api_cut_now():
        try:
            def f():
                coil, active = current_coil()
                line = ctx["line_state"]()
                out = {"coil": coil, "active": active, "line": line, "now": C["fmt"](C["now_kst"]())}
                if coil:
                    day = C["now_kst"]().strftime("%Y-%m-%d") if active else _day_of(coil)
                    out["day"] = day
                    res = coil_calc(coil, day, live=active)
                    if res:
                        out["meta"] = meta(res)
                        last = [s for s in res["sheets"] if not s.get("partial")]
                        parts = [s for s in res["sheets"] if s.get("partial")]
                        part = parts[-1] if parts else None
                        out["last"] = last[-1]["i"] if last else None
                        out["lastAt"] = _ts(last[-1]["t"]) if last else None
                        out["partial"] = {"i": part["i"], "fed": round(part["fed"]), "cut": part["cut"]} if part else None
                sp = ctx["sampler"]()
                out["sampler"] = sp.stat if sp else None
                return out
            return j(ctx["cached"]("cut:now", 3, f))
        except Exception as e:  # noqa: BLE001
            return j({"error": str(e)[:200]}, 503)

    @app.get("/api/cut/coils")
    def api_cut_coils(date: str | None = None):
        day = safe(date)
        try:
            def f():
                d0, d1 = day + " 00:00:00", (dt.datetime.strptime(day, "%Y-%m-%d") + dt.timedelta(days=1)).strftime("%Y-%m-%d") + " 00:00:00"
                rows = C["db"].q("SELECT COIL_ID c,DATE_FORMAT(MIN(TIMESTAMP),'%H:%i') a,DATE_FORMAT(MAX(TIMESTAMP),'%H:%i') b,COUNT(*) n FROM LEVELING_DATA "
                                 f"WHERE TIMESTAMP>={C['lit'](d0)} AND TIMESTAMP<{C['lit'](d1)} AND COIL_ID NOT REGEXP '^0*$' "
                                 "GROUP BY COIL_ID HAVING COUNT(*)>=30 ORDER BY MIN(TIMESTAMP)")
                out = []
                for r in rows:
                    e = erp_info(r["c"]) or {}
                    out.append({"coil": r["c"], "from": r["a"], "to": r["b"], "company": e.get("company"), "spec": e.get("spec"),
                                "plan": e.get("planTotal")})
                return {"day": day, "coils": out}
            return j(ctx["cached"](f"cut:coils:{day}", 30, f))
        except Exception as e:  # noqa: BLE001
            return j({"error": str(e)[:200]}, 503)

    @app.get("/api/cut/sheets")
    def api_cut_sheets(coil: str, date: str | None = None, live: int = 0):
        try:
            res = _get(coil, date, bool(live))
            if not res:
                return j({"error": "이 코일의 PLC 기록이 없습니다", "coil": coil})
            return j({"meta": meta(res), "sheets": sheet_list(res)})
        except Exception as e:  # noqa: BLE001
            return j({"error": str(e)[:200]}, 503)

    @app.get("/api/cut/surface")
    def api_cut_surface(coil: str, sheet: int, date: str | None = None, live: int = 0, raw: int = 0):
        try:
            res = _get(coil, date, bool(live))
            if not res:
                return j({"error": "이 코일의 PLC 기록이 없습니다"})
            return j(surface(res, int(sheet), smooth=not raw))
        except Exception as e:  # noqa: BLE001
            return j({"error": str(e)[:200]}, 503)

    @app.get("/api/cut/media")
    def api_cut_media(coil: str, sheet: int, date: str | None = None, live: int = 0):
        try:
            res = _get(coil, date, bool(live))
            if not res:
                return j({"error": "이 코일의 PLC 기록이 없습니다"})
            return j(ctx["cached"](f"cut:media:{coil}:{date}:{sheet}:{res['lag']['used']}", 30, lambda: media_of(res, int(sheet))))
        except Exception as e:  # noqa: BLE001
            return j({"error": str(e)[:200]}, 503)

    @app.get("/api/cut/thumbs")
    def api_cut_thumbs(coil: str, a: int, b: int, date: str | None = None, live: int = 0):
        try:
            res = _get(coil, date, bool(live))
            if not res:
                return j({"error": "이 코일의 PLC 기록이 없습니다"})
            a2, b2 = max(1, int(a)), min(int(b), int(a) + 59)
            return j({"thumbs": [t for t in (thumb(res, i) for i in range(a2, b2 + 1)) if t]})
        except Exception as e:  # noqa: BLE001
            return j({"error": str(e)[:200]}, 503)

    @app.get("/api/cut/diag")
    def api_cut_diag(coil: str, date: str | None = None):
        """정확도 점검: 절단 규칙 비교·속도·시간 차 맞춤 곡선·PLC 줄 간격."""
        try:
            day = safe(date) if date else _day_of(coil)
            w = _window(coil, day)
            if not w:
                return j({"error": "기록 없음"})
            rows = _rows(*w)
            old = sum(1 for a, b in zip(rows, rows[1:]) if a["mv"] - b["mv"] > 100 and 100 <= a["cut"] < 20000)
            res = coil_calc(coil, day)
            tr = res["tr"]
            P = C["prof"].between(tr["t0"] - 10, tr["t1"] + 10)
            if res.get("base"):
                bv = res["base"]["v"]
                P = [(ts, x0, x1, y, [hv - b for hv, b in zip(h, bv)]) for ts, x0, x1, y, h in P]
            curve = []
            estimate_lag(tr, P, curve)
            gaps = [round(b["t"] - a["t"]) for a, b in zip(rows, rows[1:])]
            dbnow = C["db"].q("SELECT DATE_FORMAT(NOW(),'%Y-%m-%d %H:%i:%s') n")
            fps = None
            if len(P) > 10:
                dts = [b[0] - a[0] for a, b in zip(P, P[1:]) if 0 < b[0] - a[0] < 2]
                fps = round(1 / _med(dts), 2) if dts else None
            per_sheet = [len(s["prof"]) for s in res["sheets"]]
            return j({"coil": coil, "day": day, "cutsOld": old, "cutsNew": len(tr["cuts"]), "resets": tr["resets"][:30],
                      "v": round(tr["v"]), "spset": tr["spset"], "plcGap": {str(g): gaps.count(g) for g in sorted(set(gaps))[:8]},
                      "lag": res["lag"], "curve": curve, "profiles": len(P), "fpsMedian": fps,
                      "perSheet": {"min": min(per_sheet) if per_sheet else 0, "med": _med(per_sheet), "max": max(per_sheet) if per_sheet else 0},
                      "dbNow": dbnow[0]["n"] if dbnow else None, "pcNow": C["fmt"](C["now_kst"]()), "plan": (res["erp"] or {}).get("boxPlan"),
                      "boxes": [{"n": b["n"], "raw": b["raw"], "count": b["count"], "plan": b["plan"]} for b in res["boxes"]]})
        except Exception as e:  # noqa: BLE001
            return j({"error": str(e)[:200]}, 503)

    @app.get("/api/cut/raw")
    def api_cut_raw(t0: str, t1: str):
        """점검용: 레이저 단면 원본(최대 20분)."""
        try:
            a, b = C["esec"](C["parse"](t0)), C["esec"](C["parse"](t1))
            b = min(b, a + 1200)
            P = C["prof"].between(a, b)
            er = C["prof"].kinds(a, b)
            return j({"rows": [[round(ts, 2), x0, x1, y, [round(v, 2) for v in h], er.get(round(ts, 2))] for ts, x0, x1, y, h in P]})
        except Exception as e:  # noqa: BLE001
            return j({"error": str(e)[:200]}, 503)
