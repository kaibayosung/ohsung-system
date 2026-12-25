# -*- coding: utf-8 -*-
"""오성 통합 시스템 (개발 PC, 2026-12-26) — 화면 /ohsung, API /api/one/*

생각: 새 ERP를 또 만들거나 화면을 더 늘리지 않는다. 그린ERP·현장 장비·빔스·평탄도는 그대로 두고
  ① 코일 번호 하나로 모든 기록을 이어 보고  ② 여러 시스템의 문제를 '할 일' 한 줄로 모아 맡을 사람에게 보낸다.
- 읽기만: 그린ERP·공장 DB·빔스·라인에는 아무것도 쓰거나 보내지 않음. 쓰는 곳은 이 PC의 data/one.db 뿐(one_store).
- 권한은 서버에서 나눔: 금액은 권한 없는 사람에게 아예 보내지 않음. 로그인 없이 접속 코드만 있으면 '현장'(생산·품질·코일만).
- 없는 자료는 0이나 '정상'으로 보이지 않고 '기록 없음'이라고 보냄.
끄기: 환경변수 OHS_ONE=0
"""
import datetime as dt
import json
import os
import re
import threading
import time
import urllib.parse

import one_src as S
from one_store import Store

C = {}
ROLES = {"ceo": "대표", "manager": "실장", "sales": "영업이사", "office": "사무실", "floor": "현장"}
PAGES = {"ceo": ["today", "coil", "prod", "cust", "quality", "people", "money", "link"],
         "manager": ["today", "coil", "prod", "cust", "quality", "people", "money", "link"],
         "sales": ["today", "coil", "prod", "cust", "quality"],
         "office": ["today", "coil", "prod", "cust", "quality", "people", "link"],
         "floor": ["today", "coil", "prod", "quality"]}
MONEY = {"ceo", "manager"}             # 금액이 기본으로 보이는 역할. 사람마다 켜고 끌 수 있음(role 표 money)
LINE = {w: (k, n) for k, w, n in S.LINES}
OLD, CARRY, STOP_MIN, SILENT = 90, 3, 10, 4      # 못 나간 날 · 넘어온 날 · 멈춘 분 · '검사 안 됨'으로 볼 하루 코일 수
CAN = {"main": "혼자 맡음", "help": "도움"}
LEAVE = {"day": "하루 쉼", "am": "오전 쉼", "pm": "오후 쉼"}


class Bad(Exception):
    def __init__(self, msg, code=400):
        super().__init__(msg)
        self.code = code


# ───────── 누구인지 ─────────
def who(request):
    a = request.headers.get("authorization") or ""
    if not a.startswith("Bearer "):
        return {"id": None, "name": "현장", "role": "floor", "money": False, "admin": False, "token": None}
    u = S.user(a[7:])
    r = C["st"].q("SELECT role,money FROM role WHERE uid=?", u["id"])
    role = r[0]["role"] if r else "manager" if u["staff"] == "admin" else "office"
    money = bool(r[0]["money"]) if r and r[0]["money"] is not None else role in MONEY
    return {"id": u["id"], "name": u["name"], "role": role, "money": money, "admin": u["staff"] == "admin", "token": a[7:]}


def pages(u):
    p = [x for x in PAGES[u["role"]] if x != "money" or u["money"]]
    return p + ["money"] if u["money"] and "money" not in p else p


def need(u, page):
    if page not in pages(u):
        raise Bad("이 화면을 볼 권한이 없습니다", 403)


def erp(u):
    return S.erp_set(u["token"]) if u["token"] else None


# ───────── 계산 ─────────
def ton(kg):
    t = kg / 1000
    return f"{t:.1f}톤" if t < 10 else f"{t:,.0f}톤"


def md(d):
    return f"{int(d[5:7])}/{int(d[8:10])}"


def customers(e):
    """고객 한 곳 = 이름 하나((주)를 뺀 이름). 태경스틸처럼 회사 코드가 둘인 곳도 한 줄로 모임."""
    T, m = S.today(), {}

    def g(n):
        return m.setdefault(S.co(n), {"n": S.co(n), "stock": [], "uns": [], "jo": [], "slip": [], "out": [], "inb": []})
    for x in e["inv"]:
        g(x["customer_name"])["stock"].append(x)
    for k, src in (("uns", "uns"), ("jo", "jo"), ("slip", "slip"), ("out", "out"), ("inb", "inb")):
        for x in e[src]:
            g(x["company_name"])[k].append(x)
    a30, a120 = S.add(T, -30), S.add(T, -120)
    det = {}
    for r in e["det"]:
        if r["joborder_date"] >= a30:
            det.setdefault(S.co(r["company_name"]), set()).add((r["product_name"], S.num(r["used_weight"])))
    for c in m.values():
        c["old"] = [x for x in c["uns"] if S.gap(x["production_date"], T) > OLD]
        c["last"] = max((x["joborder_date"] for x in c["jo"]), default=None)
        # 일의 양 = 끝난 건수(생산일계표). 지시 건수는 못 끝낸 일이 날마다 다시 나와 부풀 수 있어 쓰지 않음
        done = [x for x in c["slip"] if x["slip_date"] >= a120]
        c["d30"] = sum(1 for x in done if x["slip_date"] > a30)
        c["avg"] = sum(1 for x in done if x["slip_date"] <= a30) / 3
        c["kg"] = sum(S.num(x["remaining_weight"]) or 0 for x in c["stock"])
        c["why"] = None
        if c["n"].startswith("오성철강"):      # 우리 회사 이름으로 둔 코일은 여쭐 고객이 없음
            continue
        if c["old"]:
            c["why"] = ("ship", f"석 달 넘게 못 나간 코일 {len(c['old'])}개", "언제 실어 갈지 여쭙기")
        elif c["stock"] and (not c["last"] or c["last"] < S.add(T, -OLD)):
            c["why"] = ("idle", f"맡긴 코일 {ton(c['kg'])}, 석 달 넘게 일 없음", "쓸 계획 여쭙기")
        elif c["avg"] >= 4 and c["d30"] < c["avg"] * .4:
            c["why"] = ("drop", f"한 달 일이 평소 {c['avg']:.0f}건에서 {c['d30']}건으로 줄어듦", "안부 겸 물량 여쭙기")
    return m


def checked_days():
    """슬리터 2 날마다 [자른 코일 수, 빔스 기록이 있는 코일 수, 상태]. 기록 0건은 '깨끗함'이 아니라 '검사 안 됨'."""
    cut, miss = S.s2_days()
    v = {}
    for x in S.vims_coils():
        if S.ok_coil(x["coil"]):
            v[x["coil"]] = x
    lo = min((x["a"][:10] for x in v.values()), default="9")
    out = {}
    for d, cs in cut.items():
        if not cs or d < lo:
            continue
        n = sum(1 for c in cs if c in v)
        out[d] = [len(cs), n, "ok" if n else "off" if len(cs) >= SILENT else "few"]
    return out, miss, v


