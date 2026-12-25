"""평탄도 알람 기록(소리 없음, 2026-12-25 사용자: "소리 없이 며칠 기록 먼저").

작업 중인 코일의 판이 레이저를 지날 때마다 시험 점수(levcut.trial)를 보고, 알람이 '울렸을 때'를 파일에 적기만 한다.
소리·화면 알람·라인 신호는 없다. levcut 계산을 읽기만 함. /flat-alarm-log, /api/alarm/* 만 추가.
규칙(12/23·12/24 녹화 330장을 실시간처럼 흘려 정함):
  8번째 판부터 · 가운데 솟음/옆 끝 물결 = 점수 난 최근 3장 중 2장 · 솟기 시작 = 최근 5장의 가운데 값 중앙값 > 0.25px
  옆 끝은 다음 판이 나온 뒤 다시 계산한 값으로 봄(벨트 볼록한 곳은 한 바퀴 뒤에야 가려짐)
끄기: 환경변수 OHS_ALARM_LOG=0
"""
import datetime as dt
import json
import os
import threading
import time

import levcut as LC

START_AT, LAST_N, NEED, LOOK_BACK = 8, 3, 2, 8
RISE_N, RISE_PX = 5, 0.25
SETTLE_S = 6            # 자른 뒤 이만큼 지나야 그 판이 레이저를 거의 다 지남(중앙 4초)
KEEP_DAYS = 90
KINDS = {"rise": "가운데가 솟기 시작", "cen": "가운데 솟음", "edge": "옆 끝 물결"}

C = {}
_lock = threading.Lock()
_st = {"key": None, "on": {}, "saved": 0, "err": None, "at": None}


