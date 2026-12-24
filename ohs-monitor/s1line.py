# -*- coding: utf-8 -*-
"""슬리터 1 라인 현황 (개발 PC, 2026-12-21)

슬리터 1은 PLC 기록이 없다. 그린ERP 작업 지시(erp_data, work_type='SLITING')의 상태만 쓴다.
- 작업 시작 = started_at(없으면 그날 바로 앞 코일 끝난 시각으로 화면이 추정), 끝 = 완료 행의 update_time.
- 작업 예정 = 상태 '준비'(최근 14일 지시) + 그날 아직 시작 전인 코일.
- 12/25: 슬리터 2처럼 코일 정보 창·기다리는 코일·난이도·추이. 속도 기록이 없어 '시작~완료 시간'으로 비교(/api/s1/jobs).
화면: /slitter1-line   API: /api/s1/erp, /api/s1/jobs   (읽기만)
"""
import datetime as dt

from fastapi import Request
from fastapi.responses import FileResponse

C = {}


def _iso(v):
    return str(v)[:19].replace(" ", "T") + "Z" if v else v   # 'Z'가 붙어도 실제는 한국 시각(KST 벽시계)


def _num(v):
    try:
        return float(v) if v is not None else None
    except (TypeError, ValueError):
        return None


def register(app, ctx):
    C.update(ctx)
    send, j = ctx["send"], ctx["json"]

    @app.get("/slitter1-line")
    def page_s1line():
        """슬리터 1 라인 현황 — 3D 라인, 작업 예정·완료 코일, 오늘 실적 (작업 지시 상태 기준)."""
        return FileResponse(str(ctx["static"] / "slitter1-line.html"), media_type="text/html",
                            headers={"Cache-Control": "no-store"})

    @app.get("/api/s1/erp")
    def s1_erp(request: Request, date: str = None):
        """슬리터 1 작업 지시: 그날 이전 14일 지시 + 그날 끝난 코일. 오늘 20초, 지난 날 1시간 캐시."""
        day = ctx["safe_day"](date)
        lit = C["lit"]

        def f():
            frm = (dt.datetime.strptime(day, "%Y-%m-%d") - dt.timedelta(days=14)).strftime("%Y-%m-%d")
            nd = C["next_day"](day)
            rows = C["db"].q(
                "SELECT id,product_name p,company_name co,specification s,used_weight w,process_rule r,status st,"
                "LEFT(work_date,10) wd,started_at sa,update_time ut,amount amt FROM erp_data WHERE work_type='SLITING' "
                f"AND ((work_date>={lit(frm)} AND work_date<{lit(nd)}) OR (update_time>={lit(day)} AND update_time<{lit(nd)})) "
                "AND product_name NOT LIKE 'TEST%' ORDER BY id")
            out = [[r["id"], r.get("p"), r.get("co"), r.get("s"), _num(r.get("w")), r.get("r"),
                    r.get("st"), str(r.get("wd") or "")[:10], _iso(r.get("sa")), _iso(r.get("ut")), _num(r.get("amt"))] for r in rows]
            return {"day": day, "cols": ["id", "p", "co", "s", "w", "r", "st", "wd", "sa", "ut", "amt"], "rows": out}
        try:
            return send(request, C["cached"]("s1:erp:" + day, 20 if day == C["now_kst"]().strftime("%Y-%m-%d") else 3600, f))
        except Exception as e:  # noqa: BLE001
            return j({"error": str(e)[:160]}, 503)

    @app.get("/api/s1/jobs")
    def s1_jobs(request: Request):
        """끝난 코일(최근 140일) 시작·완료 시각과 가공 규격 — 화면이 비슷한 작업을 찾아 걸린 시간·난이도·추이를 계산. 10분에 한 번만 조회."""
        def f():
            frm = (C["now_kst"]().date() - dt.timedelta(days=140)).strftime("%Y-%m-%d")
            rows = C["db"].q(
                "SELECT id,product_name p,company_name co,specification s,used_weight w,amount amt,process_rule r,started_at sa,update_time ut "
                f"FROM erp_data WHERE work_type='SLITING' AND status='완료' AND update_time>={C['lit'](frm)} "
                "AND product_name NOT LIKE 'TEST%' ORDER BY id")
            return {"cols": ["id", "p", "co", "s", "w", "amt", "r", "sa", "ut"],
                    "rows": [[r["id"], r.get("p"), r.get("co"), r.get("s"), _num(r.get("w")), _num(r.get("amt")), r.get("r"),
                              _iso(r.get("sa")), _iso(r.get("ut"))] for r in rows]}
        try:
            return send(request, C["cached"]("s1:jobs", 600, f))
        except Exception as e:  # noqa: BLE001
            return j({"error": str(e)[:160]}, 503)
