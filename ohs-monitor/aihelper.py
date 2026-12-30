# -*- coding: utf-8 -*-
"""레벨러 AI 헬퍼 — 장비 그림 한 페이지 (개발 PC, 새 서비스 2026-12-24)

작업 목록에서 코일을 고르면 한 페이지에서 박스 선택·몇 장째·장비 상태·문제와 할 일을 모두 본다.
- 읽기: 공장 DB(작업 지시·검사 구간·PLC)는 개발 PC가 한 번만 읽어 모든 화면에 나눔. 평탄도는 levcut 판 계산, 표면은 lvline surf_day 결과를 그대로 씀.
- 쓰기: 박스 시작·전환·완료는 지금 상용판(/leveler)과 같은 브리지(leveler-pad-v3)로만 보냄. 한줌 소스와 기존 브리지는 고치지 않음.
- 중지·다음 날 잇기: '중지'는 개발 PC 파일(ai_helper.json)에만 적고 장비로는 아무것도 보내지 않음.
  다음 날(며칠 뒤 포함) 코일 번호가 비어 있고 라인이 실제로 움직이면 같은 코일·박스로 한 번만 시작 신호를 보냄.
  중지를 누르지 않은 코일은 절대 저절로 잇지 않고 화면에서 물어봄.
  점심(당일 11:30~13:40에 번호가 빠진 경우)은 leveler-keep-coil 함수 몫이라 15:00까지 여기서는 보내지 않음(두 번 보내지 않게).
화면: /ai-helper   API: /api/ah/state(읽기) · /api/ah/act(누르기)
"""
import datetime as dt
import json
import math
import re
import threading
import time
import urllib.error
import urllib.request

import coilfix as CF
import lvline as LV

C = {}
SB = "https://mnlnbwcbgfgftdgawanh.supabase.co"
PAD, KEEP = SB + "/functions/v1/leveler-pad-v3", SB + "/functions/v1/leveler-keep-coil"
HD = {"apikey": LV.ANON, "Authorization": "Bearer " + LV.ANON, "User-Agent": "ohs-monitor", "Content-Type": "application/json"}
INNER = 560          # 코일 안지름(508·610 가운데 값) — 무게로 계산한 지름은 어림값
KEEP_DAYS = 7        # 못 끝낸 작업을 이만큼까지 기억(주말·휴일)
P, PL = {}, threading.Lock()      # 부분별 최신 값 {이름: (시각, 값)}
VIEW = {"at": 0.0}                # 마지막으로 화면이 물어본 시각
JOB = {"cur": None}               # 지금 보내는 중이거나 방금 보낸 신호 1건
ACT = threading.Lock()


# ───────── 작은 도구 ─────────
def now():
    return C["now_kst"]()


def s19(v):
    return str(v)[:19].replace("T", " ") if v else None


def secs(a, b):
    """두 시각 글자(YYYY-MM-DD HH:MM:SS)의 차이(초)."""
    f = "%Y-%m-%d %H:%M:%S"
    return (dt.datetime.strptime(a, f) - dt.datetime.strptime(b, f)).total_seconds()


def day_add(day, n):
    return (dt.datetime.strptime(day, "%Y-%m-%d") + dt.timedelta(days=n)).strftime("%Y-%m-%d")


def ok_coil(c):
    return bool(re.fullmatch(r"[A-Za-z0-9_\-]{2,40}", c or "")) and not re.fullmatch(r"0+", c)


def put(k, v):
    with PL:
        P[k] = (time.time(), v)


def val(k, default=None):
    return P[k][1] if k in P else default


def age(k):
    return time.time() - P[k][0] if k in P else 1e9


def http(url, body=None, timeout=20):
    """JSON 요청. 4xx·5xx도 본문이 JSON이면 그대로 돌려줌."""
    req = urllib.request.Request(url, headers=HD, data=None if body is None else json.dumps(body).encode("utf-8"))
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        return json.loads(e.read().decode("utf-8"))


def rule(s):
    """가공 규격 '4X3000=138, 4X3000=나머지(68), 메모' → 박스 [{w, len, plan, rest}] + 메모."""
    boxes, memo = [], []
    for part in str(s or "").split(","):
        part = part.strip()
        m = re.match(r"^([\d.]+)\s*[xX×*]\s*(\d{2,5})\s*(?:=\s*(.*))?$", part)
        if not m:
            if part:
                memo.append(part)
            continue
        n = re.search(r"\d+", m[3] or "")
        boxes.append({"w": width(float(m[1])), "len": int(m[2]), "plan": int(n[0]) if n else None, "rest": not n or bool(re.search(r"[(나]", m[3]))})
    return boxes, ", ".join(memo)


def width(w):
    return {3: 914, 4: 1219, 5: 1524}.get(w, w) if w <= 10 else w


def spec(s):
    """'0.95X4XC' → (두께, 폭)."""
    m = re.match(r"^\s*([\d.]+)\s*[xX×*]\s*([\d.]+)", str(s or ""))
    return (float(m[1]), width(float(m[2]))) if m else (None, None)