def judge(rows, last):
    """rows = {판 번호: 시험 점수}, last = 다 지나간 마지막 판. 지금 켜져 있어야 할 알람 {종류: 근거 판들}."""
    if last < START_AT:
        return {}
    out = {}
    got = [i for i in sorted(rows) if i <= last and rows[i].get("hit") is not None]
    near = [i for i in got if i > last - LOOK_BACK]
    for kind, upto in (("cen", last), ("edge", last - 1)):
        hit = [i for i in [i for i in near if i <= upto][-LAST_N:] if rows[i]["hit"] == kind]
        if len(hit) >= NEED:
            out[kind] = hit
    five = got[-RISE_N:]
    if len(five) == RISE_N and sorted(abs(rows[i]["cen"]) for i in five)[RISE_N // 2] > RISE_PX:
        out["rise"] = five
    return out


def _file(day):
    return C["dir"] / f"{day}.jsonl"


def _read(day):
    try:
        with open(_file(day), encoding="utf-8") as f:
            lines = f.read().splitlines()
    except FileNotFoundError:
        return []
    out = []
    for ln in lines:
        try:
            out.append(json.loads(ln))
        except ValueError:          # 쓰다가 꺼져 잘린 줄
            continue
    return out


def _resume(day, coil):
    """프로그램이 다시 켜졌을 때 이어 적기: 켜져 있던 알람과 이미 적은 판 번호."""
    on, saved = {}, 0
    for r in _read(day):
        if r.get("coil") != coil:
            continue
        if r["k"] == "plate":
            saved = max(saved, r["i"])
        elif r["k"] == "on":
            on[r["kind"]] = True
        elif r["k"] == "off":
            on.pop(r["kind"], None)
    return on, saved


def step(res, coil, day, now):
    """계산 결과 하나를 보고 새로 켜진/꺼진 알람과 다 지나간 판을 적는다. 적은 줄을 돌려줌."""
    if _st["key"] != (day, coil):
        _st["on"], _st["saved"] = _resume(day, coil)
        _st["key"] = (day, coil)
    done = [s for s in res["sheets"] if not s.get("partial") and s.get("t") and s["t"] + SETTLE_S <= now]
    if not done:
        return []
    last, cut = done[-1]["i"], {s["i"]: s["t"] for s in done}
    first = min(_st["saved"] + 1, last - 2 * LOOK_BACK)
    rows = {s["i"]: LC.trial(s) for s in done if s["i"] >= first}
    base = {"coil": coil, "at": _hms(now)}
    out = []
    for i in sorted(rows):
        if i > _st["saved"] and (i < last or now - cut[i] > 60):   # 다음 판이 나온 뒤(마지막 판은 1분 뒤)의 값을 적음
            r = rows[i]
            out.append({"k": "plate", **base, "i": i, "t": _hms(cut[i]), "n": r["n"], "edge": r["edge"], "side": r["side"], "cen": r["cen"], "hit": r["hit"]})
    want = judge(rows, last)
    for kind, hit in want.items():
        if kind not in _st["on"]:
            e = {"k": "on", **base, "kind": kind, "i": last, "hit": hit, "t": _hms(cut[last]), "wait": round(now - cut[hit[0]], 1)}
            if kind == "edge":
                e["side"] = rows[hit[-1]]["side"]
            out.append(e)
    for kind in _st["on"]:
        if kind not in want:
            out.append({"k": "off", **base, "kind": kind, "i": last})
    if out:
        with _lock:
            C["dir"].mkdir(parents=True, exist_ok=True)
            with open(_file(day), "a", encoding="utf-8") as f:
                f.write("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in out))
        _st["saved"] = max([_st["saved"]] + [r["i"] for r in out if r["k"] == "plate"])
    _st["on"] = {k: True for k in want}
    return out


def _hms(sec):
    return (dt.datetime(1970, 1, 1) + dt.timedelta(seconds=sec)).strftime("%H:%M:%S")


def _prune():
    old = (C["now_kst"]() - dt.timedelta(days=KEEP_DAYS)).strftime("%Y-%m-%d")
    for p in C["dir"].glob("????-??-??.jsonl"):
        if p.stem < old:
            p.unlink()


def _loop():
    pruned, moved = None, 0
    while True:
        wait = 15
        try:
            day = C["now_kst"]().strftime("%Y-%m-%d")
            if pruned != day:
                _prune()
                pruned = day
            line = C["line_state"]()
            if line.get("moving"):
                moved = time.time()
            if time.time() - moved < 90:        # 멈춘 뒤에도 마지막 판이 레이저를 지나고 적힐 때까지
                coil, active = C["cached"]("alarm:coil", 5, LC.current_coil)
                if coil and active:
                    LC.coil_calc(coil, day, live=True)              # 오래된 결과를 주고 뒤에서 새로 계산
                    took = LC._took.get((coil, day), 0)
                    time.sleep(min(6, took + 0.5))
                    res = LC.coil_calc(coil, day, live=True)
                    if res:
                        step(res, coil, day, res["at"] + 9 * 3600)  # 결과를 만든 때(한국 시각 초)
                        _st["at"] = C["now_kst"]().strftime("%H:%M:%S")
                    wait = max(4, 3 * took)
            _st["err"] = None
        except Exception as e:  # noqa: BLE001  (기록만 하는 일이라 다음 차례에 다시)
            _st["err"] = f"{type(e).__name__}: {e}"[:160]
        time.sleep(wait)


def summary(day):
    """그날 기록: 알람마다 사람 확인 결과, 솟기 시작은 뒤에 빨간 알람이 이어졌는지."""
    rows, coils = _read(day), {}
    ev = [dict(r) for r in rows if r["k"] == "on"]
    for r in rows:
        if r["k"] == "plate":
            c = coils.setdefault(r["coil"], {"coil": r["coil"], "plates": 0, "scored": 0})
            c["plates"] += 1
            c["scored"] += r["hit"] is not None
    seen = {c: C["verified"](c) for c in {e["coil"] for e in ev}}
    for e in ev:
        e["name"] = KINDS[e["kind"]] if e["kind"] != "edge" else ["작업자 쪽", "카메라 쪽"][e.get("side") or 0] + " " + KINDS["edge"]
        if e["kind"] == "rise":
            e["next"] = next((x["i"] for x in ev if x["coil"] == e["coil"] and x["kind"] == "cen" and x["i"] >= e["i"]), None)
        else:
            v = [seen[e["coil"]].get(i, {}).get("v") for i in e["hit"]]
            e["verdict"] = "ng" if "ng" in v else "ok" if "ok" in v else None
    for c in coils.values():
        i = LC.erp_info(c["coil"]) or {}
        c["spec"] = i.get("spec")
    return {"day": day, "events": ev, "coils": list(coils.values()), "startAt": START_AT}


def register(app, ctx):
    C.update(ctx)
    C["dir"] = ctx["data"] / "flat_alarm"
    from fastapi.responses import FileResponse
    j = ctx["json"]

    @app.get("/flat-alarm-log")
    def page_flat_alarm_log():
        """평탄도 알람 기록 — 소리 없이 적어 둔 알람을 날짜별로 보고 맞았는지 누름 (2026-12-25)."""
        return FileResponse(str(ctx["static"] / "flat-alarm-log.html"), media_type="text/html", headers={"Cache-Control": "no-store"})

    @app.get("/api/alarm/log")
    def api_alarm_log(date: str | None = None):
        day = ctx["safe_day"](date)
        try:
            o = summary(day)
        except Exception as e:  # noqa: BLE001
            return j({"error": str(e)[:160]}, 503)
        o["today"] = C["now_kst"]().strftime("%Y-%m-%d")
        o["run"] = {"on": C["on"], "at": _st["at"], "err": _st["err"]}
        return j(o)

    C["on"] = os.environ.get("OHS_ALARM_LOG", "1") != "0"
    if C["on"]:
        threading.Thread(target=_loop, name="flat-alarm", daemon=True).start()
