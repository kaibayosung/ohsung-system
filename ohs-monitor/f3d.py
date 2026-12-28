# -*- coding: utf-8 -*-
"""3D 공장 현황 (개발 PC, 2026-12-28)

세 라인·사무실·서버를 3D 한 장에. 작업지시·작업 완료·불량 의심이 오가는 모습을 그날 실제 기록의 시각대로 움직인다.
- 작업지시 = erp_data started_at(작업을 시작한 시각), 완료 = 완료 행의 update_time
- 슬리터 2 불량 의심 = 빔스 AI 검출, 레벨링 불량 의심 = 표면 카메라 검출 중 벨트·테이프를 뺀 것(lvline surf_day). 모두 사람 확인 전
- 장비가 도는지 = 슬리터 2 라인 속도, 레벨링 이송 위치가 움직였는지(1분 단위). 슬리터 1은 장비 신호 없음
고객사 이름·코일 번호·금액은 내보내지 않는다.
화면: /factory-3d   API: /api/f3/day   (읽기만, 오늘 10초 캐시)
"""
import datetime as dt
import re
from concurrent.futures import ThreadPoolExecutor

from fastapi import Request
from fastapi.responses import FileResponse

C = {}
WT = {"SLITING": "s1", "SLITING2": "s2", "LEVELLING": "lv"}


def _sec(v, day):
    """한국 벽시계 글자 → 그날 0시부터 초. 그날이 아니면 None."""
    s = str(v or "")[:19].replace("T", " ")
    if s[:10] != day or len(s) < 19:
        return None
    return int(s[11:13]) * 3600 + int(s[14:16]) * 60 + int(s[17:19])


def _num(v):
    try:
        return float(v)
    except (TypeError, ValueError):
        return 0.0


def _what(wt, spec, rule):
    """'0.77mm 5줄' / '0.75mm 판' 처럼 짧은 작업 이름."""
    m = re.match(r"\s*([\d.]+)", str(spec or ""))
    th = (m.group(1) + "mm") if m else ""
    if wt == "LEVELLING":
        return (th + " 판 자르기").strip()
    n = sum(int(x) for x in re.findall(r"\d+(?:\.\d+)?\s*=\s*(\d+)", re.sub(r"(로스|LOSS)\s*=\s*[\d.]+", "", str(rule or ""))) if int(x) < 100)
    return (th + (" %d줄" % n if n else "")).strip()