# ───────── 할 일 찾기 ─────────
def find(e):
    """여러 시스템을 살펴 할 일을 만든다. e(그린ERP 묶음)가 없으면 현장 자료만 본다. → (할 일들, 살핀 규칙 이름, 못 살핀 것)"""
    T, out, did, fail = S.today(), [], set(), []
    hol = e["hol"] if e else ()
    D, off = S.base_day(hol)
    dd = S.done_days()
    days = sorted((d for d in dd if d <= D), reverse=True)[:2]       # 어제 못 본 것이 아침에 사라지지 않게 이틀치

    def t(key, lv, title, why, do, to, **kw):
        out.append({"key": key, "lv": lv, "t": title, "why": why, "do": do, "to": to, **kw})

    def rule(names, label, fn):
        try:
            n = len(out)
            fn()
            did.update(names)
        except S.Denied:
            raise
        except Exception as x:  # noqa: BLE001
            del out[n:]
            fail.append(label)
            print("[one] rule", names, str(x)[:160], flush=True)

    def vims():
        c, miss, _ = checked_days()
        ds = sorted(c, reverse=True)
        bad = []
        for d in ds:                                                 # 최근 일한 날부터 이어진 만큼만
            if c[d][2] == "ok":
                break
            bad.append(d)
        big = [d for d in bad if c[d][2] == "off"]
        if big:
            n = sum(c[d][0] for d in bad)
            t("vims:off", "now", "슬리터 2 AI 검사가 멈춰 있습니다", f"{md(bad[-1])}부터 {n}코일을 잘랐는데 검사 기록이 0건입니다. 깨끗한 것이 아니라 검사를 안 한 것입니다.",
              "세이지에 연락해 빔스가 켜져 있는지 확인", ["manager", "floor"], page="quality", since=bad[-1], sig=str(len(big)))

    def stops():
        for d in days:
            a = S.s2_stops(d, STOP_MIN)
            if a:
                t(f"stop:{d}", "today", f"슬리터 2가 자르다가 {a[0]['min']}분 멈췄습니다" if len(a) == 1 else f"슬리터 2가 자르다가 {len(a)}번 멈췄습니다",
                  f"{md(d)} " + ", ".join(f"{x['at']}부터 {x['min']}분" for x in a[:3]), "왜 멈췄는지 한 줄 적기", ["manager", "floor"], page="coil", arg=a[0]["coil"], since=d, sig=str(len(a)),
                  rows=[[x["coil"], x["at"] + "부터", f"{x['min']}분"] for x in a[:30]])

    def level():
        L, left = S.lv_days(), []
        for d in days:
            x = L.get(d)
            if not x:
                continue
            no = sorted(x["job"] - x["chk"])
            if no:
                t(f"lvchk:{d}", "today", f"레벨링 {len(no)}코일이 검사 없이 끝났습니다", f"{md(d)} 작업 {len(x['job'])}코일 중 {', '.join(no[:3])}", "시작할 때 박스 시작을 눌렀는지 확인",
                  ["manager", "floor"], page="quality", since=d)
            left += [(d, c) for c in sorted(x["left"])]
        if left:
            t("lvcut:all", "week", "레벨링 검사가 두 시간이 지나 저절로 꺼졌습니다", f"{', '.join(f'{md(d)} {c}' for d, c in left[:3])}. 그 뒤에 자른 판은 검사 기록이 없을 수 있습니다.",
              "작업이 끝나면 완료 누르기", ["manager", "floor"], page="quality", since=left[-1][0], sig=str(len(left)) + left[0][0])

    def nonum():
        for d in days:
            if d in S.lv_days():
                n, z = S.lv_cuts(d)
                if z >= 20 and z >= n * .1:
                    t(f"lvnum:{d}", "today", f"코일 번호 없이 자른 판이 {z}장 있습니다", f"{md(d)} 레벨링 {n}장 가운데. 이 판은 어느 고객 것인지 기록으로 이을 수 없습니다.",
                      "코일을 고르고 시작하도록 안내", ["manager", "floor"], page="prod", since=d)

    def ten():
        x = S.tension()
        if x["on"] and x["state"] == "camera_lost":
            t("ten:cam", "today", "텐션 화면을 찍는 휴대폰이 끊겼습니다", f"마지막으로 받은 때 {md(x['at'])} {x['at'][11:]}" if x["at"] else "받은 기록 없음", "휴대폰 충전과 카메라 앱 확인",
              ["manager", "floor"], page="link", since=x["at"][:10] if x["at"] else None)

    rule({"vims"}, "슬리터 2 AI 검사", vims)
    rule({"stop"}, "슬리터 2 멈춤", stops)
    rule({"lvchk", "lvcut"}, "레벨링 검사", level)
    rule({"lvnum"}, "레벨링 코일 번호", nonum)
    rule({"ten"}, "텐션 카메라", ten)

    def crew():
        p = [x for x in C["st"].q("SELECT * FROM person WHERE ended IS NULL")]
        if not p:
            t("crew:list", "week", "사람 명단이 비어 있습니다", "누가 어느 라인을 맡는지 기록이 한 건도 없어 배치와 기술 공백을 볼 수 없습니다.", "이름과 맡을 수 있는 라인 넣기", ["manager", "office"], page="people")
            return
        for k, _, n in S.LINES:
            m = [x["name"] for x in p if json.loads(x["can"] or "{}").get(k) == "main"]
            if len(m) < 2:
                t(f"crew:{k}", "week", f"{n}를 혼자 맡을 수 있는 사람이 {len(m)}명입니다" if n[-1] in "12" else f"{n}을 혼자 맡을 수 있는 사람이 {len(m)}명입니다",
                  (f"{m[0]} 님이 쉬면 라인이 설 수 있습니다." if m else "아직 표시된 사람이 없습니다."), "한 명 더 익히게 하기", ["manager", "ceo"], page="people")
        if not off and "08:30" <= S.now().strftime("%H:%M") and not C["st"].q("SELECT 1 FROM place WHERE day=?", T):
            t(f"crew:place:{T}", "today", "오늘 배치를 아직 안 적었습니다", "라인마다 누가 서는지 적어 두면 나중에 품질과 이어 볼 수 있습니다.", "배치 적기", ["manager", "office"], page="people", since=T)
    rule({"crew"}, "사람", crew)

    if not e:
        return out, did, fail

    def sync():
        hm = S.now().strftime("%H:%M")
        if off or not "09:10" <= hm <= "17:00" or not e["sync"]:
            return
        n = int((S.now() - dt.datetime.fromisoformat(e["sync"])).total_seconds() / 60)
        if n > 40:
            t("sync:erp", "now", f"그린ERP 자료가 {n}분째 안 들어옵니다", f"마지막으로 받은 때 {e['sync'][11:]}. 화면 숫자가 지금과 다를 수 있습니다.", "그린ERP 로그인이 되는지 확인", ["manager", "office"], page="link")

    def order():
        o = S.orders(e, D)
        fin = {(r["wt"], r["coil"], round(r["kg"])) for d in sorted(dd, reverse=True)[:5] for r in S.day_rows(d)[0] if r["st"] == "완료"}
        gap = [r for r in o["open"] if not r.get("bare") and (r["line"], r["product_name"], round(S.kg(r))) in fin]
        if gap:
            t("gap:erp", "today", f"현장은 끝났는데 그린ERP에는 남은 일이 {len(gap)}건입니다", ", ".join(f"{S.co(r['company_name'])} {r['product_name']}" for r in gap[:3]), "그린ERP에 실적 올리기",
              ["manager", "office"], page="prod", sig=str(len(gap)))
        old = sorted((r for r in o["open"] if S.gap(r["since"], D) >= CARRY and r not in gap), key=lambda r: r["since"])
        if old:
            t("carry:old", "today", f"{CARRY}일 넘게 넘어온 일이 {len(old)}건입니다", f"가장 오래된 것은 {md(old[0]['since'])}부터, {S.co(old[0]['company_name'])} {old[0].get('product_name') or ''}",
              "언제 할지 정하거나 고객에게 알리기", ["manager", "sales", "office"], page="prod", since=old[0]["since"], sig=str(len(old)),
              rows=[[S.co(r["company_name"]), r.get("product_name") or "", LINE[r["line"]][1], md(r["since"]) + "부터"] for r in old[:30]])

    def cust():
        cs = customers(e).values()
        for k, lv, title, do in (("ship", "week", "석 달 넘게 못 나간 코일이 {n}개 있습니다", "고객에게 출고 날짜 여쭙기"), ("idle", "week", "코일만 맡기고 일이 없는 고객이 {c}곳입니다", "쓸 계획 여쭙기"),
                                 ("drop", "today", "일이 크게 줄어든 고객이 {c}곳입니다", "안부 겸 물량 여쭙기")):
            a = sorted((c for c in cs if c["why"] and c["why"][0] == k), key=lambda c: -(len(c["old"]) * 1e6 + c["kg"] if k != "drop" else c["avg"]))
            if a:
                n = sum(len(c["old"]) for c in a)
                t("cust:" + k, lv, title.format(n=n, c=len(a)), "고객 " + ", ".join(c["n"] for c in a[:3]) + (f" 등 {len(a)}곳" if len(a) > 3 else ""), do, ["sales", "manager"], page="cust", arg=k,
                  sig=str(n if k == "ship" else len(a)), rows=[[c["n"], c["why"][1]] for c in a[:30]])

    def amount():
        a = [x for x in e["slip"] if x["slip_date"][:7] == D[:7] and (S.num(x["amount"]) or 0) > S.CAP]
        if a:
            t("amt:" + D[:7], "today", f"금액이 300만 원을 넘는 실적이 {len(a)}건입니다", "한 건치고는 아주 큽니다. 합계에는 들어가 있습니다. " + ", ".join(f"{md(x['slip_date'])} {S.co(x['company_name'])}" for x in a[:3]),
              "그린ERP 금액이 맞는지 확인", ["manager", "office"], sig=str(len(a)), rows=[[S.co(x["company_name"]), md(x["slip_date"]), "전표 " + str(x["slip_no"])] for x in a])
    rule({"sync"}, "그린ERP 연결", sync)
    rule({"gap", "carry"}, "작업지시", order)
    rule({"cust"}, "고객", cust)
    rule({"amt"}, "실적 금액", amount)
    return out, did, fail


