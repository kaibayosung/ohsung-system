# -*- coding: utf-8 -*-
"""
오성철강 레벨러 모니터링 서버 (개발 PC 직접 서비스, Supabase 미사용)  2026-12-09

왜
- 현장 모니터링 화면이 Supabase(서버 함수)를 거치지 않고, 개발 PC가 화면(WEB)·조회(WAS)를 직접 제공.
- 공장 DB(한줌 MariaDB)는 정해진 조회만 읽고(세션 READ ONLY), 한줌 비전 서버의 실시간 판정 신호는
  개발 PC가 0.4초 캐시로 한 번만 받아 모든 화면에 밀어준다(SSE) → 태블릿 수와 무관하게 한줌 부담 고정.
- 기존 서비스(C:\\image upload, 8099)는 건드리지 않는 별도 프로그램(포트 8100).

실행 (README.md 참고)
  pip install -r requirements.txt
  set OHS_DB_HOST=...  OHS_DB_PORT=...  OHS_DB_USER=...  OHS_DB_PASS=...  OHS_DB_NAME=...
  python -m uvicorn monitor_app:app --host 0.0.0.0 --port 8100

보안
- 아무 SQL이나 받지 않는다(정해진 조회만). 접속 직후 SET SESSION TRANSACTION READ ONLY.
- MON_PIN 을 정하면 화면·API에 접속 코드가 필요(공개 주소용). 쿠키 180일.
"""
import asyncio
import bisect
import datetime as dt
import json
import os
import pathlib
import re
import subprocess
import threading
import time
import urllib.parse
import urllib.request
import urllib.error
from decimal import Decimal

from fastapi import FastAPI, HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, Response, StreamingResponse, RedirectResponse

import levlive_relay as LR

BASE = pathlib.Path(__file__).resolve().parent
STATIC = BASE / "static"
VISION_SRC = os.environ.get("OHS_VISION_SRC", "http://osungsteel.servehttp.com:38080").rstrip("/")
def _env(name, default=None):
    """환경 변수. 이미 떠 있던 실행 창에서 시작되면 새 사용자 변수를 못 받으므로 Windows 레지스트리(HKCU\\Environment)도 확인."""
    v = os.environ.get(name)
    if v:
        return v
    if os.name == "nt":
        try:
            import winreg
            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, "Environment") as k:
                return winreg.QueryValueEx(k, name)[0] or default
        except Exception:  # noqa: BLE001
            pass
    return default


# direct(운영: 공장 DB 직접) | explore(임시: Supabase 조회 함수 경유) | auto(DB 계정이 설정돼 있으면 direct)
DB_MODE = os.environ.get("OHS_DB_MODE", "auto")
if DB_MODE == "auto":
    DB_MODE = "direct" if _env("OHS_DB_USER") and _env("OHS_DB_PASS") else "explore"
EXPLORE_URL = os.environ.get("OHS_EXPLORE_URL", "https://mnlnbwcbgfgftdgawanh.supabase.co/functions/v1/leveler-explore")
MON_PIN = (_env("MON_PIN", "") or "").strip()
LR.STATUS_TTL = 0.4  # 판정 신호는 0.4초까지만 재사용(실시간 경보용)

app = FastAPI(title="오성철강 레벨러 모니터링 (개발 PC)")
LL = LR.LevLive(VISION_SRC)
STARTED = time.time()


def _deployed() -> str:
    """update.ps1이 기록한 배포 버전(ohs-monitor 폴더의 git 트리 해시 앞 7자리)."""
    try:
        return (BASE / "deployed.txt").read_text(encoding="utf-8").strip()[:7]
    except Exception:  # noqa: BLE001
        return "manual"


DEPLOYED = _deployed()


def _watch_restart():
    """update.ps1이 restart.flag를 만들면 스스로 종료 → start_monitor.bat 반복문이 5초 뒤 새 코드로 다시 실행.
    (관리자 권한 없이도 재시작 가능)"""
    flag = BASE / "restart.flag"
    try:
        flag.unlink()  # 시작 전에 남아 있던 신호는 무시
    except Exception:  # noqa: BLE001
        pass
    while True:
        time.sleep(2)
        if flag.exists():
            try:
                flag.unlink()
            except Exception:  # noqa: BLE001
                pass
            os._exit(0)


