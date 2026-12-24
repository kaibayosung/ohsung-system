# -*- coding: utf-8 -*-
"""슬리터 2 라인 현황 (개발 PC, 새 서비스 2026-12-21)

왜 개발 PC인가
- 같은 화면(연구실 /slitter2-line.html)은 화면마다 3초에 한 번 Supabase 조회 함수를 불러 화면 1개 = 시간당 약 1,300번.
- 여기서는 개발 PC가 공장 DB(plc_data)를 2초에 한 번만 읽어 메모리에 쌓아 두고, 모든 화면에 나눠 준다
  → 화면 수와 무관하게 DB 조회 고정, Supabase 조회 함수는 쓰지 않음.
- 세이지 빔스 AI 검출(vims)은 Supabase에만 있어서 그것만 개발 PC가 대신 받아 캐시(목록 30초, 사진은 한 번 받으면 보관).

화면: /slitter2-line   API: /api/s2/*   (읽기만 — 기존 화면·API 변경 없음)
"""
import datetime as dt
import json
import re
import threading
import time
import urllib.parse
import urllib.request

PATCH = {"ver": "v1.2", "at": "2026-12-24", "note": "코일 정보 창·기다리는 코일 줄, 두께·줄 수·감는 횟수로 난이도와 빠르기 비교"}
C = {}

COLS = [("ID", "id"), ("TIMESTAMP", "ts"), ("COIL_ID", "c"), ("UNCOILER_SPEED", "us"), ("UNCOILER_CURRENT", "uc"),
        ("UNCOILER_TENSION", "ut"), ("UNCOILER_WIDTH", "w"), ("`3ROLL_SPEED`", "r3"), ("NO1_LOOP_VALUE", "l1"),
        ("SLITTER_SPEED", "ss"), ("SLITTER_KNIFE_DRAW", "kd"), ("NO2_LOOP_VALUE", "l2"), ("RECOILER_SPEED", "rs"),
        ("LINE_SPEED_SET_VALUE", "lss"), ("LINE_SPEED_VALUE", "lsv"), ("UNCOILER_ACTUAL_DIA", "uad"),
        ("RECOILER_ACTUAL_DIA", "rad"), ("LENGTH", "len"), ("TENSION1", "t1"), ("TENSION2", "t2"), ("TENSION3", "t3"),
        ("TENSION4", "t4")]
SEL = ",".join(f"{a} {b}" for a, b in COLS)
KEYS = [b for _, b in COLS]
VIMS = "https://mnlnbwcbgfgftdgawanh.supabase.co/functions/v1/vims"
ANON = ("eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im1ubG5id2NiZ2ZnZnRkZ2F3YW5oIiwicm9sZSI6"
        "ImFub24iLCJpYXQiOjE3Njk0NTYxMDQsImV4cCI6MjA4NTAzMjEwNH0.-tS-m6hezjEclG0er5yUXERisE0uE3BYVJlviJKkQAo")

_bufs, _block = {}, threading.Lock()   # 날짜 → {"rows":[[...]], "last":ID, "at":읽은 시각, "lock":Lock}
_imgs, _ilock = {}, threading.Lock()   # 검출 사진 캐시(바뀌지 않는 파일)


def _today():
    return C["now_kst"]().strftime("%Y-%m-%d")


def _row(r):
    out = []
    for k in KEYS:
        v = r.get(k)
        if k == "ts" and v is not None:
            v = str(v)[:19].replace(" ", "T") + "Z"   # 화면 규칙: 'Z'가 붙어도 실제는 한국 시각(KST 벽시계)
        elif k != "c" and isinstance(v, str):
            try:
                v = float(v)
            except ValueError:
                v = None
        out.append(v)
    return out