_scan = {"lock": threading.Lock(), "at": {}, "fail": {}}


def scan(e, force=False):
    k = "all" if e else "floor"
    with _scan["lock"]:
        if force or time.time() - _scan["at"].get(k, 0) > 60:
            f, did, fail = find(e)
            C["st"].see(f, did)
            _scan["at"][k] = time.time()
            if e:
                _scan["at"]["floor"] = time.time()
                _scan["fail"]["floor"] = [x for x in fail if x in ("슬리터 2 AI 검사", "슬리터 2 멈춤", "레벨링 검사", "레벨링 코일 번호", "텐션 카메라", "사람")]
            _scan["fail"][k] = fail
    return _scan["fail"].get(k, [])


_going = {}


def scan_soon(e):
    """화면이 기다리지 않게 뒤에서 살핌(3초 안에 끝나면 새 결과까지 보임). → (못 살핀 것, 아직 한 번도 못 살폈는지)"""
    k = "all" if e else "floor"
    if time.time() - _scan["at"].get(k, 0) > 60:
        t = _going.get(k)
        if not t or not t.is_alive():
            t = _going[k] = threading.Thread(target=scan, args=(e,), daemon=True)
            t.start()
        t.join(3)
    return _scan["fail"].get(k, []), k not in _scan["fail"]


def my_tasks(u):
    rank = {"now": 0, "today": 1, "week": 2}
    a = [x for x in C["st"].tasks() if u["role"] == "manager" or u["role"] in x["to"] or x["who"] == u["role"]]
    for x in a:
        x["days"] = S.gap(x["first"], S.today())
        if x.get("page") not in pages(u):
            x["page"] = None
    return sorted(a, key=lambda x: (rank[x["lv"]], x["first"]))


# ───────── 화면마다 주는 자료 ─────────
def v_today(u):
    e = erp(u)
    fail, first = scan_soon(e)
    D, off = S.base_day(e["hol"] if e else ())
    rows, at, late = S.day_rows(D)
    P = S.pulse()
    lines = []
    for k, w, n in S.LINES:
        r = [x for x in rows if x["wt"] == w]
        done = [x for x in r if x["st"] == "완료"]
        lines.append({"k": k, "n": n, "done": len(done), "kg": sum(x["kg"] for x in done), "run": sum(x["st"] == "진행중" for x in r), "wait": sum(x["st"] == "준비" for x in r), "now": P.get(k)})
    o = {"day": D, "off": off, "today": S.today(), "lines": lines, "tasks": my_tasks(u), "blind": fail, "first": first, "at": time.time() - at, "late": late}
    pl = C["st"].q("SELECT line,people FROM place WHERE day=?", S.today())
    o["place"] = {x["line"]: x["people"] for x in pl}
    if e:
        od = S.orders(e, D)
        w = lambda a, k: [len(a), sum(S.num(x[k]) or 0 for x in a)]  # noqa: E731
        o["flow"] = {"in": w([x for x in e["inb"] if x["inbound_date"] == D], "weight"), "stock": w(e["inv"], "remaining_weight"),
                     "new": [len(od["new"]), sum(S.kg(x) for x in od["new"] if not x.get("bare"))], "uns": w(e["uns"], "original_weight"),
                     "old": sum(S.gap(x["production_date"], S.today()) > OLD for x in e["uns"]), "out": w([x for x in e["out"] if x["outbound_date"] == D], "weight")}
        o["sync"], o["late"] = e["sync"], late or e["late"]
        if u["money"]:
            m = money_month(e["slip"], D[:7], D)
            o["money"] = {"m": D[:7], "sum": m[0], "days": m[1], "prev": money_month(e["slip"], S.add(D[:8] + "01", -1)[:7], None, m[1])[0]}
    return o


def money_month(slip, m, upto=None, first=None):
    """그달 가공비 합계와 일한 날수. upto=그날까지, first=처음 몇 일(일한 날)까지만."""
    a = [x for x in slip if x["slip_date"][:7] == m and (not upto or x["slip_date"] <= upto)]
    ds = sorted({x["slip_date"] for x in a})
    if first:
        ds = ds[:first]
    return sum(S.num(x["amount"]) or 0 for x in a if x["slip_date"] in set(ds)), len(ds)


def v_prod(u, date):
    e = erp(u)
    D, off = (date, None) if date else S.base_day(e["hol"] if e else ())
    rows, at, late = S.day_rows(D)
    since, memo = {}, {}
    if e:
        for r in S.orders(e, D)["open"]:
            if not r.get("bare"):
                since[(r["line"], r["product_name"], round(S.kg(r)))] = r["since"]
        jo = {(j["joborder_date"], str(j["joborder_no"]), S.norm(j["work_type"])): j["memo"] for j in e["jo"] if j.get("memo")}
        for r in e["det"]:
            m = jo.get((r["joborder_date"], str(r["joborder_no"]), S.norm(r["work_type"])))
            if m:
                memo[(S.norm(r["work_type"]), r["product_name"], round(S.kg(r)))] = re.sub(r"\s+", " ", m).strip()
    out = []
    for r in rows:
        if r["wt"] in LINE:
            k = (r["wt"], r["coil"], round(r["kg"]))
            out.append({"line": LINE[r["wt"]][0], "coil": r["coil"], "cu": S.co(r["cu"]), "spec": r["spec"], "kg": r["kg"], "rule": r["rule"], "st": {"완료": "done", "진행중": "run"}.get(r["st"], "wait"),
                        "a": r["sa"], "b": r["ut"] if r["st"] == "완료" else None, "since": since.get(k), "memo": memo.get(k)})
    dd = S.done_days()
    hist = [{"d": d, **{LINE[w][0]: v[0] for w, v in dd[d].items() if w in LINE}} for d in sorted(dd)[-30:]]
    return {"day": D, "off": off, "today": S.today(), "rows": out, "hist": hist, "now": S.pulse(), "erp": bool(e), "late": late}