# ───────── 중지·이어짐 기록(개발 PC 파일) ─────────
class Memo:
    """{"stop": 중지한 작업, "auto": 저절로 이은 기록, "seen": 확인한 물음}"""

    def __init__(self, path):
        self.path, self.lock = path, threading.RLock()
        try:
            self.d = json.loads(path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            self.d = {}
        except (OSError, ValueError) as e:      # 깨진 파일이면 저절로 잇지 않음(중지 기록이 없는 것과 같음)
            print("[ai-helper] memo", str(e)[:120], flush=True)
            self.d = {}

    def set(self, **kw):
        with self.lock:
            d = {**self.d, **kw}
            d = {k: v for k, v in d.items() if v is not None}
            self.path.parent.mkdir(parents=True, exist_ok=True)
            tmp = self.path.with_suffix(".tmp")
            tmp.write_text(json.dumps(d, ensure_ascii=False), encoding="utf-8")
            tmp.replace(self.path)
            self.d = d          # 파일에 남은 다음에만 바꿈


# ───────── 읽어 오기 ─────────
F = "'%Y-%m-%d %H:%i:%s'"


def pull_base():
    lit, q, day = C["lit"], C["db"].q, now().strftime("%Y-%m-%d")
    frm = day_add(day, -KEEP_DAYS)
    segs = q(f"SELECT coil_id coil,box_id box,close_reason why,DATE_FORMAT(started_at,{F}) s,DATE_FORMAT(ended_at,{F}) e FROM recording_segment "
             f"WHERE kind='JOB' AND started_at>={lit(frm)} ORDER BY started_at LIMIT 400")
    segs = [dict(x, box=int(x.get("box") or 0)) for x in segs if ok_coil(x.get("coil"))]
    stop = C["memo"].d.get("stop") or {}
    more = f" OR id={int(stop['id'])}" if stop.get("id") else ""
    # 장비를 끄면 한줌이 지시를 '완료'로 바꾸고 시작 시각을 지움(12/28 유창) → 시작 시각이 아니라 실제로 작업한 코일 번호로 찾음
    if segs:
        more += f" OR (work_date>={lit(day_add(frm, -7))} AND product_name IN ({','.join(sorted({lit(x['coil']) for x in segs}))}))"
    rows = q("SELECT id,product_name coil,company_name cu,specification spec,used_weight kg,process_rule rule,status st,completed_boxes done,"
             f"DATE_FORMAT(started_at,{F}) sa,DATE_FORMAT(update_time,{F}) ut,DATE_FORMAT(work_date,'%Y-%m-%d') wd FROM erp_data "
             f"WHERE work_type='LEVELLING' AND (work_date={lit(day)} OR status='진행중' OR (work_date>={lit(frm)} AND work_date<={lit(day)} AND status='준비'){more}) ORDER BY id")
    ing = q(f"SELECT COIL_ID coil,BOXIDX box,DATE_FORMAT(TIMESTAMP,{F}) at FROM ING_DATA WHERE WORK_TYPE='LEVELLING' LIMIT 1")
    put("base", {"day": day, "orders": rows, "ing": ing[0] if ing else {}, "segs": segs})


def cuts_of(day):
    """그날 절단 [(시각, 코일)] 시각 순. 세는 법은 레벨링 라인 화면과 같음(lvline._cut_times)."""
    def f():
        return sorted((s19(t), c) for c, ts in LV._cut_times(day).items() for t in ts)
    return f() if day == now().strftime("%Y-%m-%d") else C["cached"]("ah:cuts:" + day, 3600, f)


def pull_plc():
    day = now().strftime("%Y-%m-%d")
    rows = LV._buf(day)["rows"]
    k = {n: i for i, n in enumerate(LV.KEYS)}
    tail = [{"t": s19(r[k["ts"]]), "coil": r[k["c"]], "mv": r[k["mov"]], "len": r[k["cutlen"]], "spd": r[k["spd"]]} for r in rows[-40:]]
    last = tail[-1] if tail else None
    num = next((s19(r[k["ts"]]) for r in reversed(rows) if ok_coil(r[k["c"]])), None)      # 오늘 코일 번호가 마지막으로 있던 시각
    mv = [r["mv"] for r in tail if r["mv"] is not None and last and secs(last["t"], r["t"]) <= 30]
    fresh = bool(last) and secs(now().strftime("%Y-%m-%d %H:%M:%S"), last["t"]) < 60
    put("plc", {"day": day, "last": last, "fresh": fresh, "blank": bool(last) and not ok_coil(last["coil"]), "numAt": num,
                "moving": fresh and len(mv) > 1 and max(mv) - min(mv) > 50, "cuts": cuts_of(day)})


def pull_tension():
    s = http(SB + "/rest/v1/ai_tension_settings?select=enabled,capture_interval_sec,last_seen_at,last_state&limit=1", timeout=12)[0]
    r = http(SB + "/rest/v1/ai_tension_readings?select=captured_at,output_percent,thickness_um,start_dia_mm&order=id.desc&limit=12", timeout=12)
    kst = lambda v: (dt.datetime.fromisoformat(v[:19]) + dt.timedelta(hours=9)).strftime("%Y-%m-%d %H:%M:%S") if v else None  # noqa: E731
    f = lambda v: float(v) if v not in (None, "") else None  # noqa: E731
    put("ten", {"seen": kst(s.get("last_seen_at")), "state": s.get("last_state"), "on": s.get("enabled") is not False, "every": int(s.get("capture_interval_sec") or 60),
                "rows": [{"t": kst(x["captured_at"]), "out": f(x["output_percent"]), "thk": f(x["thickness_um"]), "dia": f(x["start_dia_mm"])} for x in r]})


def pull_phone():
    """텐션 화면을 찍는 휴대폰(IP Webcam)이 답하는지. 잇달아 2번 실패해야 '안 됨'."""
    try:
        with urllib.request.urlopen(C["phone"], timeout=5) as r:
            r.read(200)
        ok = True
    except urllib.error.HTTPError:
        ok = True
    except Exception:  # noqa: BLE001
        ok = False
    o = val("phone") or {"fail": 0, "ever": False}
    put("phone", {"fail": 0 if ok else o["fail"] + 1, "ever": o["ever"] or ok})


def pull_weight():
    d = http(LV.FN + "?mode=list&date=" + now().strftime("%Y-%m-%d"), timeout=30)
    put("kg", {(x.get("coil"), x.get("company")): x.get("weight") for x in (d.get("done") or []) + (d.get("waiting") or []) + [d.get("running") or {}]})


def pull_flat():
    j = running()
    if not j:
        return put("flat", None)
    day = now().strftime("%Y-%m-%d")
    rows, _ = C["coil_rows"](j["o"]["coil"], day)
    seen = C["verified"](j["o"]["coil"])
    # 불량 의심 판: 많이 휨이고, 측정이 충분하거나 읽은 줄이 10줄 이상 (레벨링 라인 화면과 같은 기준)
    bad = [{"i": r[0], "t": s19(r[3])} for r in rows or [] if r[5] >= 3 and (r[6] == 2 or r[9] >= 10) and r[0] not in seen and r[3]]
    put("flat", {"coil": j["o"]["coil"], "bad": bad})


def pull_sensors():
    line = C["line_state"]()
    put("sens", {x["k"]: x["st"] for x in C["sensors"](line)})


def pull_surf():
    j = running()
    if not j:
        return put("surf", None)
    d = LV.C["surf_day"](now().strftime("%Y-%m-%d"))
    g = {}
    for o in d["rows"]:
        if o["c"] == j["o"]["coil"] and o["chk"] and not o["np"] and o["hl"] not in ("NORMAL", "DEFECT"):
            g[o["g"]] = {"i": o["g"], "t": s19(o["ts"])}
    put("surf", {"coil": j["o"]["coil"], "bad": sorted(g.values(), key=lambda x: x["t"])})


def pull_keep():
    p = val("plc") or {}
    hm = now().strftime("%H:%M")
    put("keep", http(KEEP, timeout=15) if "11:00" <= hm < "15:40" and (p.get("blank") or running()) else None)


# ───────── 판단 ─────────
def order(coil, oid=None):
    """같은 코일 번호의 지시가 여럿일 수 있음 → id를 알면 그것, 모르면 오늘 지시 먼저."""
    a = [o for o in (val("base") or {}).get("orders", []) if o["coil"] == coil]
    day = now().strftime("%Y-%m-%d")
    return next((o for o in a if oid and int(o["id"]) == int(oid)), None) or next((o for o in a if o["wd"] == day), None) or (a[-1] if a else None)


def alike(a, b):
    return all(a[k] == b[k] for k in ("coil", "cu", "rule", "kg"))


def again(o):
    """못 끝낸 지시가 다음 날 똑같이 다시 올라온 것이면 앞의 지시, 아니면 None(12/30 제일에스티 4597 → 4641). 장수와 끝난 박스를 이어받음."""
    q = next((x for x in reversed(val("base")["orders"]) if x["wd"] < o["wd"] and x["id"] != o["id"] and alike(x, o)), None)
    if not q:
        return None
    n = {k: [t for t in v if t[:10] < o["wd"]] for k, v in tally(q).items()}      # 다시 올라오기 전까지 자른 것만 봄
    return q if any(n.values()) and not finished(q, n) else None


def done_of(o):
    """끝난 박스. 한줌은 다시 시작한 작업의 예전 완료 기록을 지우지 않으므로, 지금 박스가 시작된 뒤 지시가 바뀐 적이 없으면 지금 박스부터는 끝난 것으로 보지 않음."""
    s = {int(x) for x in re.findall(r"\d+", str(o.get("done") or ""))}
    q = again(o)
    if q:
        s |= done_of(q)
    g = val("base")["ing"]
    if o["st"] == "진행중" and g.get("coil") == o["coil"] and g.get("box") and g.get("at") and o.get("ut") and secs(o["ut"], g["at"]) <= 3:
        s = {b for b in s if b < int(g["box"])}
    return s


def running():
    """지금 진행 중인 지시와 박스 {o, box} — 한줌 작업 지시 상태와 ING_DATA 기준."""
    b = val("base")
    if not b:
        return None
    g, rn = b["ing"], [o for o in b["orders"] if o["st"] == "진행중"]
    o = next((x for x in rn if x["coil"] == g.get("coil") and x["wd"] == b["day"]), None) or next((x for x in rn if x["coil"] == g.get("coil")), None) or (rn[0] if rn else None)
    if not o:
        return None
    box = int(g["box"]) if g.get("coil") == o["coil"] and g.get("box") else None
    return {"o": o, "box": box if box and box not in done_of(o) else None}


def since(o):
    """이 지시를 세기 시작하는 날. 이어서 시작하면 한줌이 지시 날짜를 오늘로 옮기므로(12/29 유창) 지시 날짜를 믿지 않고,
    같은 번호의 앞 지시가 있을 때만 그 지시 날짜 다음 날부터 셈(앞 지시와 섞이지 않게)."""
    b, q = val("base"), again(o)
    if q:
        return since(q)
    wd = [x["wd"] for x in b["orders"] if x["coil"] == o["coil"] and x["id"] != o["id"] and x["wd"] < o["wd"]]
    return day_add(max(wd), 1) if wd else day_add(b["day"], -KEEP_DAYS)


def tally(o, cur=None):
    """이 지시의 박스별 장수 {박스: [절단 시각]}. 어제 자른 것도 이어서 셈.
    검사 구간 안 = 그 박스, 구간이 끝난 뒤 다음 박스 시작 전 = 다음 박스. 번호 없이 자른 판은 앞뒤 구간이 같은 코일일 때만 넣음."""
    b, coil = val("base"), o["coil"]
    segs = [s for s in b["segs"] if s["s"][:10] >= since(o)]
    days = sorted({s["s"][:10] for s in segs if s["coil"] == coil} | {b["day"]})
    cuts = [x for d in days for x in ((val("plc") or {}).get("cuts") or [] if d == b["day"] else cuts_of(d))]
    mine = [s for s in segs if s["coil"] == coil and s["box"]]
    if cur and not (mine and not mine[-1]["e"] and mine[-1]["box"] == cur):
        at = b["ing"].get("at") or b["day"]
        mine = [s for s in mine if s["s"] < at] + [{"s": at, "e": None, "box": cur, "why": None}]

    def box(t):
        """구간 안 = 그 박스. 사람이 박스를 끝낸 뒤 = 다음 구간의 박스. 전원·2시간 제한으로 검사만 꺼진 뒤 = 아직 그 박스
        (12/29 제일에스티: 박스 4의 36장이 다음 날 박스 5로 나오던 것)."""
        i = next((i for i in range(len(mine) - 1, -1, -1) if mine[i]["s"] <= t), -1)
        p, n = mine[i] if i >= 0 else None, mine[i + 1] if i + 1 < len(mine) else None
        if p and (not p["e"] or t <= p["e"] or re.search("POWER_OFF|WATCHDOG", p["why"] or "")):
            return p["box"]
        return n["box"] if n else None

    out = {}
    for t, c in cuts:
        if ok_coil(c):
            if c != coil:
                continue
        else:
            prev = next((s for s in reversed(segs) if s["s"] <= t), None)
            nxt = next((s for s in segs if s["s"] > t), None)
            if not prev or prev["coil"] != coil or (nxt["coil"] != coil if nxt else bool(prev["e"])):
                continue
        f = CF.find(t)
        k = f[1] if f and f[0] == coil else box(t)      # 시작할 때 적어 둔 박스가 먼저
        if k:
            out.setdefault(k, []).append(t)
    return out


def boxes_of(o, cnt=None):
    """박스 목록. 장수가 안 적힌 지시는 무게로 어림(est)."""
    bs, memo = rule(o["rule"])
    th, w = spec(o["spec"])
    kg = weight(o)
    dn = done_of(o)
    if not bs:
        bs = [{"w": w, "len": None, "plan": None, "rest": True}]
    out = []
    for i, x in enumerate(bs):
        n, est = x["plan"], bool(x["rest"])
        if n is None and len(bs) == 1 and kg and th and x["len"] and (x["w"] or w):
            n = round(kg / (th * (x["w"] or w) * x["len"] * 7.85e-6))
        out.append({"b": i + 1, "len": x["len"], "plan": n, "est": est, "done": i + 1 in dn, "n": len((cnt or {}).get(i + 1, []))})
    return out, memo


def weight(o):
    k = (val("kg") or {}).get((o["coil"], o["cu"])) or o.get("kg")
    return float(k) if k else None


def info(o):
    th, w = spec(o["spec"])
    bs, _ = rule(o["rule"])
    return {"id": o["id"], "coil": o["coil"], "cu": o["cu"], "th": th, "w": bs[0]["w"] if bs else w, "len": bs[0]["len"] if bs else None, "wd": o["wd"]}


def finished(o, cnt):
    """다 자른 작업인지: 박스가 모두 끝났거나, 자른 장수가 계획(또는 자른 무게가 지시 무게)의 90% 이상."""
    bs, _ = boxes_of(o, cnt)
    if all(x["done"] or x["plan"] and x["n"] >= x["plan"] * .9 for x in bs):
        return True
    if all(x["plan"] for x in bs) and sum(x["n"] for x in bs) >= sum(x["plan"] for x in bs) * .9:
        return True
    th, w = spec(o["spec"])
    rb, kg = rule(o["rule"])[0], weight(o)
    cut = sum(len(v) * (rb[k - 1]["len"] or 0) * (rb[k - 1]["w"] or w or 0) for k, v in cnt.items() if 0 < k <= len(rb)) * (th or 0) * 7.85e-6
    return bool(kg and cut >= kg * .9)


def order_at(coil, day):
    """그날 작업한 지시: 그날까지 올라온 것 중 마지막, 없으면(이어 하면서 날짜가 옮겨짐) 그 뒤의 첫 지시."""
    a = [o for o in val("base")["orders"] if o["coil"] == coil]
    o = next((o for o in reversed(a) if o["wd"] <= day), a[0] if a else None)
    for x in a:                             # 똑같이 다시 올라온 지시가 있으면 새 지시로
        if o and o["st"] != "진행중" and x["wd"] > o["wd"] and alike(x, o) and again(x):
            o = x
    return o


def last_job():
    """마지막 작업이 덜 끝났으면 이어 할 후보 {o, box, seg, n}. 사람이 '작업 완료'를 눌렀으면 후보가 아님."""
    b = val("base")
    for s in reversed(b["segs"]):
        o = order_at(s["coil"], s["s"][:10])
        cnt = tally(o) if o else {}
        if s["s"][:10] < b["day"] and not any(cnt.values()):       # 지난 날 눌러만 보고 한 장도 안 자른 작업은 건너뜀
            continue
        if not o or not s["box"] or re.search(r"BOX_JOB_END|BOX_SWITCH", s["why"] or "") or finished(o, cnt):
            return None
        bs, _ = boxes_of(o, cnt)
        # 하던 박스부터. 그 박스가 이미 찼으면 남은 다음 박스
        x = next((q for q in bs if q["b"] == s["box"] and not q["done"] and not (q["plan"] and q["n"] >= q["plan"])), None) or next(
            (q for q in bs if not q["done"] and not (q["plan"] and q["n"] >= q["plan"])), None)
        return {"o": o, "box": x["b"], "seg": s, "n": x["n"], "len": x["len"]} if x else None
    return None


def left_over(o, cnt):
    """한줌에는 '완료'지만 실제로는 안 끝난 지시(장비를 끄거나 다른 코일을 고르면 저절로 '완료'가 됨)."""
    mine = [s for s in val("base")["segs"] if s["coil"] == o["coil"] and s["s"][:10] >= since(o)]
    return bool(mine) and not re.search("BOX_JOB_END", mine[-1]["why"] or "") and not finished(o, cnt)


def jobs(j):
    """작업 목록: 오늘 지시 + 지난 날 못 끝낸 지시."""
    b, out = val("base"), []
    begun = {x["coil"] for x in b["segs"]}
    for o in b["orders"]:
        mine = bool(j) and j["o"] is o
        cnt = tally(o, j["box"] if mine else None) if o["coil"] in begun else {}
        st = {"진행중": "run", "완료": "done"}.get(o["st"], "wait")
        if st == "done" and left_over(o, cnt):
            st = "wait"
        if o["st"] == "준비" and any(x["st"] == "진행중" and x is not o and alike(x, o) for x in b["orders"]):
            continue
        if o["st"] != "진행중" and o["wd"] < b["day"] and any(x["coil"] == o["coil"] and x["cu"] == o["cu"] and x["wd"] > o["wd"] for x in b["orders"]):
            continue                        # 같은 코일이 나중 날짜로 다시 올라옴 → 새 지시만
        # 같은 작업이 한 번 더 올라왔고 다른 하나를 이미 한 것이면 지난 날의 것은 뺌
        twin = o["st"] == "준비" and any(x is not o and (x["coil"], x["cu"], x["rule"]) == (o["coil"], o["cu"], o["rule"]) and x["st"] != "준비" for x in b["orders"])
        if o["wd"] == b["day"] or st == "run" or st == "wait" and not twin:
            out.append(dict(info(o), st=st, boxes=boxes_of(o, cnt)[0], cut=sum(len(v) for v in cnt.values()),
                            old=max((t[:10] for v in cnt.values() for t in v if t[:10] < b["day"]), default=o["wd"] if o["wd"] < b["day"] else None)))
    return out


def tension(j, cnt):
    """텐션 화면 읽기 상태와 시작 지름·두께가 맞는지."""
    T, ph, p = val("ten"), val("phone") or {}, val("plc") or {}
    out = {"cam": "wait", "dia": None, "want": None, "thk": None, "bad": None, "out": None}
    if not T:
        return out
    nw = now().strftime("%Y-%m-%d %H:%M:%S")
    quiet = secs(nw, T["seen"]) if T["seen"] else 1e9
    stale = quiet > max(360, T["every"] * 2 + 120)
    good = [r for r in T["rows"] if r["dia"]]
    out["since"] = T["seen"]
    if not T["on"] or T["state"] == "paused" and not stale:
        out["cam"] = "paused"
    elif T["state"] == "camera_lost" or ph.get("ever") and ph["fail"] >= 2 and (stale or T["state"] == "idle_line"):
        out["cam"] = "phone"
    elif stale:
        out["cam"] = "pc"
    elif T["rows"] and p.get("moving") and all(not r["dia"] and r["out"] is None for r in T["rows"][:3]) and secs(nw, T["rows"][0]["t"]) < 900:
        out["cam"] = "blind"            # 휴대폰 영상은 오는데 숫자를 하나도 못 읽음(텐션 장치 꺼짐·카메라 방향)
    else:
        out["cam"] = "ok"
    if not good:
        return out
    r = good[0]
    out.update(dia=r["dia"], thk=r["thk"] and r["thk"] / 1000, out=r["out"], at=r["t"], old=out["cam"] in ("phone", "pc", "paused", "blind") or secs(nw, r["t"]) > 3600)
    if not j or not j["box"] or out["old"]:
        return out
    o = j["o"]
    th, _ = spec(o["spec"])
    segs = [s["s"] for s in val("base")["segs"] if s["coil"] == o["coil"] and s["s"][:10] >= since(o)]
    mine = [x for x in good if segs and x["t"] > segs[0]]                    # 이 코일을 시작한 뒤에 읽은 값만 비교
    two = len(mine) > 1 and abs(mine[0]["dia"] - mine[1]["dia"]) <= 10       # 잘못 읽은 숫자 하나로 알리지 않게 두 번 같아야 함
    if two and th and mine[0]["thk"] and mine[1]["thk"] == mine[0]["thk"]:
        out["thkWant"], out["thkOk"] = th, abs(mine[0]["thk"] / 1000 - th) <= .06
    bs, memo = rule(o["rule"])
    w, kg = info(o)["w"], weight(o)
    fresh = not any(t[:10] < val("base")["day"] for v in cnt.values() for t in v)    # 어제부터 자른 코일은 처음 무게로 못 견줌
    if two and th and w and kg and fresh:
        d0 = math.sqrt(INNER ** 2 + 4 * kg / (7.85e-6 * w * math.pi))
        d = mine[0]["dia"]
        high = d > d0 * 1.25 and "출고" not in memo                          # 일부만 자르고 출고하는 코일은 지시 무게가 코일 전체보다 작음
        out["want"] = round(d0 / 10) * 10
        out["diaOk"] = not (d < d0 * .8 or high or abs(d - w) <= 3 and abs(d - d0) > d0 * .1)
        out["isW"] = abs(d - w) <= 3
    return out


def near_sheet(x, ts):
    """검출 시각 → 이 박스 몇 번째 장."""
    k = next((i for i, t in enumerate(ts) if t >= x["t"] or secs(x["t"], t) <= 1), None)
    return k + 1 if k is not None else len(ts) or None


def state():
    b, p, M = val("base"), val("plc"), C["memo"].d
    nw = now().strftime("%Y-%m-%d %H:%M:%S")
    if not b or not p:
        return {"ok": False, "now": nw}
    j = running()
    out = {"ok": True, "now": nw, "stale": age("base") > 60 or age("plc") > 60, "job": JOB["cur"], "blank": 0, "ask": None, "run": None,
           "key": [int(j["o"]["id"]), j["box"]] if j else None}      # 누를 때 되돌려 보내는 값: 화면이 아는 '지금 작업'
    out["jobs"] = jobs(j)
    last = p["last"] or {}
    m = out["m"] = {"fresh": p["fresh"], "moving": p["moving"], "len": last.get("len"), "spd": last.get("spd"), "at": last.get("t")}
    cnt = {}
    if j:
        o = j["o"]
        cnt = tally(o, j["box"])
        bs, memo = boxes_of(o, cnt)
        sg = next((s for s in reversed(b["segs"]) if s["coil"] == o["coil"]), None)
        st = M.get("stop") or {}
        ts = cnt.get(j["box"], [])
        out["run"] = dict(info(o), box=j["box"], boxes=bs, memo=memo, insp=bool(sg and not sg["e"] and (not j["box"] or sg["box"] == j["box"])),
                          segAge=secs(nw, b["ing"]["at"]) if b["ing"].get("at") else None,
                          stop=bool(st and st.get("coil") == o["coil"] and st.get("box") == j["box"] and len(ts) - st.get("n", 0) < 1))
        cut10 = (now() - dt.timedelta(minutes=10)).strftime("%Y-%m-%d %H:%M:%S")
        for k in ("flat", "surf"):
            v = val(k)
            v = v["bad"] if v and v["coil"] == o["coil"] else None
            out[k] = None if v is None else [dict(x, k=near_sheet(x, ts)) for x in v if x["t"] >= cut10]
    m["laser"] = "off" if p["moving"] and "err" in ((val("sens") or {}).get("laser"), (val("sens") or {}).get("cam")) else "ok"
    out["ten"] = tension(j, cnt)
    # 코일 번호가 비어 있을 때: 무엇을 물을지
    # 검사 구간이 열려 있어도 장비에서 번호가 빠졌으면(전원을 껐다 켬) 번호 없이 잘림. 막 시작한 20초는 번호가 들어가는 중이라 기다림
    off = p["fresh"] and p["blank"] and (not p["numAt"] or secs(nw, p["numAt"]) > 20)
    lost = not j or not j["box"] or off and not (JOB["cur"] or {}).get("st") == "busy" and (out["run"]["segAge"] or 99) > 20
    stop, L = M.get("stop"), last_job() if lost else None
    if lost:
        if stop:
            o = order(stop["coil"], stop.get("id"))
            if o:
                L = {"o": o, "box": stop["box"], "n": stop.get("n", 0), "seg": {"s": stop["at"]}}
        a, tail = b["segs"][-1]["s"] if b["segs"] else "", 0
        for t, c in reversed(p["cuts"]):
            if ok_coil(c) or t <= a:
                break
            tail += 1
        out["blank"] = tail if p["blank"] and tail and secs(nw, p["cuts"][-1][0]) < 900 else 0
        k = (val("keep") or {}) if age("keep") < 60 else {}
        ks = k.get("state") if k.get("live") else None
        if L:
            q = {**info(L["o"]), "box": L["box"], "n": L["n"], "at": stop["at"] if stop else L["seg"].get("e") or L["seg"]["s"]}
            q["key"] = f"{q['coil']}|{q['box']}|{L['seg']['s']}"
            if ks and ks.get("why") in ("wait", "go") and ks.get("coil") == q["coil"]:
                q["k"] = "lunch"
            elif stop:
                q["k"] = "stopped"
            else:
                q["k"] = "ask"
                if carry_job()[0] and same_setting(L):
                    q["k"] = "auto"          # 라인이 움직이면 저절로 시작함을 알림
            if q["key"] != M.get("seen"):
                out["ask"] = q
                out["run"] = None            # 코일 번호가 빠진 상태: 장비는 지금 이 작업을 모름
        if out["run"] and out["run"]["box"]:
            out["run"]["off"] = off          # 물을 후보가 없어도(다 채운 박스, 이미 답함) 번호가 빠진 것은 알림
    elif not out["run"]["stop"]:
        # 방금 저절로 이어진 작업이면 맞는지 한 번 물음(30분)
        a = M.get("auto")
        if a and a.get("ok") and a["coil"] == j["o"]["coil"] and secs(nw, a["at"]) < 1800 and M.get("seen") != a["at"]:
            out["ask"] = {"k": "cont", "why": "day", "coil": a["coil"], "box": a["box"], "at": a["at"], "key": a["at"]}
        l = (val("keep") or {}).get("last")
        if not out["ask"] and l and l.get("ok") and l.get("coil") == j["o"]["coil"]:
            at = (dt.datetime.fromisoformat(l["created_at"][:19]) + dt.timedelta(hours=9)).strftime("%Y-%m-%d %H:%M:%S")
            if secs(nw, at) < 1800 and M.get("seen") != at:
                out["ask"] = {"k": "cont", "why": "lunch", "coil": l["coil"], "box": l["box"], "at": at, "key": at}
    return out


# ───────── 보내기 ─────────
def send(action, coil, box, oid, frm=None, count=None, plan=None, device="ai-helper-pc"):
    """브리지로 보내고, 한줌에 실제로 반영됐는지 읽어서 확인. 결과는 JOB에 남아 모든 화면이 같은 것을 봄."""
    J = {"id": round(time.time() * 1000), "a": action, "oid": int(oid), "coil": coil, "box": box, "from": frm, "st": "busy", "err": None}
    JOB["cur"] = J
    body = {"action": action, "coil": coil, "id": int(oid), "device": device}
    if action == "switch":
        body.update({"from": frm, "to": box, "count": count, "plc": count, "plan": plan})
    elif action == "complete":
        body.update(box=box, count=count, plc=count, plan=plan)
    else:
        body["box"] = box
    try:
        r = http(PAD, body, timeout=95)
    except Exception as e:  # noqa: BLE001
        r = {"ok": False, "error": str(e)[:120]}
    end, seen = time.time() + (25 if r.get("ok") else 6), False      # 실패로 와도 실제로는 된 경우가 있어 몇 초 더 읽어 봄
    while time.time() < end and not seen:
        try:
            pull_base()
            o, j = order(coil, oid), running()
            if action == "complete":
                seen = bool(o) and box in done_of(o)
            else:
                sg = next((s for s in reversed(val("base")["segs"]) if s["coil"] == coil), None)
                on = bool(j) and int(j["o"]["id"]) == int(oid) and j["box"] == box
                J["part"] = on                                        # 작업은 시작됐는데 검사만 안 켜진 경우를 구분
                seen = on and bool(sg) and not sg["e"] and sg["box"] == box
        except Exception:  # noqa: BLE001
            pass
        if not seen:
            time.sleep(2)
    if seen and action == "start":
        try:
            stitch(coil, box, oid)
        except Exception as e:  # noqa: BLE001
            print("[ai-helper] stitch", str(e)[:120], flush=True)
    J.update(st="ok" if seen else "fail", err=None if seen else str(r.get("error") or "")[:120], at=time.time())
    return seen


def stitch(coil, box, oid):
    """시작하기 바로 전에 번호 없이 잘린 판을 이 코일로 적어 둠(라인 화면도 같이 맞음). 12/29 유창 82장·제일에스티 2,700mm.
    절단 길이가 이 박스와 같은 줄만 거꾸로 이어 붙임. 바로 앞의 다른 코일과 길이까지 같으면 누구 판인지 몰라 그대로 둠."""
    o = order(coil, oid)
    ln = next((x["len"] for x in rule(o["rule"])[0][box - 1:box]), None) if o else None
    if not ln:
        return
    pull_plc()
    day = now().strftime("%Y-%m-%d")
    k = {n: i for i, n in enumerate(LV.KEYS)}
    a = z = None
    rows = [(s19(r[k["ts"]]), r[k["c"]], r[k["cutlen"]] or 0) for r in LV._buf(day)["rows"]]
    while rows and ok_coil(rows[-1][1]):    # 방금 들어간 번호
        if rows[-1][1] != coil:
            return
        rows.pop()
    for t, c, x in reversed(rows):
        if ok_coil(c):
            if c != coil and abs(x - ln) <= 10:
                return
            break
        if x and abs(x - ln) > 10:
            break
        a, z = t, z or t
    if a and any(a <= t <= z and not ok_coil(c) for t, c in val("plc")["cuts"]):
        CF.add(a, z, coil, box)


def keep_tick():
    """중지한 코일 번호를 다음 날 이어 줌. 조건이 하나라도 안 맞으면 아무것도 보내지 않음."""
    memo, s, p, b = C["memo"], C["memo"].d.get("stop"), val("plc"), val("base")
    if not p or not b or age("plc") > 15 or age("base") > 45:
        return "no"
    if not s:
        return carry()
    nw = now().strftime("%Y-%m-%d %H:%M:%S")
    o = order(s["coil"], s.get("id"))
    after = [x for x in b["segs"] if x["s"] > s["at"]]
    here = [x for x in b["segs"] if x["coil"] == s["coil"] and x["box"] == s["box"] and x["e"] and x["e"] > s["at"]]
    # 누가 작업을 새로 시작했거나, 그 박스를 끝냈거나, 너무 오래됐거나, 지시가 없으면 중지 기록을 지움
    if after or not o or secs(nw, s["at"]) > KEEP_DAYS * 86400 or any(re.search("BOX_JOB_END|BOX_SWITCH", x["why"] or "") for x in here):
        memo.set(stop=None)
        return "cleared"
    j = running()
    if j and j["o"]["coil"] != s["coil"]:
        memo.set(stop=None)
        return "cleared"
    if j and j["box"] == s["box"] and len(tally(j["o"], j["box"]).get(j["box"], [])) - s.get("n", 0) >= 2:
        memo.set(stop=None)                 # 중지를 누른 뒤에도 계속 자르고 있음
        return "cleared"
    if not p["fresh"] or not p["blank"] or not p["moving"]:
        return "wait"
    lost = p["numAt"]
    if lost and "11:30:00" <= lost[11:] <= "13:40:00" and nw[11:] <= "15:00:30":
        return "lunch"                      # 점심은 leveler-keep-coil 몫
    if s.get("len") and p["last"]["len"] and abs(p["last"]["len"] - s["len"]) > 10:
        return "length"
    return go_on(s["coil"], s["box"], o["id"], s["at"])


def setting(rows):
    """장비 셋팅 (절단 길이, 라인 속도, 절단 속도). 전원을 켠 첫 줄은 0이라 값이 있는 마지막 줄."""
    a, v, c = (LV.KEYS.index(k) for k in ("cutlen", "spd", "cspd"))
    return next(((r[a], r[v], r[c]) for r in reversed(rows) if r[a] and r[v] and r[c]), None)


def same_setting(L):
    """지금 셋팅이 어제 그 작업을 마칠 때와 같은지. 절단 길이만 봄: 같은 작업에서도 속도와 길이 보정은 바꿈
    (12/30 제일에스티 2,996 → 3,000mm, 속도 15 → 8로 바꿔 이어서 자름)."""
    day = L["seg"]["s"][:10]
    was = C["cached"]("ah:set:" + day, 3600, lambda: setting(LV._buf(day)["rows"]))
    is_ = setting(LV._buf(val("base")["day"])["rows"])
    return bool(was and is_) and abs(was[0] - is_[0]) <= 10


def carry_job():
    """아침에 저절로 이을 작업(last_job) 또는 안 되는 까닭."""
    memo, p, b = C["memo"], val("plc"), val("base")
    if not p["fresh"] or not p["blank"] or p["day"] != b["day"] or memo.d.get("carry") == b["day"]:
        return None, "no"
    if any(x["s"][:10] == b["day"] for x in b["segs"]) or p["numAt"]:
        return None, "started"
    L, j = last_job(), running()
    if not L or L["seg"] is not b["segs"][-1] or j and j["o"]["coil"] != L["o"]["coil"]:      # 어제 끝에 다른 코일을 눌러 두었으면 묻기만 함
        return None, "none"
    if memo.d.get("seen") == f"{L['o']['coil']}|{L['box']}|{L['seg']['s']}":
        return None, "answered"
    return L, ""


def carry():
    """어제 못 끝낸 작업을 아침에 저절로 이음(12/29 사용자: "작업이 다 완료 안될 경우 다음날 아침에 그 작업부터 시작되게").
    셋팅이 어제와 같으면 라인이 움직이자마자(12/30 사용자: "작업 셋팅이 어제와 같다면 그냥 연속해서 자동으로 시작해줘").
    다르면 자르는 길이가 그 박스와 같은지 3장(두께를 못 읽으면 10장)을 보고 이음. 오늘 읽은 두께가 지시와 다르면 묻기만 함."""
    p, day = val("plc"), val("base")["day"]
    if not p["moving"]:
        return "no"
    L, why = carry_job()
    if not L:
        return why
    n, same = len([1 for t, c in p["cuts"] if not ok_coil(c)]), same_setting(L)
    if not same:
        if n < 3:
            return "few"
        if not L["len"] or not p["last"]["len"] or abs(p["last"]["len"] - L["len"]) > 10:
            return "length"
    try:
        pull_tension()
        thk = [x["thk"] / 1000 for x in val("ten")["rows"] if x["thk"] and x["t"][:10] == day][:2]
    except Exception:  # noqa: BLE001
        thk = []
    th, _ = spec(L["o"]["spec"])
    if len(thk) == 2 and th and all(abs(x - th) > .06 for x in thk):
        return "thick"                      # 두께가 다르면 다른 코일 → 화면이 묻기만 함
    if not same and len(thk) < 2 and n < 10:
        return "wait"
    C["memo"].set(carry=day)
    return go_on(L["o"]["coil"], L["box"], L["o"]["id"], max(val("base")["segs"][-1]["s"], day))


def go_on(coil, box, oid, since):
    """같은 코일을 이어서 시작. since 뒤에 누가 시작한 것이 있으면 보내지 않음."""
    memo, nw = C["memo"], now().strftime("%Y-%m-%d %H:%M:%S")
    if not ACT.acquire(blocking=False):
        return "busy"
    try:
        pull_base()                         # 보내기 직전에 다시 읽음: 그 사이 한줌 PAD에서 누가 시작했으면 보내지 않음
        g = val("base")["ing"]
        if any(x["s"] > since for x in val("base")["segs"]) or (g.get("at") or "") > since and ok_coil(g.get("coil")):
            return "changed"
        memo.set(stop=None, auto={"at": nw, "coil": coil, "box": box, "ok": None})   # 보내기 전에 지워 두 번 보내지 않음(껐다 켜도)
        ok = send("start", coil, box, oid, device="ai-helper-pc-auto")
        memo.set(auto={"at": nw, "coil": coil, "box": box, "ok": ok})
        print("[ai-helper] continue", coil, box, ok, flush=True)
        return "sent"
    finally:
        ACT.release()


def plan_send(b):
    """시작·완료 요청을 확인해 보낼 내용(send 인자)을 만듦. 못 보내면 (None, (이유, 코드))."""
    pull_base()                              # 다른 화면·한줌 PAD에서 바뀌었을 수 있으니 보내기 직전에 다시 읽음
    j = running()
    if b.get("run") != ([int(j["o"]["id"]), j["box"]] if j else None):
        return None, ("changed", 409)
    o, box = order(str(b.get("coil") or ""), b.get("id")), int(b.get("box") or 0)
    bs = boxes_of(o)[0] if o else []
    if not o or int(o["id"]) != int(b.get("id") or 0) or not any(x["b"] == box for x in bs):
        return None, ("order", 400)
    cur = j["box"] if j and int(j["o"]["id"]) == int(o["id"]) else None
    cnt = len(tally(o, cur).get(cur, [])) if cur else None
    plan = next((x["plan"] for x in bs if x["b"] == cur and not x["est"]), None)
    if b["a"] == "finish":
        if cur != box:
            return None, ("changed", 409)
        nx = next((x["b"] for x in bs if x["b"] != box and not x["done"]), None)      # 남은 박스가 있으면 한줌 PAD '박스 전환'과 같이 바로 다음 박스로
        return (("switch", o["coil"], nx, o["id"], box, cnt, plan) if nx else ("complete", o["coil"], box, o["id"], None, cnt, plan)), None
    if cur and cur != box:
        return ("switch", o["coil"], box, o["id"], cur, cnt, plan), None
    return ("start", o["coil"], box, o["id"]), None


def run_send(args):
    try:
        send(*args)
    finally:
        ACT.release()


def act(b):
    """누르기 1건. (결과, 상태 코드)"""
    a, memo = b.get("a"), C["memo"]
    if a in ("start", "finish"):
        if not ACT.acquire(blocking=False):  # 한 번에 하나만(두 번 누르기·여러 화면)
            return {"error": "busy"}, 409
        go = False
        try:
            args, err = plan_send(b)
            if err:
                return {"error": err[0]}, err[1]
            memo.set(stop=None, auto=None)
            JOB["cur"] = {"id": 0, "a": args[0], "oid": int(args[3]), "coil": args[1], "box": args[2], "from": args[4] if len(args) > 4 else None, "st": "busy", "err": None}
            threading.Thread(target=run_send, args=(args,), name="ah-send", daemon=True).start()
            go = True
            return {"ok": True}, 200
        finally:
            if not go:
                ACT.release()
    if a == "stop":
        j = running()
        if not j or not j["box"]:
            return {"error": "changed"}, 409
        n = len(tally(j["o"], j["box"]).get(j["box"], []))
        memo.set(auto=None, seen=None, stop={"coil": j["o"]["coil"], "id": int(j["o"]["id"]), "box": j["box"], "n": n,
                                             "len": (val("plc")["last"] or {}).get("len"), "at": now().strftime("%Y-%m-%d %H:%M:%S")})
        return {"ok": True}, 200
    if a == "go":                            # 중지 취소(아직 코일 번호가 살아 있음)
        memo.set(stop=None)
        return {"ok": True}, 200
    if a == "seen":                          # 물음에 답함. '다른 코일'이면 저절로 잇기도 멈춤
        if b.get("other"):
            s = (val("keep") or {}).get("state") or {}
            if b.get("k") == "lunch" and s.get("lost"):
                r = http(KEEP, {"action": "hold", "lost": s["lost"]}, timeout=15)
                if not r.get("ok"):
                    return {"error": "hold"}, 502
            memo.set(stop=None)
        memo.set(seen=str(b.get("key") or "")[:80])
        return {"ok": True}, 200
    return {"error": "unknown"}, 400


# ───────── 돌리기 ─────────
def loop(name, fn, fast, slow):
    """화면을 보고 있으면 fast초, 아무도 안 보면 slow초마다(None = 안 읽음)."""
    err = ""
    while True:
        seen = time.time() - VIEW["at"] < 60
        gap = fast if seen else slow
        if gap is None:
            time.sleep(1)
            continue
        try:
            fn()
            err = ""
        except Exception as e:  # noqa: BLE001
            if str(e)[:60] != err:
                err = str(e)[:60]
                print("[ai-helper]", name, str(e)[:160], flush=True)
        end = time.time() + gap
        while time.time() < end and (time.time() - VIEW["at"] < 60) == seen:
            time.sleep(.5)


LOOPS = (("base", pull_base, 5, 30), ("plc", pull_plc, 2, 5), ("ten", pull_tension, 15, None), ("phone", pull_phone, 30, None), ("kg", pull_weight, 300, None),
         ("flat", pull_flat, 20, None), ("sens", pull_sensors, 10, None), ("surf", pull_surf, 15, None), ("keep", pull_keep, 10, None), ("auto", keep_tick, 3, 3))


def register(app, ctx):
    from fastapi import Request
    from fastapi.concurrency import run_in_threadpool
    from fastapi.responses import FileResponse
    C.update(ctx)
    C["memo"] = Memo(ctx["data"] / "ai_helper.json")

    @app.on_event("startup")
    def ah_start():
        for name, fn, fast, slow in LOOPS:
            threading.Thread(target=loop, args=(name, fn, fast, slow), name="ah-" + name, daemon=True).start()

    @app.get("/ai-helper")
    def page_ai_helper():
        """레벨러 AI 헬퍼 — 작업 목록 → 박스·장수·장비 그림·문제를 한 페이지에서 (2026-12-24)."""
        return FileResponse(str(ctx["static"] / "ai-helper.html"), media_type="text/html", headers={"Cache-Control": "no-store"})

    @app.get("/api/ah/state")
    def ah_state(request: Request):
        VIEW["at"] = time.time()
        try:
            return ctx["send"](request, state())
        except Exception as e:  # noqa: BLE001
            return ctx["json"]({"error": str(e)[:160]}, 503)

    @app.post("/api/ah/act")
    async def ah_act(request: Request):
        if request.headers.get("x-ah") != "1":           # 다른 사이트가 몰래 누르지 못하게(이 머리글은 같은 주소의 화면만 붙일 수 있음)
            return ctx["json"]({"error": "header"}, 403)
        try:
            b = await request.json()
            r, st = await run_in_threadpool(act, b)
        except Exception as e:  # noqa: BLE001
            return ctx["json"]({"error": str(e)[:160]}, 503)
        return ctx["json"](r, st)