def register(app, ctx):
    C.update(ctx)
    send, j = ctx["send"], ctx["json"]

    @app.get("/factory-3d")
    def page_factory_3d():
        """3D 공장 현황 — 세 라인·사무실·서버와 오가는 정보. 라인을 누르면 크게, 다시 라인 화면으로."""
        return FileResponse(str(ctx["static"] / "factory-3d.html"), media_type="text/html", headers={"Cache-Control": "no-store"})

    @app.get("/api/f3/day")
    def f3_day(request: Request, date: str = None):
        day = ctx["safe_day"](date)
        today = C["now_kst"]().strftime("%Y-%m-%d")

        def f():
            lit, q, nd = C["lit"], C["db"].q, C["next_day"](day)
            out = {"day": day, "jobs": [], "ng": [], "flow": {"s2": [], "lv": []}, "wait": {"s1": 0, "s2": 0, "lv": 0}, "err": []}
            rows = q("SELECT id,work_type wt,product_name p,specification s,used_weight w,process_rule r,status st,LEFT(work_date,10) wd,"
                     "started_at sa,update_time ut FROM erp_data WHERE work_type IN ('SLITING','SLITING2','LEVELLING') "
                     f"AND ((work_date>={lit(day)} AND work_date<{lit(nd)}) OR (update_time>={lit(day)} AND update_time<{lit(nd)} AND status='완료')) "
                     "AND product_name NOT LIKE 'TEST%' ORDER BY id")
            first = {}      # 시작을 안 눌렀거나 완료와 같이 누른 작업은 장비가 그 코일을 처음 기록한 시각을 씀
            for ln, tb in (("s2", "plc_data"), ("lv", "LEVELING_DATA")):
                try:
                    for r in C["cached"](f"f3:first:{ln}:{day}", 60 if day == today else 3600, lambda tb=tb: q(
                            f"SELECT COIL_ID c,MIN(TIMESTAMP) a FROM {tb} WHERE TIMESTAMP>={lit(day)} AND TIMESTAMP<{lit(nd)} GROUP BY COIL_ID")):
                        first[ln, r.get("c")] = _sec(r.get("a"), day)
                except Exception as e:  # noqa: BLE001
                    out["err"].append(ln + " first " + str(e)[:80])
            for r in rows:
                ln, a, b = WT[r["wt"]], _sec(r.get("sa"), day), _sec(r.get("ut"), day)
                f0 = first.get((ln, r.get("p")))
                if f0 is not None and b is not None and r["st"] == "완료" and f0 < b and (a is None or b - a < 60):
                    a = min(f0, a if a is not None else f0)
                if r["st"] == "준비" or (a is None and r["st"] != "완료"):
                    out["wait"][ln] += 1
                    continue
                # [라인, 시작, 끝(아직이면 None), 작업 이름, 무게 t]
                out["jobs"].append([ln, a if a is not None else b, b if r["st"] == "완료" else None,
                                    _what(r["wt"], r.get("s"), r.get("r")), round(_num(r.get("w")) / 1000, 1)])
            keep = 30 if day == today else 3600
            try:
                for r in C["cached"]("f3:s2:" + day, keep, lambda: q(
                        "SELECT LEFT(TIMESTAMP,16) t,AVG(LINE_SPEED_VALUE) v FROM plc_data "
                        f"WHERE TIMESTAMP>={lit(day)} AND TIMESTAMP<{lit(nd)} GROUP BY LEFT(TIMESTAMP,16) ORDER BY t")):
                    out["flow"]["s2"].append([_sec(str(r["t"]) + ":00", day), round(_num(r["v"]))])
            except Exception as e:  # noqa: BLE001
                out["err"].append("s2 " + str(e)[:80])
            try:
                for r in C["cached"]("f3:lv:" + day, keep, lambda: q(
                        "SELECT LEFT(TIMESTAMP,16) t,MAX(MOVELENSV) a,MIN(MOVELENSV) b FROM LEVELING_DATA "
                        f"WHERE TIMESTAMP>={lit(day)} AND TIMESTAMP<{lit(nd)} GROUP BY LEFT(TIMESTAMP,16) ORDER BY t")):
                    out["flow"]["lv"].append([_sec(str(r["t"]) + ":00", day), int(_num(r["a"]) - _num(r["b"]) > 200)])
            except Exception as e:  # noqa: BLE001
                out["err"].append("lv " + str(e)[:80])
            try:
                import s2line
                cs = [c for c in (s2line._vims("mode=worklist&date=" + day, 30 if day == today else 3600).get("coils") or []) if c.get("ng")]

                def one(c):     # 검출 수가 그대로면 다시 받지 않게(수가 바뀌면 이름이 달라져 새로 받음)
                    key = re.sub(r"[^0-9A-Za-z_\-]", "", str(c["coil"]))
                    return C["cached"](f"f3:ng:{day}:{key}:{c['ng']}", 6 * 3600, lambda: s2line._vims("mode=coil&key=" + key, 5).get("results") or [])
                with ThreadPoolExecutor(4) as ex:
                    got = list(ex.map(one, cs))
                for res in got:
                    for x in res:
                        t = dt.datetime(1970, 1, 1) + dt.timedelta(milliseconds=int(x.get("inspection_time") or 0), hours=9)
                        if x.get("is_ng") and t.strftime("%Y-%m-%d") == day:
                            out["ng"].append(["s2", t.hour * 3600 + t.minute * 60 + t.second, x.get("class_name") or "의심"])
            except Exception as e:  # noqa: BLE001
                out["err"].append("vims " + str(e)[:80])
            try:
                import lvline
                seen = set()
                for o in lvline.C["surf_day"](day)["rows"]:
                    if o.get("chk") and not o.get("np") and o["g"] not in seen:
                        seen.add(o["g"])
                        out["ng"].append(["lv", _sec(o["ts"], day), "표면"])
            except Exception as e:  # noqa: BLE001
                out["err"].append("surf " + str(e)[:80])
            out["ng"] = sorted((x for x in out["ng"] if x[1] is not None), key=lambda x: x[1])
            return out
        try:
            d = dict(C["cached"]("f3:" + day, 10 if day == today else 3600, f))
            n = C["now_kst"]()
            d["now"] = n.hour * 3600 + n.minute * 60 + n.second if day == today else None
            return send(request, d)
        except Exception as e:  # noqa: BLE001
            return j({"error": str(e)[:160]}, 503)