def _buf(day):
    """그날 PLC 원자료. 지난 날은 한 번 읽고 보관(최근 4일), 오늘은 2초에 한 번만 새 줄(ID>마지막)을 더 읽음."""
    with _block:
        b = _bufs.get(day)
        if b is None:
            b = _bufs[day] = {"rows": None, "last": 0, "at": 0.0, "lock": threading.Lock()}
            for k in sorted(_bufs, key=lambda k: _bufs[k]["at"])[:-4]:
                if k != day:
                    _bufs.pop(k, None)
    with b["lock"]:
        nx = C["next_day"](day)
        if b["rows"] is None:
            rows = C["db"].q(f"SELECT {SEL} FROM plc_data WHERE TIMESTAMP>={C['lit'](day)} AND TIMESTAMP<{C['lit'](nx)} ORDER BY ID")
            b["rows"] = [_row(r) for r in rows]
            b["last"] = int(b["rows"][-1][0]) if b["rows"] else b["last"]
            b["at"] = time.time()
        elif day == _today() and time.time() - b["at"] >= 2:
            b["at"] = time.time()
            try:
                if not b["last"]:
                    m = C["db"].q(f"SELECT MAX(ID) m FROM plc_data WHERE TIMESTAMP<{C['lit'](day)}")
                    b["last"] = int((m[0] or {}).get("m") or 0) if m else 0
                rows = C["db"].q(f"SELECT {SEL} FROM plc_data WHERE ID>{int(b['last'])} AND TIMESTAMP<{C['lit'](nx)} "
                                 f"ORDER BY ID LIMIT 3000")
                add = [_row(r) for r in rows if str(r.get("ts") or "")[:10] == day]
                if rows:
                    b["last"] = max(b["last"], int(rows[-1]["id"]))
                b["rows"].extend(add)
            except Exception:  # noqa: BLE001  (다음 조회 때 다시)
                pass
        return b


def _vims(qs, ttl):
    def f():
        req = urllib.request.Request(VIMS + "?" + qs, headers={"apikey": ANON, "Authorization": "Bearer " + ANON,
                                                               "User-Agent": "ohs-monitor"})
        with urllib.request.urlopen(req, timeout=25) as r:
            return json.loads(r.read().decode("utf-8"))
    return C["cached"]("s2v:" + qs, ttl, f)


# ───── 지난 작업 기록(작업 난이도 비교용, 12/24) ─────
# 코일별 속도·길이를 하루치씩만 읽어 파일에 남김 → 지난 날은 한 번 읽으면 다시 읽지 않음(공장 DB 부담 줄이기).
# 오늘 것은 이미 받아 둔 메모리(_bufs)로 계산해서 DB를 더 읽지 않음.
JOB_DAYS = 140
_jobs, _jlock = {"days": None, "run": False}, threading.Lock()   # days: 날짜 → [[코일, 시작, 끝, 속도합, 개수, 길이], ...]


def _jobs_file():
    return C["static"].parent / "data" / "s2_jobs.json"


def _jobs_need():
    d = C["now_kst"]().date()
    return [(d - dt.timedelta(days=i)).strftime("%Y-%m-%d") for i in range(1, JOB_DAYS + 1)]


def _jobs_missing():
    need = _jobs_need()
    # 최근 3일이 비어 있으면(기록이 늦게 올라온 날) 6시간 뒤 다시 확인
    return [d for i, d in enumerate(need) if d not in _jobs["days"]
            or (i < 3 and not _jobs["days"][d] and time.time() - _jobs.get("chk:" + d, 0) > 6 * 3600)]


def _jobs_fill():
    try:
        fail = 0
        for i, day in enumerate(_jobs_missing()):
            try:
                rows = C["db"].q(
                    "SELECT COIL_ID c, MIN(TIMESTAMP) a, MAX(TIMESTAMP) b, "
                    "SUM(CASE WHEN LINE_SPEED_VALUE>30 THEN LINE_SPEED_VALUE ELSE 0 END) s, "
                    "SUM(CASE WHEN LINE_SPEED_VALUE>30 THEN 1 ELSE 0 END) n, MAX(LENGTH) len FROM plc_data "
                    f"WHERE TIMESTAMP>={C['lit'](day)} AND TIMESTAMP<{C['lit'](C['next_day'](day))} GROUP BY COIL_ID")
            except Exception:  # noqa: BLE001  (다음 요청 때 다시)
                fail += 1
                if fail >= 3:
                    break
                time.sleep(5)
                continue
            _jobs["days"][day] = [[r["c"], str(r["a"])[:19].replace(" ", "T"), str(r["b"])[:19].replace(" ", "T"),
                                   float(r["s"] or 0), int(r["n"] or 0), float(r["len"] or 0)]
                                  for r in rows if r.get("c") and r["c"] != "0000000000" and int(r["n"] or 0) > 0]
            _jobs["chk:" + day] = time.time()
            if i % 20 == 19:
                _jobs_save()
            time.sleep(0.25)   # 다른 화면의 조회가 사이에 끼어들 수 있게
        _jobs_save()
    finally:
        _jobs["run"] = False