def v_custs(u):
    e = erp(u)
    T = S.today()
    ms = sorted({x["slip_date"][:7] for x in e["slip"]})[-13:]
    memo = {}
    for x in C["st"].q("SELECT key,body,by,at FROM memo WHERE kind='cust' AND ended IS NULL ORDER BY id"):
        memo[x["key"]] = x
    out = []
    for c in customers(e).values():
        amt = [sum(S.num(x["amount"]) or 0 for x in c["slip"] if x["slip_date"][:7] == m) for m in ms] if u["money"] else None
        r = {"n": c["n"], "stock": len(c["stock"]), "kg": c["kg"], "oldest": min((x["received_date"] for x in c["stock"] if x["received_date"]), default=None), "uns": len(c["uns"]), "old": len(c["old"]),
             "d30": c["d30"], "avg": round(c["avg"], 1), "last": c["last"], "why": c["why"], "memo": memo.get(c["n"])}
        if amt:
            r["amt"] = amt
        if r["stock"] or r["uns"] or r["d30"] or r["avg"]:
            out.append(r)
    out.sort(key=lambda r: (-r["d30"], -r["kg"]))
    return {"rows": out, "months": ms, "today": T, "sync": e["sync"]}


def v_cust(u, n):
    e = erp(u)
    c = customers(e).get(n)
    if not c:
        raise Bad("고객을 찾지 못했습니다", 404)
    T = S.today()
    f = lambda a, d, w: sorted(({"coil": x["product_name"], "spec": x.get("spec"), "d": x[d], "kg": S.num(x[w]) or 0, "days": S.gap(x[d], T) if x[d] else None} for x in a), key=lambda x: x["d"] or "")  # noqa: E731
    wk = {}
    for x in c["slip"]:
        d = dt.date.fromisoformat(x["slip_date"])
        k = (d - dt.timedelta(days=d.weekday())).isoformat()
        wk[k] = wk.get(k, 0) + 1
    w0 = dt.date.fromisoformat(T) - dt.timedelta(days=dt.date.fromisoformat(T).weekday())
    ks = [(w0 - dt.timedelta(weeks=i)).isoformat() for i in range(25, -1, -1)]
    od = [r for r in S.orders(e, S.base_day(e["hol"])[0])["open"] if S.co(r["company_name"]) == n]
    return {"n": n, "why": c["why"], "stock": f(c["stock"], "received_date", "remaining_weight"), "uns": f(c["uns"], "production_date", "original_weight"),
            "out": f(c["out"], "outbound_date", "weight")[::-1][:20], "open": [{"coil": r.get("product_name"), "spec": r.get("spec"), "line": LINE[r["line"]][1], "since": r["since"]} for r in od],
            "weeks": [[k, wk.get(k, 0)] for k in ks], "d30": c["d30"], "avg": round(c["avg"], 1), "last": c["last"],
            "memos": C["st"].q("SELECT id,body,by,at FROM memo WHERE kind='cust' AND key=? AND ended IS NULL ORDER BY id DESC LIMIT 20", n)}


def coil_ok(q):
    q = re.sub(r"[^0-9A-Za-z_\-.]", "", q or "").upper()[:40]
    if len(q) < 3:
        raise Bad("코일 번호를 세 글자 넘게 넣어 주세요")
    return q


def v_find(u, q):
    q, m = coil_ok(q), {}
    like = q.replace("_", "\\_")

    def put(c, cu, spec, d, st):
        x = m.setdefault(c, {"coil": c, "cu": S.co(cu), "spec": spec, "d": d or "", "st": st})
        if (d or "") > x["d"]:
            x.update(cu=S.co(cu), spec=spec or x["spec"], d=d, st=st)
    for r in C["db"].q(f"SELECT product_name c,company_name cu,specification s,LEFT(work_date,10) d,status st FROM erp_data WHERE product_name LIKE '%{like}%' ORDER BY id DESC LIMIT 60"):
        put(r["c"], r["cu"], r["s"], r["d"], {"완료": "작업 끝남", "진행중": "작업 중"}.get(r["st"], "작업 기다림"))
    if u["token"]:
        p = urllib.parse.quote(f"*{q}*")
        for t, c, d, st in (("greenp_inbound", "company_name", "inbound_date", "입고"), ("greenp_inventory", "customer_name", "received_date", "재고"), ("greenp_outbound", "company_name", "outbound_date", "출고")):
            for r in S.http(f"/rest/v1/{t}?select=product_name,{c},spec,{d}&product_name=ilike.{p}&order={d}.desc&limit=40", u["token"]):
                put(r["product_name"], r[c], r["spec"], r[d], st)
    return {"q": q, "rows": sorted(m.values(), key=lambda x: (x["coil"] != q, x["d"] and [-ord(ch) for ch in x["d"]]))[:30]}


