# -*- coding: utf-8 -*-
"""오성 통합 시스템이 읽는 곳들. 읽기만 한다.

- 그린ERP 거울 표(Supabase greenp_*): 들어온 직원의 로그인으로 읽음 → 새 열쇠를 이 PC에 두지 않고, 직원이 아니면 읽히지 않음.
  받은 것은 메모리에 잠깐 두고 직원끼리 나눠 봄(화면이 여러 대여도 한 번만 읽음). 파일로 남기지 않음.
- 공장 DB(erp_data·plc_data·LEVELING_DATA·recording_segment·detection_alert): 이 PC의 기존 연결(db.q, SELECT만).
- 빔스(세이지 VIMS): 기존 조회 함수 경유. 세이지 장비에는 아무것도 보내지 않음.
"""
import datetime as dt
import hashlib
import json
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

import lvline as LV
import s2line as S2

SB = "https://mnlnbwcbgfgftdgawanh.supabase.co"
C = {}
LINES = [("s1", "SLITING", "슬리터 1"), ("s2", "SLITING2", "슬리터 2"), ("lv", "LEVELLING", "레벨링")]
CAP = 3_000_000            # 한 건이 이보다 크면 금액을 확인해 달라고 알림. 합계에서는 빼지 않음(그린ERP가 기준. 작업현황 대시보드는 100만 원 넘는 건을 빼서 조금 작게 나옴)
FIXED = {"01-01": "새해 첫날", "03-01": "삼일절", "05-05": "어린이날", "06-06": "현충일", "08-15": "광복절", "10-03": "개천절", "10-09": "한글날", "12-25": "성탄절"}      # 날이 안 바뀌는 쉬는 날
F = "'%Y-%m-%d %H:%i:%s'"
_mem, _mlock, _klock = {}, threading.Lock(), {}


class Denied(Exception):
    pass


def now():
    return C["now_kst"]()


def today():
    return now().strftime("%Y-%m-%d")


def add(day, n):
    return (dt.date.fromisoformat(day) + dt.timedelta(days=n)).isoformat()


def gap(a, b):
    return (dt.date.fromisoformat(b[:10]) - dt.date.fromisoformat(a[:10])).days


def num(v):
    try:
        return float(v) if v not in (None, "") else None
    except (TypeError, ValueError):
        return None


def co(s):
    return re.sub(r"\(주\)|㈜|주식회사|\(유\)", "", str(s or "")).strip() or "(이름 없음)"


def norm(t):
    return "LEVELLING" if t == "LEVELING" else t


def ok_coil(c):
    return bool(c) and not re.fullmatch(r"0+|1{12}", str(c))        # 0000000000·111111111111 = 번호 없음


def kg(r):
    """작업 무게: 그린ERP 작업 무게(used)가 기준. 비었거나 코일 전체보다 크면(두 값이 뒤바뀐 옛 줄) 코일 무게."""
    u, o = num(r.get("used_weight")) or 0, num(r.get("original_weight")) or 0
    return u if u > 0 and (o <= 0 or u <= o * 1.05) else o


def keep(key, ttl, fn):
    """같은 자료는 ttl초 동안 한 번만 읽음. 새로 읽다 실패하면 앞서 읽은 것을 주고 늦었다는 표시를 남김. → (값, 읽은 시각, 늦음)"""
    with _mlock:
        lk = _klock.setdefault(key, threading.Lock())
    with lk:
        h = _mem.get(key)
        if h and time.time() - h[1] < ttl:
            return h
        try:
            h = (fn(), time.time(), False)
        except Denied:
            raise
        except Exception as e:  # noqa: BLE001
            if not h:
                raise
            print("[one]", key, str(e)[:120], flush=True)
            return h[0], h[1], True
        _mem[key] = h
        if len(_mem) > 500:
            for k in sorted(_mem, key=lambda k: _mem[k][1])[:200]:
                _mem.pop(k, None)
        return h


