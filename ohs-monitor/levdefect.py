# -*- coding: utf-8 -*-
"""레벨링 불량 실시간 (현장 태블릿, 새 서비스 2026-12-11)

방금 잘린 판 1장의 평탄도(레이저 실측)를 크게 보여 주고 양호/주의/불량을 판정한다.
계산은 「절단 판 입체」(levcut.py)의 결과를 그대로 읽기만 함 — levcut 쪽은 건드리지 않음.
화면: /flat-defect   API: /api/defect/*   현장 확인 저장: 기존 /api/verify (src='defect')

판정 기준(px, 판에서 가장 높은/깊은 실측 칸):  OHS_DEFECT_PX = "주의,불량"  기본 "1.0,1.5"
"""
import datetime as dt

import levcut as LC

PATCH = {"ver": "v1.1", "at": "2026-12-11 13:40", "note": "태블릿: 판 입체가 화면 대부분 차지, 현장 확인 버튼을 최근 판 줄 옆으로"}
GRADE = ["양호", "주의", "불량"]
C = {}


def cuts():
    try:
        a, b = [float(x) for x in str(C["env"]("OHS_DEFECT_PX", "1.0,1.5")).split(",")[:2]]
        return (a, b) if 0 < a < b else (1.0, 1.5)
    except Exception:  # noqa: BLE001
        return (1.0, 1.5)


def grade(v):
    if v is None:
        return None
    a, (w, b) = abs(v), cuts()
    return 2 if a >= b else 1 if a >= w else 0


def _res(coil, date, live):
    day = C["safe_day"](date) if date else LC._day_of(coil)
    return LC.coil_calc(coil, day, live=live)


def summary(res, live):
    m = LC.meta(res)
    sh = []
    for s in res["sheets"]:
        if s.get("partial"):
            continue
        h = s.get("hmax")
        sh.append({"i": s["i"], "box": s["box"], "top": s["fromTop"], "t": LC._ts(s["t"])[11:16], "h": h, "g": grade(h), "n": s.get("n", len(s.get("prof") or []))})
    cnt = [0, 0, 0]
    for s in sh:
        if s["g"] is not None:
            cnt[s["g"]] += 1
    part = next((s for s in reversed(res["sheets"]) if s.get("partial")), None)
    return {"coil": res["coil"], "day": res["day"], "live": live, "company": m.get("company"), "spec": m.get("spec"),
            "total": m["count"]["n"], "boxes": len(res["boxes"]), "cnt": cnt, "sheets": sh,
            "last": sh[-1]["i"] if sh else None, "partial": {"i": part["i"], "fed": round(part["fed"]), "cut": part["cut"]} if part else None}


def register(app, ctx):
    C.update(ctx)
    from fastapi.responses import FileResponse
    j = ctx["json"]

    @app.get("/flat-defect")
    def page_flat_defect():
        """레벨링 불량 실시간 — 현장 태블릿 (2026-12-11)."""
        return FileResponse(str(ctx["static"] / "flat-defect.html"), media_type="text/html", headers={"Cache-Control": "no-store"})

    @app.get("/flat-yesterday")
    def page_flat_yesterday():
        """레벨링 지난 작업 보기 — 기본 어제(KST), 날짜 → 코일 → 판 (2026-12-16). 기존 /api/cut/coils, /api/defect/* 만 사용."""
        return FileResponse(str(ctx["static"] / "flat-yesterday.html"), media_type="text/html", headers={"Cache-Control": "no-store"})

    @app.get("/api/defect/config")
    def api_defect_config():
        w, b = cuts()
        return j({"warn": w, "bad": b, "grades": GRADE, "patch": PATCH, "unit": "px"})

    @app.get("/api/defect/now")
    def api_defect_now(coil: str | None = None, date: str | None = None):
        """coil 없으면 지금 작업 코일(없으면 최근 36시간 마지막 코일)."""
        try:
            def f():
                c, active = (coil, False) if coil else LC.current_coil()
                out = {"now": C["fmt"](C["now_kst"]()), "line": ctx["line_state"](), "active": bool(active and not coil)}
                if not c:
                    return out
                live = out["active"]
                d = date or (C["now_kst"]().strftime("%Y-%m-%d") if live else None)
                res = _res(c, d, live)
                if res:
                    out.update(summary(res, live))
                else:
                    out["coil"] = c
                    out["error"] = "이 코일의 PLC 기록이 없습니다"
                return out
            return j(ctx["cached"](f"defect:now:{coil}:{date}", 3, f))
        except Exception as e:  # noqa: BLE001
            return j({"error": str(e)[:200]}, 503)

    @app.get("/api/defect/sheet")
    def api_defect_sheet(coil: str, sheet: int, date: str | None = None, live: int = 0):
        try:
            res = _res(coil, date, bool(live))
            if not res:
                return j({"error": "이 코일의 PLC 기록이 없습니다"})
            d = LC.surface(res, int(sheet), smooth=True)
            if not d.get("error"):
                mx = (d.get("max") or {}).get("v")
                d["g"] = grade(mx)
                for r in d.get("regions") or []:
                    r["g"] = grade(r["v"])
                d["cutsPx"] = list(cuts())
            return j(d)
        except Exception as e:  # noqa: BLE001
            return j({"error": str(e)[:200]}, 503)

    @app.get("/api/defect/media")
    def api_defect_media(coil: str, sheet: int, date: str | None = None, live: int = 0):
        try:
            res = _res(coil, date, bool(live))
            if not res:
                return j({"error": "이 코일의 PLC 기록이 없습니다"})
            return j(ctx["cached"](f"defect:media:{coil}:{date}:{sheet}", 30, lambda: LC.media_of(res, int(sheet))))
        except Exception as e:  # noqa: BLE001
            return j({"error": str(e)[:200]}, 503)