def v_coil(u, coil):
    """코일 하나의 처음부터 끝까지. 단계마다 기록이 없으면 '기록 없음'으로 남겨 빈 곳이 보이게 한다."""
    coil = coil_ok(coil)
    lit, ev, miss = C["lit"], [], []

    def add(t, k, title, sub="", src="", **kw):
        ev.append({"t": t, "k": k, "title": title, "sub": sub, "src": src, **kw})
    jobs = C["db"].q(f"SELECT id,work_type wt,company_name cu,specification spec,original_weight,used_weight,process_rule rule,status st,LEFT(work_date,10) wd,DATE_FORMAT(started_at,{S.F}) sa,"
                     f"DATE_FORMAT(update_time,{S.F}) ut FROM erp_data WHERE product_name={lit(coil)} ORDER BY id")
    head = {"coil": coil, "cu": None, "spec": None, "kg": None}
    names, stage = [], {"in": None, "job": None, "check": None, "out": None}
    for j in jobs:
        head["spec"], head["kg"] = j["spec"], S.num(j["original_weight"]) or S.kg(j)
        names.append(S.co(j["cu"]))
        w = LINE.get(S.norm(j["wt"]))
        if not w:
            continue
        if j["st"] == "완료":
            mins = int((dt.datetime.fromisoformat(j["ut"]) - dt.datetime.fromisoformat(j["sa"])).total_seconds() / 60) if j["sa"] and j["ut"] and j["sa"] < j["ut"] else None
            add(j["ut"], "job", f"{w[1]} 작업 끝남", j["rule"] or "", "작업판", line=w[0], a=j["sa"], min=mins if mins and mins < 600 else None, kg=S.kg(j))
            stage["job"] = "ok"
        else:
            add(j["sa"] or j["wd"], "job", f"{w[1]} " + ("작업 중" if j["st"] == "진행중" else "차례를 기다림"), j["rule"] or "", "작업판", line=w[0], kg=S.kg(j))
            stage["job"] = stage["job"] or "wait"
    lines = {LINE[S.norm(j["wt"])][0] for j in jobs if S.norm(j["wt"]) in LINE and j["st"] != "준비"}
    if "s2" in lines or not jobs:
        r = C["db"].q(f"SELECT DATE_FORMAT(MIN(TIMESTAMP),{S.F}) a,DATE_FORMAT(MAX(TIMESTAMP),{S.F}) b,MAX(LENGTH) len,AVG(CASE WHEN LINE_SPEED_VALUE>30 THEN LINE_SPEED_VALUE END) v FROM plc_data WHERE COIL_ID={lit(coil)}")[0]
        if r["a"]:
            add(r["a"], "plc", "슬리터 2 장비 기록", f"{r['a'][11:16]}부터 {r['b'][11:16]}까지, {S.num(r['len']) or 0:,.0f} m" + (f", 평균 1분에 {S.num(r['v']):.0f} m" if r["v"] else ""), "PLC", day=r["a"][:10], line="s2")
            v = next((x for x in S.vims_coils() if x["coil"] == coil), None)
            if v:
                add(v["b"] + ":00", "check", f"AI 의심 {v['n']}곳", "사람 확인 전" if v["left"] else "사람 확인 끝", "빔스", day=v["a"][:10], line="s2", warn=True)
                stage["check"] = "warn"
            else:
                st = checked_days()[0].get(r["a"][:10])
                on = bool(st) and st[2] == "ok"
                add(r["b"], "check", "AI 검사 기록 없음", "이날 다른 코일은 기록이 있어 의심이 없었을 수 있습니다" if on else "이날은 검사가 돌지 않았거나 확인할 수 없습니다. 깨끗하다는 뜻이 아닙니다", "빔스", none=True, line="s2")
                stage["check"] = "ok" if on else "none"
        elif "s2" in lines:
            miss.append("슬리터 2 장비 기록")
    if "lv" in lines:
        sg = C["db"].q(f"SELECT LEFT(started_at,10) d,MIN(DATE_FORMAT(started_at,{S.F})) a,MAX(DATE_FORMAT(ended_at,{S.F})) b,COUNT(DISTINCT box_id) n FROM recording_segment WHERE kind='JOB' AND coil_id={lit(coil)} GROUP BY d")
        df = {r["d"]: int(r["n"]) for r in C["db"].q(f"SELECT LEFT(captured_at,10) d,COUNT(*) n FROM detection_alert WHERE camera_id=1 AND anomaly_class='DEFECT' AND coil_id={lit(coil)} GROUP BY d")}
        for r in sg:
            n = df.get(r["d"], 0)
            add(r["a"], "check", f"레벨링 검사 켜짐, 표면 의심 {n}장면", f"{r['a'][11:16]}부터 {(r['b'] or '')[11:16] or '지금'}까지. 사람 확인 전이라 흠이라는 뜻은 아닙니다", "한줌 검사", day=r["d"], line="lv", warn=n > 0)
            stage["check"] = "warn" if n or stage["check"] == "warn" else "ok"
            try:                          # 판 입체 계산은 개발 PC에만 있음
                rows, _ = C["coil_rows"](coil, r["d"])
            except Exception:  # noqa: BLE001
                rows = None
            if rows:
                ok = [x for x in rows if x[6] == 2 or x[9] >= 10]
                bad = [x for x in ok if x[5] >= 3]
                add(r["b"] or r["a"], "check", f"평탄도: {len(rows)}장 중 {len(ok)}장 측정됨" + (f", 휨 의심 {len(bad)}장" if bad else ""), "측정이 모자라 괜찮은지 알 수 없습니다" if not ok else "나머지는 측정이 모자라 괜찮은지 알 수 없습니다" if len(ok) < len(rows) else "",
                    "레이저", day=r["d"], line="lv", warn=bool(bad), flat=True)
        if not sg:
            add(max((j["ut"] or j["wd"]) for j in jobs), "check", "레벨링 검사 기록 없음", "검사를 켜지 않고 작업한 것으로 보입니다", "한줌 검사", none=True, line="lv")
            stage["check"] = stage["check"] or "none"
    if "s1" in lines:
        miss.append("슬리터 1 속도와 검사(장비 신호가 없음)")
        stage["check"] = stage["check"] or "none"
    if u["token"]:
        p, get = urllib.parse.quote(coil), lambda q: S.http("/rest/v1/" + q, u["token"])
        inb = get(f"greenp_inbound?select=inbound_date,company_name,spec,weight&product_name=eq.{p}&order=inbound_date&limit=50")
        out = get(f"greenp_outbound?select=outbound_date,company_name,spec,weight&product_name=eq.{p}&order=outbound_date&limit=50")
        inv = get(f"greenp_inventory?select=customer_name,spec,remaining_weight,received_date&product_name=eq.{p}&limit=20")
        uns = get(f"greenp_unshipped?select=company_name,production_date,original_weight,description&product_name=eq.{p}&limit=20")
        for x in inb:
            add(x["inbound_date"], "in", "들어옴", f"{S.co(x['company_name'])} 이름으로 {ton(S.num(x['weight']) or 0)}", "그린ERP")
            head["spec"], head["kg"] = head["spec"] or x["spec"], head["kg"] or S.num(x["weight"])
        for x in out:
            add(x["outbound_date"], "out", "나감", f"{S.co(x['company_name'])}, {ton(S.num(x['weight']) or 0)}", "그린ERP")
        for x in inv:
            add(S.today(), "stock", "지금 재고", f"{S.co(x['customer_name'])}, 남은 무게 {ton(S.num(x['remaining_weight']) or 0)}", "그린ERP")
            names.append(S.co(x["customer_name"]))
        for d in sorted({x["production_date"] for x in uns}):          # 같은 날 끝난 묶음은 한 줄로
            n = sum(x["production_date"] == d for x in uns)
            add(S.today(), "stock", "다 됐는데 아직 못 나감", f"{md(d)}에 끝남, {S.gap(d, S.today())}일째" + (f", 나눠 적힌 것 {n}건" if n > 1 else ""), "그린ERP", warn=S.gap(d, S.today()) > OLD)
        if inb:
            stage["in"] = "ok"
        elif jobs or inv:
            stage["in"] = "none"
            miss.append("입고 기록")
        stage["out"] = "ok" if out and not uns and not inv else "wait" if uns or inv else "none" if stage["job"] == "ok" else None
        head["many"] = len({(x["spec"], x["company_name"]) for x in inb}) > 1
        names = names or [S.co(x["company_name"]) for x in inb]
    if not ev:
        raise Bad("이 번호의 기록을 찾지 못했습니다", 404)
    head["cu"] = names[-1] if names else None
    head["many"] = head.get("many") or len(set(names)) > 1
    k = {"in": 0, "plc": 2, "check": 3, "job": 4, "out": 6, "stock": 7}
    ev.sort(key=lambda x: ((x["t"] or "")[:10], k[x["k"]], x["t"] or ""))
    return {**head, "events": ev, "miss": miss, "stage": stage, "erp": bool(u["token"]),
            "memos": C["st"].q("SELECT id,body,by,at FROM memo WHERE kind='coil' AND key=? AND ended IS NULL ORDER BY id DESC LIMIT 20", coil)}


def v_quality(u):
    d, miss, v = checked_days()
    L = S.lv_days()
    T = S.today()
    lo = S.add(T, -84)
    s2 = [[k, *d[k]] for k in sorted(d) if k >= lo]
    lv = [[k, len(L[k]["job"]), len(L[k]["job"] & L[k]["chk"]), L[k]["sur"]] for k in sorted(L) if L[k]["job"]]
    top = sorted((x for x in v.values() if x["a"][:10] >= S.add(T, -14)), key=lambda x: x["b"], reverse=True)[:14]
    info = {}
    if top:
        for r in C["db"].q("SELECT product_name c,company_name cu,specification s FROM erp_data WHERE product_name IN (" + ",".join(C["lit"](x["coil"]) for x in top) + ") ORDER BY id"):
            info[r["c"]] = r
    return {"today": T, "from": lo, "s2": s2, "lv": lv, "miss": miss, "first": min(d, default=None),
            "coils": [{**x, "cu": S.co(info[x["coil"]]["cu"]) if x["coil"] in info else None, "spec": info[x["coil"]]["s"] if x["coil"] in info else None} for x in top]}


