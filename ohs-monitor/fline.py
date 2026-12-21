# -*- coding: utf-8 -*-
"""공장 공정 한눈에 (개발 PC, 2026-12-21)

슬리터 1 · 슬리터 2 · 레벨링 세 라인의 지금 상태, 오늘 끝낸 코일, 기다리는 코일(정체)을 한 화면에.
누르면 각 라인 화면(/slitter1-line, /slitter2-line, /leveling-line)으로 들어간다.
- 슬리터 2: plc_data 마지막 줄(라인 속도·코일 번호)
- 레벨링: LEVELING_DATA 마지막 60줄(약 2분, 이송 위치가 움직였는지·값이 굳었는지)
- 세 라인 작업 지시: erp_data (SLITING=슬리터 1, SLITING2, LEVELLING) 최근 14일 + 그날 끝난 것
화면: /factory-lines   API: /api/fl/now   (읽기만, 10초 캐시 — 화면이 여러 대여도 DB 조회는 10초에 한 번)
"""
import datetime as dt

from fastapi import Request
from fastapi.responses import FileResponse

C = {}


def _iso(v):
    return str(v)[:19].replace(" ", "T") + "Z" if v else v   # 'Z'가 붙어도 실제는 한국 시각(KST 벽시계)


def _f(v):
    try:
        return float(v) if v is not None else None
    except (TypeError, ValueError):
        return None


def register(app, ctx):
    C.update(ctx)
    send, j = ctx["send"], ctx["json"]

    @app.get("/factory-lines")
    def page_factory_lines():
        """공장 공정 한눈에 — 슬리터 1·슬리터 2·레벨링 지금 상태와 대기(정체), 누르면 각 라인 화면."""
        return FileResponse(str(ctx["static"] / "factory-lines.html"), media_type="text/html",
                            headers={"Cache-Control": "no-store"})

    @app.get("/api/fl/now")
    def fl_now(request: Request):
        lit = C["lit"]

        def f():
            day = C["now_kst"]().strftime("%Y-%m-%d")
            frm = (dt.datetime.strptime(day, "%Y-%m-%d") - dt.timedelta(days=14)).strftime("%Y-%m-%d")
            nd = C["next_day"](day)
            out = {"day": day, "now": C["now_kst"]().strftime("%Y-%m-%dT%H:%M:%SZ")}
            try:
                r = C["db"].q("SELECT ID id,TIMESTAMP t,COIL_ID c,LINE_SPEED_VALUE v,LENGTH len FROM plc_data ORDER BY ID DESC LIMIT 1")
                out["s2"] = [{"t": _iso(x.get("t")), "c": x.get("c"), "v": _f(x.get("v")), "len": _f(x.get("len"))} for x in r]
            except Exception as e:  # noqa: BLE001
                out["s2err"] = str(e)[:120]
            try:
                r = C["db"].q("SELECT ID id,TIMESTAMP t,COIL_ID c,BOXIDX b,MOVELENSV mv,SPEEDPPS p FROM LEVELING_DATA ORDER BY ID DESC LIMIT 60")
                out["lv"] = [{"t": _iso(x.get("t")), "c": x.get("c"), "b": _f(x.get("b")), "mv": _f(x.get("mv")), "p": _f(x.get("p"))} for x in r]
            except Exception as e:  # noqa: BLE001
                out["lverr"] = str(e)[:120]
            rows = C["db"].q(
                "SELECT id,work_type wt,product_name p,company_name co,specification s,used_weight w,process_rule r,status st,"
                "LEFT(work_date,10) wd,started_at sa,update_time ut FROM erp_data WHERE work_type IN ('SLITING','SLITING2','LEVELLING') "
                f"AND ((work_date>={lit(frm)} AND work_date<{lit(nd)}) OR (update_time>={lit(day)} AND update_time<{lit(nd)})) "
                "AND product_name NOT LIKE 'TEST%' ORDER BY id")
            out["cols"] = ["id", "wt", "p", "co", "s", "w", "r", "st", "wd", "sa", "ut"]
            out["erp"] = [[x["id"], x.get("wt"), x.get("p"), x.get("co"), x.get("s"), _f(x.get("w")), x.get("r"), x.get("st"),
                           str(x.get("wd") or "")[:10], _iso(x.get("sa")), _iso(x.get("ut"))] for x in rows]
            return out
        try:
            return send(request, C["cached"]("fl:now", 10, f))
        except Exception as e:  # noqa: BLE001
            return j({"error": str(e)[:160]}, 503)