# ───────── 그린ERP(직원 로그인) ─────────
def http(path, token=None, timeout=25):
    h = {"apikey": S2.ANON, "Authorization": "Bearer " + (token or S2.ANON), "User-Agent": "ohs-monitor"}
    try:
        with urllib.request.urlopen(urllib.request.Request(SB + path, headers=h), timeout=timeout) as r:
            return json.loads(r.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        if e.code in (401, 403):
            raise Denied("login") from None
        raise


def user(token):
    """토큰 → 직원 {id, name, staff}. 서명·만료는 Supabase가 확인. 직원 표에 없으면(고객사 계정 등) Denied."""
    k = "u:" + hashlib.sha256(token.encode()).hexdigest()

    def f():
        u = http("/auth/v1/user", token, 12)
        r = http("/rest/v1/staff_users?select=name,role,is_active&id=eq." + urllib.parse.quote(u["id"]), token, 12)
        if not r or r[0].get("is_active") is False:
            raise Denied("staff")
        return {"id": u["id"], "name": r[0].get("name") or "직원", "staff": r[0].get("role")}
    v, at, late = keep(k, 120, f)
    if late:                          # 확인이 안 되면 앞서 확인한 것을 믿지 않음
        raise RuntimeError("로그인을 확인하지 못했습니다")
    return v


def rest(token, q):
    out = []
    for o in range(0, 40000, 1000):
        a = http(f"/rest/v1/{q}&limit=1000&offset={o}", token)
        out += a
        if len(a) < 1000:
            return out
    raise RuntimeError("자료가 너무 많습니다: " + q[:40])


def erp(token, name, q, ttl=120):
    return keep("erp:" + name, ttl, lambda: rest(token, q))


def erp_set(token):
    """화면들이 같이 쓰는 그린ERP 묶음."""
    T = today()
    y = add(T, -1)[:8] + "01"
    back = (dt.date.fromisoformat(T[:8] + "01") - dt.timedelta(days=370)).replace(day=1).isoformat()
    Q = {
        "det": (f"greenp_joborder_detail?select=id,joborder_no,joborder_date,work_type,company_name,product_name,spec,used_weight,original_weight,amount,process_rule&joborder_date=gte.{add(T, -45)}&order=id", 120),
        "jo": (f"greenp_joborders?select=id,joborder_no,joborder_date,work_type,company_name,company_code,status,prod_date,prod_slip_no,memo&joborder_date=gte.{add(T, -120)}&order=id", 120),
        "slip": (f"greenp_production?select=id,slip_no,slip_date,company_name,company_code,amount,work_type&slip_date=gte.{back}&order=id", 300),
        "inv": ("greenp_inventory?select=id,customer_name,company_code,product_name,spec,remaining_weight,received_date&order=id", 300),
        "uns": ("greenp_unshipped?select=id,company_name,company_code,production_date,product_name,spec,original_weight&order=id", 300),
        "out": (f"greenp_outbound?select=id,outbound_date,company_name,company_code,product_name,weight&outbound_date=gte.{add(T, -40)}&order=id", 300),
        "inb": (f"greenp_inbound?select=id,inbound_date,company_name,company_code,product_name,weight&inbound_date=gte.{add(T, -40)}&order=id", 300),
        "hol": (f"kr_holidays?select=holiday_date,name&holiday_date=gte.{y}&order=holiday_date", 3600),
        "syn": ("greenp_sync_logs?select=id,synced_at&target_table=eq.greenp_joborders&status=eq." + urllib.parse.quote("성공") + "&order=id.desc", 60),
    }
    out, at, late = {}, [], False
    for k, (q, ttl) in Q.items():
        if k == "syn":
            v = keep("erp:syn", ttl, lambda q=q: http("/rest/v1/" + q + "&limit=1", token))
        else:
            v = erp(token, k, q, ttl)
        out[k] = v[0]
        at.append(v[1])
        late = late or v[2]
    out["at"], out["late"] = min(at), late
    s = out["syn"][0]["synced_at"] if out["syn"] else None
    out["sync"] = (dt.datetime.fromisoformat(s[:19]) + dt.timedelta(hours=9)).strftime("%Y-%m-%d %H:%M") if s else None
    return out


def orders(e, D):
    """그날 새 지시와 넘어온 지시. 그린ERP는 못 끝낸 일을 다음 날 새 번호로 다시 내고 앞 번호를 지운다
    → 회사·코일·규격·무게가 같고 앞 번호가 사라졌으면 넘어온 일(담당자별 화면 calc.js 와 같은 규칙)."""
    key = lambda d, n, w: f"{d}#{n}#{norm(w)}"  # noqa: E731
    wts = {w for _, w, _ in LINES}
    jo = {key(j["joborder_date"], j["joborder_no"], j["work_type"]): j for j in e["jo"]}
    rows, seen = [], set()
    for r in e["det"]:
        if norm(r["work_type"]) in wts:
            k = key(r["joborder_date"], r["joborder_no"], r["work_type"])
            seen.add(k)
            rows.append(dict(r, key=k, j=jo.get(k), line=norm(r["work_type"])))
    lo = min((r["joborder_date"] for r in rows), default=D)
    for k, j in jo.items():                       # 상세가 아직 안 온 지시도 빠뜨리지 않음
        if k not in seen and norm(j["work_type"]) in wts and j["joborder_date"] >= lo:
            rows.append({**j, "key": k, "j": j, "line": norm(j["work_type"]), "bare": True})
    rows.sort(key=lambda r: (r["joborder_date"], int(re.sub(r"\D", "", str(r["joborder_no"])) or 0)))
    g = {}
    for r in rows:
        g.setdefault(r["key"] if r.get("bare") else "|".join(str(x) for x in (r["company_name"], r["product_name"], r.get("spec") or "", num(r.get("used_weight")))), []).append(r)
    for a in g.values():
        for i, r in enumerate(a):
            d = r["joborder_date"]
            r["prev"] = next((p for p in reversed(a[:i]) if not p["j"] and add(d, -14) <= p["joborder_date"] < d), None)
            r["next"] = next((n for n in a[i + 1:] if d < n["joborder_date"] <= add(d, 14)), None)
            r["twin"] = not r["j"] and any(k != i and n["joborder_date"] == d and (n["j"] or k > i) for k, n in enumerate(a))

    def first(r):
        while r["prev"]:
            r = r["prev"]
        return r["joborder_date"]
    mine = [r for r in rows if r["joborder_date"] == D and not r["twin"]]
    new = [r for r in mine if not r["prev"] and (r["j"] or r["next"])]
    opened = [dict(r, since=first(r)) for r in rows if r["j"] and r["joborder_date"] <= D and r["joborder_date"] >= add(D, -10) and not r["twin"]
              and not r["j"].get("prod_date") and "완료" not in (r["j"].get("status") or "")]
    return {"new": new, "open": opened}


# ───────── 공장 DB ─────────
def day_rows(day):
    """작업판(erp_data): 그날 끝난 것 + (오늘이면) 진행 중·기다리는 것."""
    lit, live = C["lit"], day == today()

    def f():
        w = f"(status='완료' AND update_time>={lit(day)} AND update_time<{lit(add(day, 1))})"
        if live:
            w += f" OR status='진행중' OR (status='준비' AND work_date>={lit(day)})"
        rows = C["db"].q("SELECT id,work_type wt,product_name coil,company_name cu,specification spec,original_weight,used_weight,process_rule rule,status st,"
                         f"DATE_FORMAT(started_at,{F}) sa,DATE_FORMAT(update_time,{F}) ut,LEFT(work_date,10) wd FROM erp_data WHERE ({w}) AND product_name NOT LIKE 'TEST%' ORDER BY id")
        for r in rows:
            r["wt"], r["kg"] = norm(r["wt"]), kg(r)
            r.pop("original_weight"), r.pop("used_weight")
        return rows
    return keep("day:" + day, 15 if live else 1800, f)


def done_days():
    """최근 70일 라인별 끝난 코일 수·무게 {날짜: {라인: [건, kg]}}"""
    def f():
        rows = C["db"].q("SELECT LEFT(update_time,10) d,work_type wt,COUNT(*) n,SUM(CASE WHEN used_weight>0 AND used_weight<=original_weight*1.05 THEN used_weight ELSE original_weight END) kg "
                         f"FROM erp_data WHERE status='완료' AND update_time>={C['lit'](add(today(), -70))} AND product_name NOT LIKE 'TEST%' GROUP BY d,wt")
        o = {}
        for r in rows:
            x = o.setdefault(r["d"], {}).setdefault(norm(r["wt"]), [0, 0])
            x[0] += int(r["n"])
            x[1] += num(r["kg"]) or 0
        return o
    return keep("donedays", 300, f)[0]


def base_day(hol=()):
    """화면이 처음 보여 줄 날. 쉬는 날이고 끝난 일이 없으면 마지막으로 일한 날. → (날, 까닭)"""
    T, d = today(), done_days()
    if not hol and "erp:hol" in _mem:                 # 로그인하지 않은 현장 화면은 앞서 받아 둔 쉬는 날을 같이 씀
        hol = _mem["erp:hol"][0]
    name = next((h["name"] for h in hol if h["holiday_date"] == T), None) or FIXED.get(T[5:])
    off = name or dt.date.fromisoformat(T).weekday() >= 5
    if d.get(T) or not off:
        return T, None
    last = max((x for x in d if x < T), default=T)
    return last, f"쉬는 날({name})" if name else "주말"


def vims_coils():
    r = keep("vims", 300, lambda: http("/functions/v1/vims?mode=coils", timeout=30))
    k = lambda t: (dt.datetime(1970, 1, 1) + dt.timedelta(seconds=t / 1000, hours=9)).strftime("%Y-%m-%d %H:%M")  # noqa: E731
    return [{"coil": x["external_key"], "n": x["ng"], "a": k(x["t_start"]), "b": k(x["t_end"]), "left": x["unreviewed"]}
            for x in r[0].get("coils") or [] if x.get("t_start")]


def s2_days():
    """슬리터 2가 실제로 자른 코일 {날짜: [코일]} — 기존 작업 기록(s2line)을 같이 씀. 모자란 날은 뒤에서 채워짐."""
    r = S2._jobs_rows()
    days = dict(S2._jobs["days"] or {})
    days[today()] = S2._jobs_today()
    return {d: [x[0] for x in v if x[4] >= 60 and x[5] >= 300 and ok_coil(x[0])] for d, v in days.items()}, r["miss"]


def lv_days():
    """레벨링: 날마다 작업한 코일과 검사를 켠 코일."""
    def f():
        a = C["lit"](add(today(), -60))
        seg = C["db"].q(f"SELECT LEFT(started_at,10) d,coil_id c,MAX(close_reason LIKE 'WATCHDOG%') w FROM recording_segment WHERE kind='JOB' AND started_at>={a} GROUP BY d,c")
        sur = C["db"].q(f"SELECT LEFT(captured_at,10) d,COUNT(*) n FROM detection_alert WHERE camera_id=1 AND anomaly_class='DEFECT' AND captured_at>={a} GROUP BY d")
        job = C["db"].q(f"SELECT LEFT(update_time,10) d,product_name c FROM erp_data WHERE work_type='LEVELLING' AND status='완료' AND update_time>={a} AND product_name NOT LIKE 'TEST%'")
        o = {}
        for r in job:
            o.setdefault(r["d"], {"job": set(), "chk": set(), "sur": 0, "left": set()})["job"].add(r["c"])
        for r in seg:
            if ok_coil(r["c"]):
                x = o.setdefault(r["d"], {"job": set(), "chk": set(), "sur": 0, "left": set()})
                x["chk"].add(r["c"])
                if int(r["w"] or 0):
                    x["left"].add(r["c"])
        for r in sur:
            if r["d"] in o:
                o[r["d"]]["sur"] = int(r["n"])
        return o
    return keep("lvdays", 300, f)[0]


def lv_cuts(day):
    """레벨링 절단 수 → (모두, 코일 번호 없이 자른 것)"""
    def f():
        c = LV._cut_times(day)
        return sum(len(v) for v in c.values()), sum(len(v) for k, v in c.items() if not ok_coil(k))
    return keep("lvcut:" + day, 60 if day == today() else 86400, f)[0]


def s2_stops(day, mins=10):
    """슬리터 2가 코일을 자르던 중에 mins분 넘게 멈춘 곳(점심 11:50~13:10에 걸친 것은 뺌)."""
    def f():
        rows = C["db"].q("SELECT LEFT(TIMESTAMP,16) m,COIL_ID c,MAX(LINE_SPEED_VALUE) v FROM plc_data "
                         f"WHERE TIMESTAMP>={C['lit'](day)} AND TIMESTAMP<{C['lit'](add(day, 1))} GROUP BY LEFT(TIMESTAMP,16),COIL_ID ORDER BY m")
        g, out = {}, []
        for r in rows:
            if ok_coil(r["c"]) and (num(r["v"]) or 0) > 0:
                g.setdefault(r["c"], []).append(str(r["m"])[:16].replace("T", " "))
        for c, ms in g.items():
            for a, b in zip(ms, ms[1:]):
                n = int((dt.datetime.fromisoformat(b) - dt.datetime.fromisoformat(a)).total_seconds() / 60) - 1
                if n >= mins and not (a[11:] < "13:10" and b[11:] > "11:50"):
                    out.append({"coil": c, "at": a[11:], "min": n})
        return sorted(out, key=lambda x: -x["min"])
    return keep("stops:" + day, 60 if day == today() else 86400, f)[0]


def tension():
    s = keep("ten", 60, lambda: http("/rest/v1/ai_tension_settings?select=enabled,last_seen_at,last_state&limit=1", timeout=12))[0][0]
    t = s.get("last_seen_at")
    return {"state": s.get("last_state"), "on": s.get("enabled") is not False,
            "at": (dt.datetime.fromisoformat(t[:19]) + dt.timedelta(hours=9)).strftime("%Y-%m-%d %H:%M") if t else None}


def pulse():
    """장비 자료가 마지막으로 들어온 시각과 지금 움직이는지."""
    def f():
        a = C["db"].q(f"SELECT DATE_FORMAT(TIMESTAMP,{F}) t,COIL_ID c,LINE_SPEED_VALUE v,LENGTH len FROM plc_data ORDER BY ID DESC LIMIT 1")
        b = C["db"].q(f"SELECT DATE_FORMAT(TIMESTAMP,{F}) t,COIL_ID c,MOVELENSV mv FROM LEVELING_DATA ORDER BY ID DESC LIMIT 30")
        n = now()
        fresh = lambda t: bool(t) and abs((n - dt.datetime.fromisoformat(t)).total_seconds()) < 90  # noqa: E731
        o = {}
        if a:
            o["s2"] = {"at": a[0]["t"], "coil": a[0]["c"] if ok_coil(a[0]["c"]) else None, "on": fresh(a[0]["t"]), "run": fresh(a[0]["t"]) and (num(a[0]["v"]) or 0) > 0, "len": num(a[0]["len"])}
        if b:
            mv = [num(x["mv"]) or 0 for x in b if x["t"][:13] == b[0]["t"][:13]]
            o["lv"] = {"at": b[0]["t"], "coil": b[0]["c"] if ok_coil(b[0]["c"]) else None, "on": fresh(b[0]["t"]), "run": fresh(b[0]["t"]) and max(mv) - min(mv) > 20}
        return o
    return keep("pulse", 10, f)[0]