def v_people(u, date):
    d = date or S.today()
    st = C["st"]
    p = st.q("SELECT id,name,job,lang,can FROM person WHERE ended IS NULL ORDER BY id")
    for x in p:
        x["can"] = json.loads(x["can"] or "{}")
    return {"day": d, "today": S.today(), "people": p, "place": {x["line"]: json.loads(x["people"]) for x in st.q("SELECT line,people FROM place WHERE day=?", d)},
            "leave": st.q("SELECT id,person,a,b,kind FROM leave WHERE ended IS NULL AND b>=? ORDER BY a", S.today()), "edit": u["role"] in ("manager", "office"),
            "days": st.q("SELECT day,COUNT(*) n FROM place WHERE day>=? GROUP BY day", S.add(S.today(), -30))}


SPEND = (("식당|식대", "식대"), ("상여", "상여금"), ("다이", "소모품(다이)"), ("가공", "외주 가공비"), ("운송", "운송비"), ("경유|휘발유", "기름값"), ("전기|보수", "전기 보수"))


def v_money(u):
    """달마다 매출(가공비·고철) − 매입(외주 가공·자재) − 비용(고정비·그 밖) = 남는 돈.
    적힌 것이 없는 칸은 None(화면에 '자료 없음'). 고정비가 안 적힌 달은 적힌 달 평균을 '어림'으로만 따로 준다(더하지 않음).
    일계표(daily_ledger) 2025년 '지출'은 가공 실적이 잘못 들어간 것이라 쓰지 않음."""
    e, k = erp(u), ":" + u["id"]
    get = lambda n, q: S.erp(u["token"], n + k, q, 600)[0]  # noqa: E731
    fix, its = get("fix", "monthly_fixed_costs?select=year_month,amount&order=year_month"), get("fixi", "monthly_fixed_cost_items?select=id,year_month,category,amount&order=id")
    scrap = get("scrap", "scrap_sales?select=id,sale_date,supply_amount&order=id")
    req = {r["id"]: r for r in get("req", "expense_requests?select=id,request_date,status,is_recurring&order=id")}
    line = get("reqi", "expense_request_items?select=id,request_id,vendor_name,item_name,amount,account_category,note,passbook_memo&order=id")
    ms, cur = sorted({x["slip_date"][:7] for x in e["slip"]})[-13:], S.today()[:7]
    ok_fix = {x["year_month"]: S.num(x["amount"]) for x in fix if any(i["year_month"] == x["year_month"] for i in its)}
    est = sum(ok_fix.values()) / len(ok_fix) if ok_fix else None
    spent, waiting = {}, {}
    pairs = lambda g: sorted(([a, v] for a, v in g.items()), key=lambda x: -x[1]) if g else None  # noqa: E731
    for x in line:
        r = req.get(x["request_id"])
        if not r or r["is_recurring"] or not r["request_date"] or x["account_category"] == "설비 도입":     # 정기 = 고정비와 겹침. 설비는 그달 비용이 아님
            continue
        t = " ".join(str(x[c] or "") for c in ("vendor_name", "item_name", "note", "passbook_memo"))
        k2 = "buy" if re.search("가공|다이|자재", t) and "식당" not in t else "etc"
        d = spent if r["status"] == "결재완료" else waiting if r["status"] == "결재대기" else None
        if d is not None:
            kind = next((n for w, n in SPEND if re.search(w, t)), "그 밖")      # 받는 사람 이름은 내보내지 않고 종류로만 묶는다
            b = d.setdefault(r["request_date"][:7], {"buy": {}, "etc": {}})[k2]
            b[kind] = b.get(kind, 0) + (S.num(x["amount"]) or 0)
    rows = []
    for m in ms:
        a = [x for x in e["slip"] if x["slip_date"][:7] == m]
        sc = [S.num(x["supply_amount"]) or 0 for x in scrap if (x["sale_date"] or "")[:7] == m]
        p = spent.get(m, {})
        rows.append({"m": m, "days": len({x["slip_date"] for x in a}), **{k3: sum(S.num(x["amount"]) or 0 for x in a if S.norm(x["work_type"]) == w) for k3, w, _ in S.LINES},
                     "scrap": sum(sc) if sc else None, "fix": ok_fix.get(m), "buy": pairs(p.get("buy")), "etc": pairs(p.get("etc")), "wait": pairs({k3: v for g in waiting.get(m, {}).values() for k3, v in g.items()}),
                     "items": sorted(([x["category"], S.num(x["amount"])] for x in its if x["year_month"] == m), key=lambda x: -x[1])})
    full = [r["m"] for r in rows if r["m"] != cur]
    cs = {}
    for x in e["slip"]:
        if x["slip_date"][:7] in full:
            cs[S.co(x["company_name"])] = cs.get(S.co(x["company_name"]), 0) + (S.num(x["amount"]) or 0)
    top = sorted(cs.items(), key=lambda x: -x[1])
    return {"months": rows, "cur": cur, "est": est, "estFrom": sorted(ok_fix), "cust": top[:5], "rest": [len(top) - 5, sum(v for _, v in top[5:])], "total": sum(cs.values()), "nmon": len(full)}


def v_link(u):
    """자료가 들어오는 길마다 마지막으로 받은 때. 쉬는 시간에 멈춘 것은 고장이 아니라 '쉼'."""
    T, n, out = S.today(), S.now(), []
    hol = erp(u)["hol"] if u["token"] else ()
    work = not S.base_day(hol)[1] and "08:30" <= n.strftime("%H:%M") <= "17:30"

    def row(k, name, what, at, mins, call, fn=None, note=""):
        age = None if not at else (n - dt.datetime.fromisoformat(at)).total_seconds() / 60
        st = ("bad" if work else "rest") if at is None else "ok" if age <= mins else "bad" if work else "rest"
        if fn:
            st, note = fn(st)
        out.append({"k": k, "n": name, "what": what, "at": at, "st": st, "call": call, "note": note})

    def one(label, f):
        try:
            f()
        except S.Denied:
            raise
        except Exception as x:  # noqa: BLE001
            out.append({"k": label, "n": label, "what": "", "at": None, "st": "bad", "call": "", "note": "읽지 못했습니다: " + str(x)[:60]})
    if u["token"]:
        one("그린ERP", lambda: row("erp", "그린ERP", "지시, 입고, 재고, 출고, 실적", erp(u)["sync"], 25, "그린ERP 로그인 확인"))
    P = {}
    one("장비 신호", lambda: P.update(S.pulse()))
    if P:
        row("s2", "슬리터 2 장비 신호", "속도, 길이, 텐션", (P.get("s2") or {}).get("at"), 5, "한줌")
        row("lv", "레벨링 장비 신호", "이송, 절단 길이, 속도", (P.get("lv") or {}).get("at"), 5, "한줌")

    def vm():
        c = checked_days()[0]
        d = max(c, default=None)
        last = max((x["b"] for x in S.vims_coils()), default=None)
        row("vims", "빔스(세이지 VIMS)", "슬리터 2 표면 AI 검사", last, 60, "세이지", lambda st: ("bad", f"{md(d)} {c[d][0]}코일을 잘랐는데 기록 0건") if d and c[d][2] == "off" else ("ok" if st == "ok" else "rest", ""))
    one("빔스", vm)

    def sg():
        r = C["db"].q(f"SELECT DATE_FORMAT(MAX(started_at),{S.F}) a FROM recording_segment WHERE kind='JOB'")
        row("lvai", "레벨링 AI 검사(한줌)", "표면, 평탄도 녹화", r[0]["a"], 60 * 24 * 4, "한줌")
    one("레벨링 AI 검사", sg)

    def tn():
        x = S.tension()
        row("ten", "텐션 화면 읽기", "언코일러 텐션 숫자", x["at"], 30, "휴대폰 충전, 카메라 앱", lambda st: ("bad", "휴대폰 영상이 끊김") if x["state"] == "camera_lost" else (st, "쉬는 중" if x["state"] == "idle_line" else ""))
    one("텐션", tn)
    try:
        x = C["profile"]()
        row("laser", "평탄도 레이저 단면", "판 높이(이 PC에서 계산)", x, 10, "한줌")
    except Exception:  # noqa: BLE001
        pass
    ps = C["st"].q("SELECT MAX(day) d,COUNT(DISTINCT day) n FROM place")[0]
    gap = [["입금 날짜", "그린ERP에는 고객별 잔액만 있습니다. 그래서 받을 돈 화면을 만들지 않았습니다."], ["코일 자리", "창고 어디에 있는지 적는 곳이 없습니다."],
           ["슬리터 1 장비 값", "장비에 신호가 없어 시작과 끝 시각만 압니다."], ["차량과 배송", "출고 날짜까지만 있습니다."]]
    if not ps["n"]:
        gap.insert(0, ["누가 작업했는지", "아직 한 건도 없습니다. 사람 화면에서 배치를 적으면 쌓입니다."])
    return {"rows": out, "gap": gap, "db": C["db_state"](), "work": work}