def _auto_update():
    """5분마다 update.ps1 -Auto 실행: GitHub에 새 커밋(ohs-monitor 폴더)이 있으면 받아서 검사 후 배포·재시작, 실패 시 되돌림.
    끄려면 사용자 환경 변수 OHS_AUTO_UPDATE=0."""
    if (_env("OHS_AUTO_UPDATE", "1") or "1").strip() == "0" or os.name != "nt":
        return
    time.sleep(60)
    while True:
        try:
            ps = BASE / "update.ps1"
            if ps.exists():
                subprocess.Popen(["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(ps), "-Auto"],
                                 creationflags=0x00000008 | 0x00000200, close_fds=True)  # 창 없이, 이 프로그램과 분리
        except Exception:  # noqa: BLE001
            pass
        time.sleep(300)


threading.Thread(target=_watch_restart, daemon=True).start()
threading.Thread(target=_auto_update, daemon=True).start()


# ───────────────────────── 시간(KST, DB는 KST naive) ─────────────────────────
def now_kst() -> dt.datetime:
    return dt.datetime.utcnow() + dt.timedelta(hours=9)


def fmt(t: dt.datetime) -> str:
    return t.strftime("%Y-%m-%d %H:%M:%S")


def parse(s: str) -> dt.datetime:
    return dt.datetime.strptime(str(s)[:19].replace("T", " "), "%Y-%m-%d %H:%M:%S")


def esec(t: dt.datetime) -> float:  # naive KST → 비교용 초
    return (t - dt.datetime(1970, 1, 1)).total_seconds()


# ───────────────────────── DB (정해진 SELECT만) ─────────────────────────
def lit(v) -> str:
    """SQL 값: 숫자는 숫자, 글자는 영문·숫자·_-:. 공백만 남겨 따옴표로."""
    if isinstance(v, bool):
        return "1" if v else "0"
    if isinstance(v, int):
        return str(v)
    return "'" + re.sub(r"[^0-9A-Za-z_\-: .]", "", str(v))[:40] + "'"


def _clean(v):
    if isinstance(v, (dt.datetime, dt.date)):
        return v.strftime("%Y-%m-%d %H:%M:%S") if isinstance(v, dt.datetime) else v.isoformat()
    if isinstance(v, Decimal):
        return float(v)
    if isinstance(v, bytes):
        return v.decode("utf-8", "replace")
    return v


class DB:
    def __init__(self):
        self.lock = threading.Lock()
        self.conn = None
        self.err = None
        self.last_ok = 0.0
        self.calls = 0
        self.fallback = 0
        self.down_until = 0.0

    def _connect(self):
        import pymysql  # 운영 모드에서만 필요
        c = pymysql.connect(
            host=_env("OHS_DB_HOST", "osungsteel.servehttp.com"), port=int(_env("OHS_DB_PORT", "33306")),
            user=_env("OHS_DB_USER"), password=_env("OHS_DB_PASS"),
            database=_env("OHS_DB_NAME", "ohsung"), charset="utf8mb4", autocommit=True,
            connect_timeout=5, read_timeout=15, write_timeout=15,
            cursorclass=pymysql.cursors.DictCursor)
        with c.cursor() as cur:
            cur.execute("SET SESSION TRANSACTION READ ONLY")  # 쓰기 가능한 계정이어도 이 연결로는 못 씀
        return c

    def q(self, sql: str):
        s = sql.lstrip().upper()
        if not s.startswith("SELECT") or ";" in sql:
            raise ValueError("SELECT only")
        self.calls += 1
        if DB_MODE == "explore":
            return self._explore(sql)
        if time.time() < self.down_until:  # 직접 연결 실패 뒤 60초는 다시 로그인 시도하지 않음(계정 잠김 방지)
            self.fallback += 1
            return self._explore(sql, keep_err=True)
        with self.lock:
            for attempt in (0, 1):
                try:
                    if self.conn is None:
                        self.conn = self._connect()
                    with self.conn.cursor() as cur:
                        cur.execute(sql)
                        rows = cur.fetchall()
                    self.err, self.last_ok = None, time.time()
                    return [{k: _clean(v) for k, v in r.items()} for r in rows]
                except Exception as e:  # noqa: BLE001
                    self.err = str(e)[:160]
                    try:
                        if self.conn:
                            self.conn.close()
                    except Exception:  # noqa: BLE001
                        pass
                    self.conn = None
                    if attempt == 1:
                        break
        self.down_until = time.time() + 60
        # 공장 DB 직접 연결이 안 되면(계정 오류·네트워크) 화면이 멈추지 않게 임시로 Supabase 조회 함수 경유
        self.fallback += 1
        return self._explore(sql, keep_err=True)

    def _explore(self, sql, keep_err=False):
        u = EXPLORE_URL + "?sql=" + urllib.parse.quote(sql)
        with urllib.request.urlopen(urllib.request.Request(u, headers={"User-Agent": "ohs-monitor"}), timeout=30) as r:
            j = json.loads(r.read().decode("utf-8"))
        if not isinstance(j.get("rows"), list):
            raise RuntimeError(str(j.get("error"))[:160])
        if not keep_err:
            self.err = None
        self.last_ok = time.time()
        return j["rows"]


db = DB()

# 짧은 캐시: 같은 조회는 화면 수와 무관하게 TTL 동안 한 번만
_cache, _clock = {}, threading.Lock()


def cached(key, ttl, fn):
    now = time.time()
    with _clock:
        hit = _cache.get(key)
        if hit and now - hit[0] < ttl:
            return hit[1]
    val = fn()
    with _clock:
        _cache[key] = (time.time(), val)
        if len(_cache) > 400:
            for k in sorted(_cache, key=lambda k: _cache[k][0])[:200]:
                _cache.pop(k, None)
    return val


# ───────────────────────── 조회 ─────────────────────────
PLATE_COLS = ("id,DATE_FORMAT(captured_at,'%Y-%m-%d %H:%i:%s') t,plate_seq s,box_idx b,final_judge j,worst_feature w,"
              "worst_x x,jump_value ju,local_dev_value ld,resid_value re,bow_value bo,gap_value ga,edge_dev_value ed,"
              "profile_count pc,ng_profiles np,obstruction_reason o")
ERP_COLS = "product_name p,company_name c,specification s,process_rule r"
MOVE_BEFORE, MOVE_AFTER = 45, 5  # 판정 시각 앞 45초~뒤 5초 안에 PLC 이송이 있어야 '진짜 판'


def coil_where(coil: str, since: str | None) -> str:
    w = f"coil_id={lit(coil)}"
    if since:
        w += f" AND captured_at>={lit(since)}"
    return w


def move_buckets(t0: dt.datetime, t1: dt.datetime):
    """t0~t1 사이 PLC 이송(MOVELENSV>0)이 있던 10초 구간 시작 시각 목록(초)."""
    t0 = max(t0, now_kst() - dt.timedelta(hours=36))
    if t1 <= t0:
        return []
    rows = db.q("SELECT DATE_FORMAT(MIN(TIMESTAMP),'%Y-%m-%d %H:%i:%s') t FROM LEVELING_DATA "
                f"WHERE TIMESTAMP BETWEEN {lit(fmt(t0))} AND {lit(fmt(t1))} AND MOVELENSV>0 "
                "GROUP BY FLOOR(UNIX_TIMESTAMP(TIMESTAMP)/10)")
    return sorted(esec(parse(r["t"])) for r in rows if r.get("t"))


def mark_moving(rows, ts_key="t"):
    """각 판에 mv(1=라인 이송 중 판정, 0=정지 중 판정=가짜 판 의심, None=36시간 지난 판) 표시."""
    if not rows:
        return rows
    ts = [parse(r[ts_key]) for r in rows]
    lo, hi = min(ts) - dt.timedelta(seconds=MOVE_BEFORE + 10), max(ts) + dt.timedelta(seconds=MOVE_AFTER + 10)
    cutoff = now_kst() - dt.timedelta(hours=36)
    B = move_buckets(lo, hi)
    for r, t in zip(rows, ts):
        if t < cutoff:
            r["mv"] = None
            continue
        a, b = esec(t) - MOVE_BEFORE - 10, esec(t) + MOVE_AFTER
        i = bisect.bisect_left(B, a)
        r["mv"] = 1 if i < len(B) and B[i] <= b else 0
    return rows


def line_state():
    """라인 이송 여부: 최근 45초 안에 이송 거리>0 기록이 있으면 운전 중."""
    def f():
        n = now_kst()
        last = db.q("SELECT DATE_FORMAT(MAX(TIMESTAMP),'%Y-%m-%d %H:%i:%s') t FROM LEVELING_DATA "
                    f"WHERE TIMESTAMP>={lit(fmt(n - dt.timedelta(minutes=10)))} AND MOVELENSV>0")
        cur = db.q("SELECT DATE_FORMAT(TIMESTAMP,'%Y-%m-%d %H:%i:%s') t,INVERTERSPEEDPER ld,RUN run FROM LEVELING_DATA "
                   f"WHERE TIMESTAMP>={lit(fmt(n - dt.timedelta(minutes=2)))} ORDER BY TIMESTAMP DESC LIMIT 1")
        lm = last[0]["t"] if last and last[0].get("t") else None
        c = cur[0] if cur else {}
        moving = bool(lm) and (esec(n) - esec(parse(lm))) <= MOVE_BEFORE
        return {"moving": moving, "lastMove": lm, "plc": c.get("t"), "load": _num(c.get("ld")), "run": c.get("run"),
                "plcOn": bool(c.get("t"))}
    return cached("line", 3, f)


def _num(v):
    try:
        return float(v)
    except Exception:  # noqa: BLE001
        return None


def job_state():
    def f():
        n = now_kst()
        act = db.q(f"SELECT {ERP_COLS} FROM erp_data WHERE work_type='LEVELLING' AND status='진행중' ORDER BY update_time DESC LIMIT 1")
        rec = db.q("SELECT coil_id c,DATE_FORMAT(captured_at,'%Y-%m-%d %H:%i:%s') t FROM flatness_plate ORDER BY id DESC LIMIT 1")
        ready = None
        r0 = rec[0] if rec else None
        recent = bool(r0) and (esec(n) - esec(parse(r0["t"]))) < 180
        if not act and recent and (not r0["c"] or re.fullmatch(r"0+", r0["c"] or "")):
            rd = db.q(f"SELECT {ERP_COLS} FROM erp_data WHERE work_type='LEVELLING' AND status='준비' ORDER BY update_time DESC LIMIT 1")
            ready = rd[0] if rd else None
        return {"active": act[0] if act else None, "recent": r0 if recent else None, "ready": ready,
                "line": line_state(), "now": fmt(n)}
    return cached("job", 3, f)


# ───────────────────────── 접속 코드(선택) ─────────────────────────
PIN_FORM = """<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">
<title>접속 코드</title><body style="font:700 20px sans-serif;background:#eef1fb;color:#0f1e33;display:grid;place-items:center;height:90vh">
<form method=get style="background:#fff;padding:24px;border-radius:16px;display:flex;flex-direction:column;gap:12px">
<b>오성철강 모니터링 접속 코드</b><input name=pin type=password inputmode=numeric autofocus style="font-size:24px;padding:8px">
<button style="font-size:20px;padding:10px">들어가기</button></form>"""


def _authed(request: Request) -> bool:
    return not MON_PIN or request.cookies.get("mon_pin") == MON_PIN


@app.middleware("http")
async def pin_guard(request: Request, call_next):
    if _authed(request) or request.url.path in ("/health", "/robots.txt"):
        return await call_next(request)
    if request.query_params.get("pin") == MON_PIN:
        # 공개 주소는 /mon 아래로 들어오므로(앞부분이 잘려 전달됨) 같은 폴더 기준 상대 주소로 되돌림
        resp = RedirectResponse(request.url.path.rsplit("/", 1)[-1] or "./", status_code=302)
        resp.set_cookie("mon_pin", MON_PIN, max_age=180 * 86400, httponly=True, samesite="lax", secure=True)
        return resp
    if request.url.path.startswith("/api") or request.url.path.startswith("/det"):
        return JSONResponse({"error": "pin"}, status_code=401)
    return HTMLResponse(PIN_FORM, status_code=401)


# ───────────────────────── 화면(WEB) ─────────────────────────
NOCACHE = {"Cache-Control": "no-store"}


@app.get("/robots.txt")
def robots():
    return Response("User-agent: *\nDisallow: /api/\n", media_type="text/plain")


@app.get("/")
def root():
    return RedirectResponse("flat-3d-live")


@app.get("/flat-3d-live")
def page_flat3d_live():
    return FileResponse(str(STATIC / "flat-3d-live.html"), media_type="text/html", headers=NOCACHE)


# ───────────────────────── API(WAS) ─────────────────────────
def _j(obj, status=200):
    return JSONResponse(obj, status_code=status, headers=NOCACHE)


def _db_state() -> str:
    """감시용 DB 상태(60초 캐시): direct=공장DB 직접 정상, explore/fallback=Supabase 경유로 대체 중, down=조회 실패."""
    def ping():
        try:
            db.q("SELECT 1 AS x")
        except Exception:  # noqa: BLE001
            return "down"
        if DB_MODE == "explore":
            return "explore"
        return "fallback" if time.time() < db.down_until else "direct"
    return cached("dbping", 60, ping)


@app.get("/health")
def health(request: Request):
    if not _authed(request):  # 접속 코드 없이는 살아있는지만(내부 정보 숨김) + 배포 버전 + DB 상태(외부 감시용)
        return {"ok": True, "v": DEPLOYED, "db": _db_state()}
    st = LL.status["flat"]
    return {"ok": True, "v": DEPLOYED, "uptime": round(time.time() - STARTED), "db": {"mode": DB_MODE, "err": db.err,
            "lastOk": round(time.time() - db.last_ok, 1) if db.last_ok else None, "calls": db.calls,
            "fallback": db.fallback},
            "vision": {"err": st.err, "age": round(time.time() - st.at, 1) if st.at else None, "upstream": st.upstream}}


@app.get("/api/job")
def api_job():
    try:
        return _j(job_state())
    except Exception as e:  # noqa: BLE001
        return _j({"error": str(e)[:160]}, 503)


@app.get("/api/coil")
def api_coil(coil: str, since: str | None = None, spec: str | None = None):
    def f():
        w = coil_where(coil, since)
        info = db.q(f"SELECT {ERP_COLS} FROM erp_data WHERE work_type='LEVELLING' AND product_name={lit(spec or coil)} ORDER BY id DESC LIMIT 1")
        rows = db.q(f"SELECT {PLATE_COLS} FROM flatness_plate WHERE {w} ORDER BY id DESC LIMIT 120")
        ngs = db.q(f"SELECT {PLATE_COLS} FROM flatness_plate WHERE {w} AND final_judge='NG' ORDER BY id DESC LIMIT 150")
        allp = db.q(f"SELECT id,DATE_FORMAT(captured_at,'%Y-%m-%d %H:%i:%s') t,final_judge j FROM flatness_plate WHERE {w} ORDER BY id DESC LIMIT 1500")
        cen = db.q(f"SELECT worst_x x FROM flatness_plate WHERE {w} AND worst_feature='bow' ORDER BY id DESC LIMIT 40")
        img = db.q(f"SELECT id,DATE_FORMAT(captured_at,'%Y-%m-%d %H:%i:%s') t FROM detection_alert WHERE {w} AND camera_id=2 ORDER BY id DESC LIMIT 200")
        mark_moving(allp)
        mv = {r["id"]: r["mv"] for r in allp}
        for r in rows + ngs:
            r["mv"] = mv.get(r["id"], None)
        real = [r for r in allp if r["mv"] != 0]
        cnt = {"n": len(real), "ng": sum(r["j"] == "NG" for r in real), "ob": sum(r["j"] not in ("OK", "NG") for r in real),
               "idle": sum(r["mv"] == 0 for r in allp)}
        xs = sorted(int(r["x"]) for r in cen if r.get("x"))
        return {"info": info[0] if info else None, "rows": rows, "ngs": ngs, "cnt": cnt,
                "center": xs[len(xs) // 2] if len(xs) >= 3 else None, "img": {r["t"]: r["id"] for r in img}}
    try:
        return _j(cached(f"coil:{coil}:{since}:{spec}", 3, f))
    except Exception as e:  # noqa: BLE001
        return _j({"error": str(e)[:160]}, 503)


@app.get("/api/plates")
def api_plates(coil: str, after: int = 0, since: str | None = None):
    def f():
        w = coil_where(coil, since)
        rows = db.q(f"SELECT {PLATE_COLS} FROM flatness_plate WHERE {w} AND id>{int(after)} ORDER BY id LIMIT 50")
        mark_moving(rows)
        img = {}
        if any(r["j"] == "NG" for r in rows):
            a = db.q(f"SELECT id,DATE_FORMAT(captured_at,'%Y-%m-%d %H:%i:%s') t FROM detection_alert WHERE {w} AND camera_id=2 ORDER BY id DESC LIMIT 30")
            img = {r["t"]: r["id"] for r in a}
        return {"rows": rows, "img": img}
    try:
        return _j(cached(f"plates:{coil}:{after}:{since}", 2, f))
    except Exception as e:  # noqa: BLE001
        return _j({"error": str(e)[:160]}, 503)


@app.get("/api/last")
def api_last():
    try:
        r = cached("last", 10, lambda: db.q("SELECT coil_id c FROM flatness_plate WHERE coil_id<>'' AND LENGTH(coil_id)>=5 "
                                             "AND coil_id NOT REGEXP '^0+$' ORDER BY id DESC LIMIT 1"))
        return _j({"coil": r[0]["c"] if r else None})
    except Exception as e:  # noqa: BLE001
        return _j({"error": str(e)[:160]}, 503)


# ───────────────────────── 실시간(한줌 판정 신호·그림) ─────────────────────────
def live_payload():
    st = LL.state("flat")
    try:
        st["_line"] = line_state()
    except Exception as e:  # noqa: BLE001
        st["_line"] = {"error": str(e)[:80]}
    return st


@app.get("/api/live/state")
def api_live_state():
    return _j(live_payload())


@app.get("/api/live/stream")
async def api_live_stream(request: Request):
    """서버가 먼저 보내는 실시간 판정(SSE). 판정 시각이 바뀌면 바로, 아니면 5초마다 살아있음 신호."""
    async def gen():
        last, beat = None, 0.0
        yield "retry: 2000\n\n"
        while True:
            if await request.is_disconnected():
                break
            try:
                st = await run_in_threadpool(live_payload)
                key = (st.get("lastCheckedAt"), st.get("plateId"), st.get("plateFrames"), st.get("judge"))
                now = time.time()
                if key != last or now - beat > 5:
                    last, beat = key, now
                    yield "data: " + json.dumps(st, ensure_ascii=False) + "\n\n"
            except Exception as e:  # noqa: BLE001
                yield "event: err\ndata: " + json.dumps({"error": str(e)[:80]}) + "\n\n"
            await asyncio.sleep(0.4)
    return StreamingResponse(gen(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no", "Connection": "keep-alive"})


@app.get("/api/live/frame")
def api_live_frame():
    body, inf = LL.frame("flat")
    h = {"Cache-Control": "no-store", "X-Frame-Age": str(inf.get("age"))}
    if body is None:
        return Response(status_code=503, content=b"no frame", media_type="text/plain", headers=h)
    return Response(content=body, media_type="image/jpeg", headers=h)


@app.get("/det/{det_id}")
def det(det_id: str, thumb: int = 0):
    did = "".join(ch for ch in str(det_id) if ch.isdigit())
    if not did:
        raise HTTPException(400, "bad id")
    url = f"{VISION_SRC}/api/leveling/detections/{did}/image" + ("?thumb=1" if thumb else "")
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "ohs-monitor"}), timeout=15) as r:
            data, ctype = r.read(), r.headers.get("Content-Type", "image/jpeg")
    except Exception as e:  # noqa: BLE001
        raise HTTPException(502, f"vision: {str(e)[:60]}")
    return Response(content=data, media_type=ctype, headers={"Cache-Control": "public, max-age=300"})