def _jobs_save():
    try:
        keep = set(_jobs_need())
        f = _jobs_file()
        f.parent.mkdir(exist_ok=True)
        tmp = f.with_suffix(".tmp")
        tmp.write_text(json.dumps({k: v for k, v in _jobs["days"].items() if k in keep}, ensure_ascii=False), encoding="utf-8")
        tmp.replace(f)
    except OSError:
        pass


def _jobs_today():
    b = _bufs.get(_today())
    g = {}
    ci, ti, si, li = (KEYS.index(k) for k in ("c", "ts", "lsv", "len"))
    for r in list((b or {}).get("rows") or []):
        c = r[ci]
        if not c or c == "0000000000":
            continue
        x = g.setdefault(c, [c, r[ti][:19], r[ti][:19], 0.0, 0, 0.0])
        x[2] = r[ti][:19]
        if (r[si] or 0) > 30:
            x[3] += r[si]
            x[4] += 1
        x[5] = max(x[5], r[li] or 0)
    return [x for x in g.values() if x[4] > 0]


def _jobs_rows():
    """코일 1개 = 1줄: 코일, 시작, 평균 속도, 걸린 분(날마다 처음~끝, 멈춤 포함), 길이, 규격, 가공 규격, 회사."""
    with _jlock:
        if _jobs["days"] is None:
            try:
                _jobs["days"] = json.loads(_jobs_file().read_text(encoding="utf-8"))
            except (OSError, ValueError):
                _jobs["days"] = {}
        miss = len(_jobs_missing())
        if miss and not _jobs["run"]:
            _jobs["run"] = True
            threading.Thread(target=_jobs_fill, daemon=True).start()
    d0 = (C["now_kst"]().date() - dt.timedelta(days=JOB_DAYS + 20)).strftime("%Y-%m-%d")
    erp = {}
    for r in C["cached"]("s2:joberp", 600, lambda: C["db"].q(
            "SELECT product_name p,company_name co,specification s,process_rule r,status st FROM erp_data "
            f"WHERE work_type='SLITING2' AND work_date>={C['lit'](d0)} ORDER BY id")):
        if r["st"] == "완료" or r["p"] not in erp or erp[r["p"]]["st"] != "완료":
            erp[r["p"]] = r   # 같은 번호가 여러 지시에 있으면 끝난 지시의 규격
    m = {}
    days = dict(_jobs["days"])
    days[_today()] = _jobs_today()
    for day in sorted(days):
        for c, a, b, s, n, ln in days[day]:
            x = m.setdefault(c, [a, 0.0, 0, 0.0, 0.0])
            x[1] += s
            x[2] += n
            x[3] += (dt.datetime.fromisoformat(b) - dt.datetime.fromisoformat(a)).total_seconds() / 60
            x[4] = max(x[4], ln)
    out = [[c, a + "Z", round(s / n, 1), round(mn, 1), round(ln), erp[c]["s"], erp[c]["r"], erp[c]["co"]]
           for c, (a, s, n, mn, ln) in m.items() if n >= 60 and ln >= 300 and c in erp]
    return {"cols": ["c", "a", "spd", "span", "len", "s", "r", "co"], "rows": out, "miss": miss}