# ───────── 누르기 ─────────
def text(v, n, what, must=True):
    v = re.sub(r"[\x00-\x1f]+", " ", str(v or "")).strip()
    if must and not v:
        raise Bad(what + "을(를) 적어 주세요")
    if len(v) > n:
        raise Bad(f"{what}은(는) {n}글자까지 적을 수 있습니다")
    return v


def day_of(v):
    try:
        return dt.date.fromisoformat(str(v)).isoformat()
    except ValueError:
        raise Bad("날짜가 맞지 않습니다") from None


def p_task(u, b):
    st, a, key = C["st"], b.get("a"), str(b.get("key") or "")
    by = u["name"]
    if a == "new":
        to = b.get("to") if b.get("to") in ROLES else "manager"
        lv = b.get("lv") if b.get("lv") in ("now", "today", "week") else "today"
        t = text(b.get("t"), 80, "할 일")
        k = f"man:{int(time.time() * 1000)}"
        st.see([{"key": k, "lv": lv, "t": t, "why": text(b.get("why"), 200, "설명", False), "do": "", "to": sorted({to, u["role"]}), "from": by}], set())
        st.run([], by, "task-new", {"key": k, "t": t})
        return {"key": k}
    x = next((x for x in my_tasks(u) if x["key"] == key), None)
    if not x:
        raise Bad("이미 끝난 일이거나 볼 수 없는 일입니다", 409)
    ts = st.ts()
    if a == "done":
        note = text(b.get("note"), 300, "내용", False)
        st.run([("UPDATE task SET state='done',sig=?,note=COALESCE(NULLIF(?,''),note),by=?,at=? WHERE key=?", (x.get("sig"), note, by, ts, key))], by, "task-done", b)
    elif a == "later":
        st.run([("UPDATE task SET state='later',until=?,by=?,at=? WHERE key=?", (S.add(S.today(), max(1, min(30, int(b.get("n") or 1)))), by, ts, key))], by, "task-later", b)
    elif a == "who":
        if b.get("who") not in ROLES:
            raise Bad("맡길 사람을 골라 주세요")
        st.run([("UPDATE task SET who=? WHERE key=?", (b["who"], key))], by, "task-who", b)
    elif a == "note":
        st.run([("UPDATE task SET note=?,by=?,at=? WHERE key=?", (text(b.get("note"), 300, "내용"), by, ts, key))], by, "task-note", b)
    else:
        raise Bad("알 수 없는 단추입니다")
    return {}


def p_undo(u, b):
    """방금 누른 '확인함'·'나중에'를 되돌림."""
    k = str(b.get("key") or "")
    r = C["st"].q("SELECT body,state,who FROM task WHERE key=? AND state IN ('done','later')", k)
    if not r or not (u["role"] == "manager" or u["role"] in json.loads(r[0]["body"])["to"] or r[0]["who"] == u["role"]):
        raise Bad("되돌릴 것이 없습니다", 409)
    C["st"].run([("UPDATE task SET state='open',until=NULL WHERE key=?", (k,))], u["name"], "task-undo", b)
    return {}


def p_people(u, b):
    if u["role"] not in ("manager", "office"):
        raise Bad("사람 명단은 실장과 사무실만 고칠 수 있습니다", 403)
    st, a, by, ts = C["st"], b.get("a"), u["name"], C["st"].ts()
    ks = [k for k, _, _ in S.LINES]

    def pid(v):
        r = st.q("SELECT id FROM person WHERE id=? AND ended IS NULL", int(v or 0))
        if not r:
            raise Bad("명단에 없는 사람입니다")
        return r[0]["id"]
    if a == "add":
        steps, have = [], {x["name"] for x in st.q("SELECT name FROM person WHERE ended IS NULL")}
        for ln in str(b.get("text") or "").splitlines()[:60]:
            if not ln.strip():
                continue
            f = [x.strip() for x in ln.split(",")]
            n = text(f[0], 20, "이름")
            if n in have:
                raise Bad(f"{n} 님은 이미 명단에 있습니다")
            have.add(n)
            can = {}
            for k, _, nm in S.LINES:
                if any(nm.replace(" ", "") == x.replace(" ", "") for x in f[1:]):
                    can[k] = "main"
            job = next((x for x in f[1:] if x and x.replace(" ", "") not in [nm.replace(" ", "") for _, _, nm in S.LINES]), "")
            steps.append(("INSERT INTO person(name,job,can,at) VALUES(?,?,?,?)", (n, text(job, 30, "맡은 일", False), json.dumps(can), ts)))
        if not steps:
            raise Bad("이름을 적어 주세요")
        st.run(steps, by, "person-add", b)
    elif a == "can":
        p, k, v = pid(b.get("id")), b.get("line"), b.get("v")
        if k not in ks or v not in (None, "", *CAN):
            raise Bad("라인이나 정도가 맞지 않습니다")
        c = json.loads(st.q("SELECT can FROM person WHERE id=?", p)[0]["can"] or "{}")
        c.pop(k, None)
        if v:
            c[k] = v
        st.run([("UPDATE person SET can=? WHERE id=?", (json.dumps(c), p))], by, "person-can", b)
    elif a == "end":
        st.run([("UPDATE person SET ended=? WHERE id=?", (ts, pid(b.get("id"))))], by, "person-end", b)
    elif a == "place":
        d, k = day_of(b.get("day")), b.get("line")
        ps = [pid(x) for x in b.get("people") or []]
        if k not in ks:
            raise Bad("라인이 맞지 않습니다")
        st.run([("INSERT INTO place(day,line,people,by,at) VALUES(?,?,?,?,?) ON CONFLICT(day,line) DO UPDATE SET people=excluded.people,by=excluded.by,at=excluded.at", (d, k, json.dumps(ps), by, ts))] if ps else
               [("DELETE FROM place WHERE day=? AND line=?", (d, k))], by, "place", b)
    elif a == "leave":
        x, y = day_of(b.get("from")), day_of(b.get("to") or b.get("from"))
        if y < x or b.get("kind") not in LEAVE:
            raise Bad("쉬는 날이 맞지 않습니다")
        st.run([("INSERT INTO leave(person,a,b,kind,by,at) VALUES(?,?,?,?,?,?)", (pid(b.get("id")), x, y, b["kind"], by, ts))], by, "leave", b)
    elif a == "unleave":
        st.run([("UPDATE leave SET ended=? WHERE id=?", (ts, int(b.get("id") or 0)))], by, "leave-undo", b)
    else:
        raise Bad("알 수 없는 단추입니다")
    _scan["at"].clear()
    return {}


def p_memo(u, b):
    k = b.get("kind")
    if k not in ("cust", "coil") or k == "cust" and "cust" not in pages(u):
        raise Bad("적을 수 없는 곳입니다", 403)
    st = C["st"]
    if b.get("a") == "end":
        st.run([("UPDATE memo SET ended=? WHERE id=? AND kind=?", (st.ts(), int(b.get("id") or 0), k))], u["name"], "memo-end", b)
    else:
        st.run([("INSERT INTO memo(kind,key,body,by,at) VALUES(?,?,?,?,?)", (k, text(b.get("key"), 60, "대상"), text(b.get("body"), 300, "내용"), u["name"], st.ts()))], u["name"], "memo", b)
    return {}


def v_roles(u):
    if not u["admin"]:
        raise Bad("관리자만 볼 수 있습니다", 403)
    mine = {x["uid"]: x for x in C["st"].q("SELECT * FROM role")}
    a = S.http("/rest/v1/staff_users?select=id,name,role,is_active&order=name", u["token"])
    return {"rows": [{"id": x["id"], "name": x["name"] or "이름 없음", "admin": x["role"] == "admin", "role": mine.get(x["id"], {}).get("role") or ("manager" if x["role"] == "admin" else "office"),
                      "money": mine.get(x["id"], {}).get("money")} for x in a if x["is_active"]], "roles": {k: v for k, v in ROLES.items()}, "moneyRoles": sorted(MONEY),
            "log": C["st"].q("SELECT at,by,act FROM log ORDER BY id DESC LIMIT 30")}


def p_role(u, b):
    ids = {x["id"]: x for x in v_roles(u)["rows"]}
    x = ids.get(b.get("id"))
    if not x or b.get("role") not in ROLES:
        raise Bad("사람이나 역할이 맞지 않습니다")
    m = b.get("money")
    C["st"].run([("INSERT INTO role(uid,name,role,money,by,at) VALUES(?,?,?,?,?,?) ON CONFLICT(uid) DO UPDATE SET role=excluded.role,money=excluded.money,by=excluded.by,at=excluded.at",
                  (x["id"], x["name"], b["role"], None if m is None else int(bool(m)), u["name"], C["st"].ts()))], u["name"], "role", b)
    return {}


def v_names(u):
    """발표 모드에서 가릴 이름들. 고객 화면을 볼 수 있는 사람만 켤 수 있다."""
    e = erp(u)
    a = {r["company_name"] for r in C["db"].q("SELECT DISTINCT company_name FROM erp_data")}
    if e:
        a |= {x.get("company_name") for k in ("inb", "inv", "uns", "out", "slip", "jo") for x in e[k]}
        a |= {x.get("inbound_company") for x in e["inb"]}
    a |= {S.co(x) for x in a if x}
    ps = [x["name"] for x in C["st"].q("SELECT name FROM person ORDER BY id")] if "people" in pages(u) else []
    return {"co": sorted(x for x in a if x and len(x) > 1 and "오성" not in x), "person": ps}


def loop():
    """아무도 안 봐도 10분마다 현장 자료를 살펴 '며칠째'를 셈. 하루 한 번 자체 기록 사본."""
    time.sleep(45)
    while True:
        try:
            C["st"].backup()
            if "07:00" <= S.now().strftime("%H:%M") <= "19:00":
                scan(None)
        except Exception as x:  # noqa: BLE001
            print("[one] loop", str(x)[:160], flush=True)
        time.sleep(600)


def register(app, ctx):
    from fastapi import Request
    from fastapi.concurrency import run_in_threadpool
    from fastapi.responses import FileResponse
    if os.environ.get("OHS_ONE") == "0":
        return
    C.update(ctx)
    S.C.update(ctx)
    C["st"] = Store(ctx["data"], ctx["now_kst"])
    nc = {"Cache-Control": "no-store"}

    @app.on_event("startup")
    def one_start():
        threading.Thread(target=loop, name="one", daemon=True).start()

    for path, f, mt in (("/ohsung", "ohsung.html", "text/html"), ("/ohsung.js", "ohsung.js", "text/javascript"), ("/ohsung.css", "ohsung.css", "text/css")):
        app.add_api_route(path, lambda f=f, mt=mt: FileResponse(str(ctx["static"] / f), media_type=mt, headers=nc), methods=["GET"], name="one-" + f, response_model=None)

    def answer(request, fn):
        try:
            return ctx["send"](request, fn(who(request)))
        except S.Denied as x:
            return ctx["json"]({"error": "직원 계정이 아닙니다" if str(x) == "staff" else "로그인이 끝났습니다", "login": True}, 401)
        except Bad as x:
            return ctx["json"]({"error": str(x)}, x.code)
        except Exception as x:  # noqa: BLE001
            print("[one]", request.url.path, repr(x)[:200], flush=True)
            return ctx["json"]({"error": "자료를 읽지 못했습니다. 잠시 뒤 다시 열어 주세요."}, 503)

    def get(name, page, fn):
        def h(request: Request):
            def f(u):
                if page:
                    need(u, page)
                return fn(u, request.query_params)
            return answer(request, f)
        app.add_api_route("/api/one/" + name, h, methods=["GET"], name="one-" + name, response_model=None)

    day = lambda q: day_of(q["date"]) if q.get("date") else None  # noqa: E731
    get("me", None, lambda u, q: {"name": u["name"], "role": u["role"], "roleName": ROLES[u["role"]], "money": u["money"], "admin": u["admin"], "pages": pages(u), "roles": ROLES, "login": bool(u["token"]), "day": S.today(), "sb": S.SB, "key": S.S2.ANON})
    get("today", "today", lambda u, q: v_today(u))
    get("prod", "prod", lambda u, q: v_prod(u, day(q)))
    get("custs", "cust", lambda u, q: v_custs(u))
    get("cust", "cust", lambda u, q: v_cust(u, q.get("n") or ""))
    get("find", "coil", lambda u, q: v_find(u, q.get("q")))
    get("coil", "coil", lambda u, q: v_coil(u, q.get("c")))
    get("quality", "quality", lambda u, q: v_quality(u))
    get("people", "people", lambda u, q: v_people(u, day(q)))
    get("money", "money", lambda u, q: v_money(u))
    get("link", "link", lambda u, q: v_link(u))
    get("roles", None, lambda u, q: v_roles(u))
    get("names", "cust", lambda u, q: v_names(u))

    def post(name, fn):
        async def h(request: Request):
            if request.headers.get("x-one") != "1":          # 다른 사이트가 몰래 누르지 못하게(같은 주소의 화면만 붙일 수 있음)
                return ctx["json"]({"error": "header"}, 403)
            try:
                b = await request.json()
                assert isinstance(b, dict)
            except Exception:  # noqa: BLE001
                return ctx["json"]({"error": "내용을 읽지 못했습니다"}, 400)
            return await run_in_threadpool(answer, request, lambda u: {"ok": True, **fn(u, b)})
        app.add_api_route("/api/one/" + name, h, methods=["POST"], name="one-p-" + name, response_model=None)
    post("task", p_task)
    post("undo", p_undo)
    post("people", p_people)
    post("memo", p_memo)
    post("role", p_role)