def register(app, ctx):
    from fastapi import Request
    from fastapi.responses import FileResponse, Response
    C.update(ctx)
    send, j = ctx["send"], ctx["json"]

    @app.get("/slitter2-line")
    def page_s2line():
        """슬리터 2 라인 현황 — 오른쪽→왼쪽 3D 라인, 장비별 PLC 실데이터, 오늘 실적·속도·AI 불량 의심 (2026-12-21)."""
        return FileResponse(str(ctx["static"] / "slitter2-line.html"), media_type="text/html",
                            headers={"Cache-Control": "no-store"})

    @app.get("/api/s2/rows")
    def s2_rows(request: Request, date: str = None, after: int = 0):
        day = ctx["safe_day"](date)
        try:
            b = _buf(day)
        except Exception as e:  # noqa: BLE001
            return j({"error": str(e)[:160]}, 503)
        rows = b["rows"]
        if after:
            lo, hi = 0, len(rows)   # ID 순서라 이분 탐색
            while lo < hi:
                m = (lo + hi) // 2
                if rows[m][0] <= after:
                    lo = m + 1
                else:
                    hi = m
            rows = rows[lo:lo + 3000]
        return send(request, {"day": day, "cols": KEYS, "rows": rows, "last": b["last"]}, 200,
                    day=day, live=1 if day == _today() else 0)

    @app.get("/api/s2/lastday")
    def s2_lastday():
        def f():
            r = C["db"].q("SELECT MAX(TIMESTAMP) t FROM plc_data WHERE LINE_SPEED_VALUE>0")
            return {"t": str((r[0] or {}).get("t") or "")[:10] if r else ""}
        try:
            return j(C["cached"]("s2:lastday", 300, f))
        except Exception as e:  # noqa: BLE001
            return j({"error": str(e)[:160]}, 503)

    @app.get("/api/s2/baseline")
    def s2_baseline(request: Request):
        """평소 속도 기준 자료(최근 45일 코일별 평균 속도 + ERP 규격). 6시간에 한 번만 조회."""
        def f():
            d = C["now_kst"]().date()
            frm = (d - dt.timedelta(days=45)).strftime("%Y-%m-%d")
            frm2 = (d - dt.timedelta(days=55)).strftime("%Y-%m-%d")
            sp = C["db"].q("SELECT COIL_ID c, AVG(LINE_SPEED_VALUE) s, COUNT(*) n FROM plc_data "
                           f"WHERE TIMESTAMP>={C['lit'](frm)} AND LINE_SPEED_VALUE>30 GROUP BY COIL_ID")
            er = C["db"].q("SELECT product_name p, specification s FROM erp_data "
                           f"WHERE work_type='SLITING2' AND work_date>={C['lit'](frm2)}")
            return {"sp": sp, "er": er}
        try:
            return send(request, C["cached"]("s2:base", 6 * 3600, f))
        except Exception as e:  # noqa: BLE001
            return j({"error": str(e)[:160]}, 503)

    @app.get("/api/s2/jobs")
    def s2_jobs(request: Request):
        """지난 작업 기록(최근 140일 코일별 속도 + 가공 규격) — 화면이 '비슷한 작업'을 찾아 난이도·빠르기를 비교 (12/24)."""
        try:
            return send(request, _jobs_rows())
        except Exception as e:  # noqa: BLE001
            return j({"error": str(e)[:160]}, 503)

    @app.get("/api/s2/trend")
    def s2_trend(request: Request, days: int = 30):
        """추이(12/23): 코일별 PLC 집계(가동 초·평균 속도·길이) + ERP 금액·무게 + AI 검출 수. 10분에 한 번만 조회."""
        days = 7 if days <= 7 else 30 if days <= 30 else 90
        def f():
            d = C["now_kst"]().date()
            frm = (d - dt.timedelta(days=max(days, 45) - 1)).strftime("%Y-%m-%d")
            frm2 = (d - dt.timedelta(days=max(days, 45) + 29)).strftime("%Y-%m-%d")
            plc = C["db"].q(
                "SELECT c, LEFT(MIN(ts),10) d, MIN(ts) a, MAX(ts) b, "
                "SUM(CASE WHEN lsv>0 THEN LEAST(TIMESTAMPDIFF(SECOND,pt,ts),10) ELSE 0 END) runs, "
                "AVG(CASE WHEN lsv>30 THEN lsv END) spd, MAX(len) len FROM (SELECT COIL_ID c, TIMESTAMP ts, "
                "LINE_SPEED_VALUE lsv, LENGTH len, LAG(TIMESTAMP) OVER (ORDER BY ID) pt FROM plc_data "
                f"WHERE TIMESTAMP>={C['lit'](frm)}) t WHERE c<>'0000000000' GROUP BY c ORDER BY a")
            for r in plc:
                for k in ("a", "b"):
                    if r.get(k) is not None:
                        r[k] = str(r[k])[:19].replace(" ", "T") + "Z"
                for k in ("runs", "spd", "len"):
                    if r.get(k) is not None:
                        r[k] = float(r[k])
                r["d"] = str(r.get("d") or "")[:10]
            erp = C["db"].q("SELECT product_name p,company_name co,specification s,used_weight w,amount amt,unit_price up,"
                            f"status st FROM erp_data WHERE work_type='SLITING2' AND work_date>={C['lit'](frm2)} ORDER BY id")
            for r in erp:
                for k in ("w", "amt", "up"):
                    if r.get(k) is not None:
                        try:
                            r[k] = float(r[k])
                        except (TypeError, ValueError):
                            r[k] = None
            try:
                vims = (_vims("mode=coils", 600) or {}).get("coils") or []
            except Exception:  # noqa: BLE001
                vims = []
            return {"plc": plc, "erp": erp, "vims": vims}
        try:
            return send(request, C["cached"]("s2:trend:%d" % days, 600, f))
        except Exception as e:  # noqa: BLE001
            return j({"error": str(e)[:160]}, 503)

    @app.get("/api/s2/erp")
    def s2_erp(request: Request, date: str = None):
        """그린ERP 작업 지시(erp_data 슬리터2, 그날 포함 14일) — 앞에 남은 코일·작업한 코일. 30초에 한 번만 조회."""
        day = ctx["safe_day"](date)
        frm = (dt.datetime.strptime(day, "%Y-%m-%d") - dt.timedelta(days=14)).strftime("%Y-%m-%d")

        def f():
            rows = C["db"].q("SELECT id,product_name p,company_name co,specification s,used_weight w,process_rule r,status st,"
                             "LEFT(work_date,10) wd,update_time ut,started_at sa FROM erp_data WHERE work_type='SLITING2' "
                             f"AND work_date>={C['lit'](frm)} AND work_date<={C['lit'](day)} ORDER BY id")
            for r in rows:
                for k in ("ut", "sa"):
                    if r.get(k):
                        r[k] = str(r[k])[:19].replace(" ", "T") + "Z"
            return {"rows": rows}
        try:
            return send(request, C["cached"]("s2:erp:" + day, 30 if day == _today() else 3600, f))
        except Exception as e:  # noqa: BLE001
            return j({"error": str(e)[:160]}, 503)

    @app.get("/api/s2/worklist")
    def s2_worklist(request: Request, date: str = None):
        day = ctx["safe_day"](date)
        try:
            return send(request, _vims("mode=worklist&date=" + day, 30 if day == _today() else 3600))
        except Exception as e:  # noqa: BLE001
            return j({"error": str(e)[:160]}, 503)

    @app.get("/api/s2/coil")
    def s2_coil(request: Request, key: str = "", date: str = None):
        key = re.sub(r"[^0-9A-Za-z_\-]", "", key)[:40]
        if not key:
            return j({"error": "key"}, 400)
        live = ctx["safe_day"](date) == _today()
        try:
            return send(request, _vims("mode=coil&key=" + urllib.parse.quote(key), 30 if live else 3600))
        except Exception as e:  # noqa: BLE001
            return j({"error": str(e)[:160]}, 503)

    @app.get("/api/s2/img")
    def s2_img(path: str = ""):
        if not path or len(path) > 400 or ".." in path:
            return j({"error": "path"}, 400)
        with _ilock:
            hit = _imgs.get(path)
        if hit is None:
            try:
                req = urllib.request.Request(VIMS + "?mode=img&path=" + urllib.parse.quote(path, safe=""),
                                             headers={"apikey": ANON, "Authorization": "Bearer " + ANON,
                                                      "User-Agent": "ohs-monitor"})
                with urllib.request.urlopen(req, timeout=25) as r:
                    hit = (r.read(), r.headers.get("Content-Type") or "image/jpeg")
            except Exception as e:  # noqa: BLE001
                return j({"error": str(e)[:160]}, 502)
            with _ilock:
                _imgs[path] = hit
                if len(_imgs) > 300:
                    for k in list(_imgs)[:100]:
                        _imgs.pop(k, None)
        return Response(content=hit[0], media_type=hit[1], headers={"Cache-Control": "private, max-age=604800"})
