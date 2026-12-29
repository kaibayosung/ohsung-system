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
import levprofile as LP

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


def _upd_last() -> str:
    """update.ps1이 매 실행마다 남기는 결과 한 줄(시각 auto/manual 결과) — 자동 업데이트가 5분마다 도는지 확인용."""
    try:
        return (BASE / "update_last.txt").read_text(encoding="utf-8-sig").strip()[:80]
    except Exception:  # noqa: BLE001
        return ""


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


AUTO_UPDATE_SEC = max(30, int(_env("OHS_AUTO_UPDATE_SEC", "60") or 60))   # 깃허브 확인 간격(초) — 바뀐 게 없으면 바로 끝나는 가벼운 확인


def _auto_update():
    """1분마다 update.ps1 -Auto 실행: GitHub에 새 커밋(ohs-monitor 폴더)이 있으면 받아서 검사 후 배포·재시작, 실패 시 되돌림.
    끄려면 사용자 환경 변수 OHS_AUTO_UPDATE=0."""
    if (_env("OHS_AUTO_UPDATE", "1") or "1").strip() == "0" or os.name != "nt":
        return
    time.sleep(60)
    while True:
        try:
            ps = BASE / "update.ps1"
            if ps.exists():
                # CREATE_NO_WINDOW(숨은 콘솔) + 새 프로세스 그룹. 예전 DETACHED_PROCESS(콘솔 없음)로는 powershell이
                # 아무것도 안 하고 바로 끝나서 자동 업데이트가 한 번도 돌지 않았음(2026-12-10 개발 PC에서 확인).
                subprocess.Popen(["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(ps), "-Auto"],
                                 creationflags=0x08000000 | 0x00000200, stdin=subprocess.DEVNULL,
                                 stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, close_fds=True)
        except Exception:  # noqa: BLE001
            pass
        time.sleep(AUTO_UPDATE_SEC)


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
    """t0~t1 사이 PLC 이송(MOVELENSV가 바뀜)이 있던 10초 구간 시작 시각 목록(초)."""
    t0 = max(t0, now_kst() - dt.timedelta(hours=36))
    if t1 <= t0:
        return []
    rows = db.q("SELECT DATE_FORMAT(MIN(TIMESTAMP),'%Y-%m-%d %H:%i:%s') t FROM LEVELING_DATA "
                f"WHERE TIMESTAMP BETWEEN {lit(fmt(t0))} AND {lit(fmt(t1))} AND MOVELENSV>0 "
                "GROUP BY FLOOR(UNIX_TIMESTAMP(TIMESTAMP)/10) HAVING MAX(MOVELENSV)-MIN(MOVELENSV)>20")
    # 12/20 검증: 라인이 서도 MOVELENSV가 마지막 위치(>0)로 굳어 있는 날이 있음(12/15 점심 등) → 값이 바뀐 구간만 이송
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


@app.get("/flat-pc")
def page_flat_pc():
    """사무실 PC용 평탄도 분석 — 날짜·코일로 지난 작업까지, 판 입체 위치·판정 그림·영상·단면·확인 (2026-12-10)."""
    return FileResponse(str(STATIC / "flat-pc.html"), media_type="text/html", headers=NOCACHE)


@app.get("/flat-field")
def page_flat_field():
    """현장 대형 태블릿용 — 켜 두기만 하는 화면(탭 없음). 평소 실시간, 불량이면 저절로 확인 화면 (2026-12-10)."""
    return FileResponse(str(STATIC / "flat-field.html"), media_type="text/html", headers=NOCACHE)


@app.get("/flat-tablet")
def page_flat_tablet():
    """현장 태블릿용 판 모양(위에서 본 판) 화면 — 가로 853×533부터 (2026-12-10)."""
    return FileResponse(str(STATIC / "flat-tablet.html"), media_type="text/html", headers=NOCACHE)


@app.get("/plateview.js")
def js_plateview():
    return FileResponse(str(STATIC / "plateview.js"), media_type="application/javascript", headers=NOCACHE)


@app.get("/flat-3tab")
def page_flat3tab():
    """실시간 · 판 입체(실측 단면) · 코일 길이 지도 3탭 화면 (2026-12-10)."""
    return FileResponse(str(STATIC / "flat-3tab.html"), media_type="text/html", headers=NOCACHE)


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
        sp = _PROF.get("sampler")
        # 레이저 단면 저장이 도는지 밖에서도 확인(숫자만: 저장 장수·못 찾은 장수·마지막 저장 몇 초 전) — 2026-12-16
        pf = {"ok": sp.stat["ok"], "miss": sp.stat["miss"], "lastAgo": round(time.time() + 9 * 3600 - sp.last["ts"], 1) if sp.last else None,
              "err": bool(sp.stat.get("err"))} if sp else None
        return {"ok": True, "v": DEPLOYED, "db": _db_state(), "upd": _upd_last(), "prof": pf}
    st = LL.status["flat"]
    return {"ok": True, "v": DEPLOYED, "upd": _upd_last(), "uptime": round(time.time() - STARTED), "db": {"mode": DB_MODE, "err": db.err,
            "lastOk": round(time.time() - db.last_ok, 1) if db.last_ok else None, "calls": db.calls,
            "fallback": db.fallback},
            "vision": {"err": st.err, "age": round(time.time() - st.at, 1) if st.at else None, "upstream": st.upstream},
            "profile": _PROF["sampler"].stat if _PROF.get("sampler") else None}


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
def api_live_frame(kind: str = "flat"):
    """flat = AI 판정 그림(판이 있을 때만), raw = 카메라 원본(판 없어도 나옴, 1280px로 줄임)."""
    body, inf = LL.frame("flatraw" if kind == "raw" else "flat")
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


# ───────────────────────── 3탭 화면: 레이저 단면 수집 · 코일 길이 지도 · 판 입체 (2026-12-10) ─────────────────────────
# 정확도 원칙
# - 길이 위치: PLC(LEVELING_DATA) 절단 길이 누적 + 지금 이송 거리(MOVELENSV). 카메라~기준점 거리(OHS_CAM_OFFSET_MM)는 미보정(0)
#   → 모든 위치가 같은 거리만큼 밀릴 수는 있어도 서로 간의 순서·간격은 정확.
# - 판 모양: 개발 PC가 직접 읽은 레이저 단면(levprofile)만 씀. 모양을 지어내지 않음. 단면이 없는 판은 '기록 없음'.
# - 높이 단위: 카메라 화소(px). 한줌 판정 기준과 같은 눈금. mm는 세로 보정값이 생기면 환산.
CAM_OFFSET = float(_env("OHS_CAM_OFFSET_MM", "0") or 0)
_prof_lock = threading.Lock()
_PROF = {"store": None, "sampler": None}


def _store():
    """단면 저장소는 서버가 실제로 뜰 때 만든다(배포 검사용 import에서 빈 DB 파일이 생겨 운영 기록을 덮지 않게)."""
    with _prof_lock:
        if _PROF["store"] is None:
            _PROF["store"] = LP.Store(str(BASE / "data" / "profiles.sqlite"))
        return _PROF["store"]


class _ProfProxy:
    def between(self, *a, **k):
        return _store().between(*a, **k)

    def kinds(self, *a, **k):
        # 12/23: 빠져 있어 levcut이 빈 벨트 구분값(er)을 한 번도 못 씀 → 폭 방식으로 떨어져 판 끝까지 읽은 뒤 빈 벨트 나누기 실패
        return _store().kinds(*a, **k)

    def tilts(self, *a, **k):
        return _store().tilts(*a, **k)

    def count(self):
        return _store().count()

    def first(self):
        return _store().first()


PROF = _ProfProxy()


def _from_rec(t):
    """이 판(자른 시각 t)의 단면이 실시간이 아니라 녹화에서 다시 읽은 것인가(levprofile.Fill)."""
    try:
        return bool(t) and _store().fill.has(esec(parse(str(t))))
    except Exception:  # noqa: BLE001
        return False


@app.on_event("startup")
def _start_sampler():
    if (_env("OHS_PROFILE", "1") or "1").strip() != "0":
        _PROF["sampler"] = LP.Sampler(LL, _store(), lambda: line_state().get("moving"))
        _PROF["sampler"].start()


def _day(date: str | None) -> str:
    if date and re.fullmatch(r"\d{4}-\d{2}-\d{2}", date):
        return date
    return now_kst().strftime("%Y-%m-%d")


def _next_day(d: str) -> str:
    return (dt.datetime.strptime(d, "%Y-%m-%d") + dt.timedelta(days=1)).strftime("%Y-%m-%d")


def coil_track(coil: str, date: str | None):
    """코일 하나의 시간 범위, PLC 누적 길이(시각→mm), 판(절단)·박스 목록."""
    def f():
        day = date
        if not day:
            r = db.q(f"SELECT DATE_FORMAT(MAX(captured_at),'%Y-%m-%d') d FROM flatness_plate WHERE coil_id={lit(coil)}")
            day = (r[0].get("d") if r else None) or now_kst().strftime("%Y-%m-%d")
        d0, d1 = day + " 00:00:00", _next_day(day) + " 00:00:00"
        w1 = db.q("SELECT DATE_FORMAT(MIN(TIMESTAMP),'%Y-%m-%d %H:%i:%s') a,DATE_FORMAT(MAX(TIMESTAMP),'%Y-%m-%d %H:%i:%s') b "
                  f"FROM LEVELING_DATA WHERE COIL_ID={lit(coil)} AND TIMESTAMP>={lit(d0)} AND TIMESTAMP<{lit(d1)}")
        w2 = db.q("SELECT DATE_FORMAT(MIN(captured_at),'%Y-%m-%d %H:%i:%s') a,DATE_FORMAT(MAX(captured_at),'%Y-%m-%d %H:%i:%s') b "
                  f"FROM flatness_plate WHERE coil_id={lit(coil)} AND captured_at>={lit(d0)} AND captured_at<{lit(d1)}")
        ts = [parse(x[k]) for x in (w1 + w2) for k in ("a", "b") if x.get(k)]
        if not ts:
            return None
        t0, t1 = min(ts) - dt.timedelta(seconds=60), max(ts) + dt.timedelta(seconds=30)
        rows = db.q("SELECT DATE_FORMAT(TIMESTAMP,'%Y-%m-%d %H:%i:%s') t,BOXIDX b,MOVELENSV mv,CUTLENSET cut,INVERTERSPEEDPER ld "
                    f"FROM LEVELING_DATA WHERE TIMESTAMP BETWEEN {lit(fmt(t0))} AND {lit(fmt(t1))} ORDER BY TIMESTAMP")
        T, L, sheets = [], [], []
        done, prev = 0.0, None
        for r in rows:
            t = esec(parse(r["t"]))
            mv, cut = _num(r.get("mv")) or 0.0, _num(r.get("cut")) or 0.0
            if prev and prev["mv"] - mv > 100 and 100 <= prev["cut"] < 20000:
                done += prev["cut"]
                sheets.append({"t": t, "cut": prev["cut"], "box": prev["b"], "len1": done, "len0": done - prev["cut"]})
            T.append(t)
            L.append(done + max(0.0, mv))
            prev = {"mv": mv, "cut": cut, "b": r.get("b")}
        live = None
        if prev and T and L[-1] > done + 50:
            live = {"t": T[-1], "cut": prev["cut"], "box": prev["b"], "len0": done, "len1": L[-1], "partial": True}
        # 박스: BOXIDX가 2개 이상이면 그 값으로, 아니면 절단 길이가 바뀔 때 나눔(leveling-quality와 같은 규칙)
        allp = sheets + ([live] if live else [])
        boxvals = {s["box"] for s in allp if s.get("box") not in (None, 0)}
        use_box = len(boxvals) >= 2
        boxes, cur, last_cut = [], None, None
        for i, s in enumerate(allp):
            s["i"] = i + 1
            new = cur is None or (s["box"] != cur["key"] if use_box else abs((s["cut"] or 0) - (last_cut or 0)) > 3)
            if new:
                cur = {"key": s["box"] if use_box else None, "cut": s["cut"], "s1": i + 1, "s2": i + 1,
                       "len0": s["len0"], "len1": s["len1"], "t1": s["t"]}
                boxes.append(cur)
            cur["s2"], cur["len1"], cur["t1"] = i + 1, s["len1"], s["t"]
            last_cut = s["cut"]
        # 박스별 속도(장/분)·부하(이송 중 평균)
        for bx in boxes:
            first = allp[bx["s1"] - 1]
            ta = allp[bx["s1"] - 2]["t"] if bx["s1"] >= 2 else (T[0] if T else first["t"])
            bx["t0"] = ta
            n = bx["s2"] - bx["s1"] + 1 - (1 if allp[bx["s2"] - 1].get("partial") else 0)
            # 장/분: 판과 판 사이가 5분 넘게 벌어진 곳(쉬는 시간·코일 교체)은 빼고 일한 시간만
            ts_ = [ta] + [allp[k]["t"] for k in range(bx["s1"] - 1, bx["s2"]) if not allp[k].get("partial")]
            work = sum((b2 - a2) for a2, b2 in zip(ts_, ts_[1:]) if 0 < b2 - a2 < 300)
            bx["n"] = n
            bx["spm"] = round(n / (work / 60), 1) if n and work > 30 else None
            lds = [_num(r.get("ld")) for r in rows if _num(r.get("mv")) and ta <= esec(parse(r["t"])) <= bx["t1"]]
            lds = [v for v in lds if v is not None]
            bx["load"] = round(sum(lds) / len(lds)) if lds else None
        return {"coil": coil, "day": day, "t0": esec(t0), "t1": esec(t1), "T": T, "L": L, "sheets": allp, "boxes": boxes,
                "live": bool(live)}
    return cached(f"track:{coil}:{date}", 4, f)


def len_at(tr, t: float):
    """시각(KST 초) → 코일 앞에서부터 길이(mm). PLC 2초 간격 사이는 직선 보간."""
    T, L = tr["T"], tr["L"]
    if not T:
        return None
    i = bisect.bisect_left(T, t)
    if i <= 0:
        return L[0] - CAM_OFFSET
    if i >= len(T):
        return L[-1] - CAM_OFFSET
    a, b = T[i - 1], T[i]
    f = 0.0 if b == a else (t - a) / (b - a)
    return L[i - 1] + (L[i] - L[i - 1]) * f - CAM_OFFSET


def sheet_of(tr, ln):
    for s in tr["sheets"]:
        if s["len0"] - 1 <= ln <= s["len1"] + 1:
            return s["i"]
    return None


def _prof_rows(tr, t0=None, t1=None):
    rows = PROF.between(t0 or tr["t0"], t1 or tr["t1"])
    out = []
    for ts, x0, x1, y, h in rows:
        ln = len_at(tr, ts)
        if ln is not None:
            out.append((ln, h, ts))
    return out


def _med(v):
    v = sorted(v)
    n = len(v)
    return 0.0 if not n else (v[n // 2] if n % 2 else (v[n // 2 - 1] + v[n // 2]) / 2)


def _prof_peak(h):
    """단면 하나의 대표 최대 높이(3칸 중앙값으로 점 하나짜리 튐 제거)와 위치(0~1)."""
    best, at = 0.0, 0
    t = max(1, EDGE_TRIM)   # 판 양 끝(레이저 끊김 튐) 제외
    for i in range(t, len(h) - t):
        v = _med([h[i - 1], h[i], h[i + 1]])
        if abs(v) > abs(best):
            best, at = v, i
    return best, at / max(1, len(h) - 1)


@app.get("/api/map")
def api_map(coil: str, date: str | None = None):
    """코일 길이 지도: 판(절단)·박스·표면 검출·평탄도 판정·판별 실측 최대 높이, 모두 길이(mm) 위치로."""
    def f():
        tr = coil_track(coil, date)
        if not tr:
            return {"error": "이 코일의 기록이 없습니다", "coil": coil}
        day = tr["day"]
        info = db.q(f"SELECT {ERP_COLS} FROM erp_data WHERE product_name={lit(coil)} ORDER BY id DESC LIMIT 1")
        d0, d1 = fmt(dt.datetime(1970, 1, 1) + dt.timedelta(seconds=tr["t0"])), fmt(dt.datetime(1970, 1, 1) + dt.timedelta(seconds=tr["t1"]))
        det = db.q("SELECT id,camera_id cam,DATE_FORMAT(captured_at,'%Y-%m-%d %H:%i:%s') t,metric m,score sc,threshold th,box_idx b,human_label hl "
                   f"FROM detection_alert WHERE coil_id={lit(coil)} AND captured_at BETWEEN {lit(d0)} AND {lit(d1)} ORDER BY captured_at LIMIT 3000")
        # 같은 카메라·같은 항목이 4초 안에 이어지면 결함 1건(가장 높은 점수 기준) — leveling-quality와 같은 규칙
        clusters, cur = [], None
        for r in det:
            t = esec(parse(r["t"]))
            sc = _num(r.get("sc")) or 0.0
            if cur and cur["cam"] == r["cam"] and cur["m"] == r["m"] and t - cur["last"] < 4:
                cur["n"] += 1
                cur["last"] = t
                if sc > cur["sc"]:
                    cur.update(sc=sc, id=r["id"], t=t, th=_num(r.get("th")), hl=r.get("hl"))
            else:
                if cur:
                    clusters.append(cur)
                cur = {"cam": r["cam"], "m": r["m"], "n": 1, "last": t, "t": t, "sc": sc, "id": r["id"], "th": _num(r.get("th")), "hl": r.get("hl")}
        if cur:
            clusters.append(cur)
        defects = []
        for c in clusters:
            ln = len_at(tr, c["t"])
            defects.append({"id": c["id"], "kind": "fl" if c["cam"] == 2 else "sf", "metric": c["m"], "n": c["n"],
                            "at": fmt(dt.datetime(1970, 1, 1) + dt.timedelta(seconds=c["t"])),
                            "len": round(ln) if ln is not None else None, "sheet": sheet_of(tr, ln) if ln is not None else None,
                            "score": c["sc"], "thr": c["th"], "label": c["hl"]})
        # 라인이 멈춘 동안 같은 자리를 계속 검출하면 건수가 부풀려짐 → 같은 종류가 길이 100mm 안이면 같은 결함 1건으로 합침
        merged = []
        for d in sorted([d for d in defects if d["len"] is not None], key=lambda z: (z["kind"], z["len"])):
            m0 = merged[-1] if merged else None
            if m0 and m0["kind"] == d["kind"] and d["len"] - m0["len"] <= 100:
                m0["n"] += d["n"]
                m0["repeat"] = m0.get("repeat", 1) + 1
                if (d["score"] or 0) > (m0["score"] or 0):
                    m0.update(id=d["id"], score=d["score"], at=d["at"])
            else:
                merged.append(dict(d))
        defects = sorted(merged + [d for d in defects if d["len"] is None], key=lambda z: (z["len"] is None, z["len"] or 0))
        plates = db.q(f"SELECT {PLATE_COLS} FROM flatness_plate WHERE coil_id={lit(coil)} AND captured_at BETWEEN {lit(d0)} AND {lit(d1)} ORDER BY id")
        mark_moving(plates)
        for p in plates:
            ln = len_at(tr, esec(parse(p["t"])))
            p["len"] = round(ln) if ln is not None else None
            p["sheet"] = sheet_of(tr, ln) if ln is not None else None
        # 판별 실측 최대 높이(레이저 단면, 개발 PC 기록)
        per = {}
        for ln, h, ts in _prof_rows(tr):
            si = sheet_of(tr, ln)
            if si is None:
                continue
            v, at = _prof_peak(h)
            per.setdefault(si, []).append((abs(v), v, at))
        sheets = []
        for s in tr["sheets"]:
            pk = per.get(s["i"], [])
            o = {"i": s["i"], "len0": round(s["len0"]), "len1": round(s["len1"]), "cut": s["cut"], "box": s["box"], "partial": bool(s.get("partial")),
                 "at": fmt(dt.datetime(1970, 1, 1) + dt.timedelta(seconds=s["t"])), "prof": len(pk)}
            if pk:
                pk.sort()
                top = pk[int(len(pk) * 0.9) if len(pk) > 3 else -1]   # 90% 값(튀는 1~2장 무시)
                o.update(hmax=round(top[1], 2), hat=round(top[2], 2))
            sheets.append(o)
        boxes = [{"n": i + 1, "key": b["key"], "s1": b["s1"], "s2": b["s2"], "sheets": b["n"], "len0": round(b["len0"]), "len1": round(b["len1"]),
                  "cut": b["cut"], "spm": b["spm"], "load": b["load"],
                  "t0": fmt(dt.datetime(1970, 1, 1) + dt.timedelta(seconds=b["t0"])), "t1": fmt(dt.datetime(1970, 1, 1) + dt.timedelta(seconds=b["t1"]))}
                 for i, b in enumerate(tr["boxes"])]
        return {"coil": coil, "day": day, "info": info[0] if info else None, "sheets": sheets, "boxes": boxes,
                "defects": defects, "plates": plates, "live": tr["live"], "total": round(tr["L"][-1]) if tr["L"] else 0,
                "camOffset": CAM_OFFSET, "profiles": sum(s["prof"] for s in sheets)}
    try:
        return _j(cached(f"map:{coil}:{date}", 4, f))
    except Exception as e:  # noqa: BLE001
        return _j({"error": str(e)[:160]}, 503)


def surface(coil: str, sheet: int, date: str | None = None):
    """판 1장의 실측 표면: 길이 방향 구간 × 폭 64칸, 높이 px(위로 솟으면 +). 구간마다 단면들의 중앙값.
    rows[0] = 판 앞 끝(먼저 카메라를 지난 쪽), 열 0 = 카메라 화면 왼쪽 가장자리."""
    def f():
        tr = coil_track(coil, date)
        if not tr:
            return {"error": "이 코일의 기록이 없습니다"}
        s = next((x for x in tr["sheets"] if x["i"] == sheet), None)
        if not s:
            return {"error": "그 판이 없습니다"}
        a, b = s["len0"], s["len1"]
        rows = [(ln, h) for ln, h, ts in _prof_rows(tr) if a <= ln <= b]
        # 구간 수: 약 50mm 간격, 단 단면 수보다 많으면 빈 구간이 생기므로 단면 수까지만(최소 6)
        nb = max(6, min(60, int(round((b - a) / 50)) or 8, len(rows) or 6))
        bins = [[] for _ in range(nb)]
        for ln, h in rows:
            k = min(nb - 1, int((ln - a) / max(1.0, b - a) * nb))
            bins[k].append(h)
        grid, have = [], []
        for bb in bins:
            if bb:
                grid.append([round(_med([h[j] for h in bb]), 2) for j in range(LP.N)])
                have.append(len(bb))
            else:
                grid.append(None)
                have.append(0)
        if not any(have):
            f0 = PROF.first()
            return {"sheet": sheet, "len0": round(a), "len1": round(b), "cut": s["cut"], "rows": [], "n": 0,
                    "at": fmt(dt.datetime(1970, 1, 1) + dt.timedelta(seconds=s["t"])),
                    "profStart": fmt(dt.datetime(1970, 1, 1) + dt.timedelta(seconds=f0)) if f0 else None}
        # 빈 구간은 앞뒤 구간으로 채움(채운 칸은 have=0으로 표시)
        idx = [i for i, g in enumerate(grid) if g is not None]
        for i, g in enumerate(grid):
            if g is None:
                lo = max((k for k in idx if k < i), default=None)
                hi = min((k for k in idx if k > i), default=None)
                if lo is not None and hi is not None:
                    w = (i - lo) / (hi - lo)
                    grid[i] = [round(x + (y - x) * w, 2) for x, y in zip(grid[lo], grid[hi])]
                else:
                    grid[i] = list(grid[lo if lo is not None else hi])
        mx = max(((v, i, j) for i, r in enumerate(grid) for j, v in enumerate(r)), key=lambda z: abs(z[0]))
        wd = None
        info = db.q(f"SELECT specification s FROM erp_data WHERE product_name={lit(coil)} ORDER BY id DESC LIMIT 1")
        m = re.match(r"^([\d.]+)X(\d+)", str((info[0] if info else {}).get("s") or "").upper().replace(" ", ""))
        if m:
            wd = int(m.group(2))
            if wd < 20:          # 규격의 폭이 피트(3·4·5 = 914·1219·1524mm)로 적힌 경우
                wd = round(wd * 304.8)
        return {"sheet": sheet, "len0": round(a), "len1": round(b), "cut": s["cut"], "box": s["box"], "partial": bool(s.get("partial")),
                "wd": wd, "rows": grid, "have": have, "n": len(rows),
                "max": {"v": mx[0], "li": mx[1], "wi": mx[2]}, "N": LP.N}
    return cached(f"surf:{coil}:{sheet}:{date}", 3, f)


@app.get("/api/surface")
def api_surface(coil: str, sheet: int, date: str | None = None):
    try:
        return _j(surface(coil, sheet, date))
    except Exception as e:  # noqa: BLE001
        return _j({"error": str(e)[:160]}, 503)


# ── 판 모양(위에서 본 판) — 2026-12-10 작업자용 ──
# 높이 단위: 보정 전에는 px(레이저 선이 화면에서 움직인 칸 수). OHS_PX_MM(1px = ? mm)을 넣으면 mm로 표시.
# 단계: 평평 / 조금 / 주의 / 많이 / 불량(마지막 값 이상). 판 양쪽 끝 EDGE_TRIM칸(≈15mm씩)은 레이저가 끊겨 튀므로 뺌.
def _flist(name, dflt):
    try:
        v = [float(x) for x in str(_env(name, dflt) or dflt).split(",") if x.strip()]
        return v if len(v) == 4 else [float(x) for x in dflt.split(",")]
    except Exception:  # noqa: BLE001
        return [float(x) for x in dflt.split(",")]


PX_MM = float(_env("OHS_PX_MM", "0") or 0)
LV_PX = _flist("OHS_FLAT_LV_PX", "0.6,1.0,1.5,2.5")
LV_MM = _flist("OHS_FLAT_LV_MM", "0.4,0.8,1.1,1.5")
EDGE_TRIM = max(0, min(8, int(_env("OHS_EDGE_TRIM", "2") or 2)))
SIDE0 = _env("OHS_SIDE0", "작업자 쪽") or "작업자 쪽"   # 카메라 화면 왼쪽(폭 0) 가장자리 이름 — 현장에서 확인 필요
SIDE1 = _env("OHS_SIDE1", "카메라 쪽") or "카메라 쪽"
LV_NAME = ["평평", "조금", "주의", "많이", "불량"]


def _lv(v, cuts):
    a, k = abs(v), 0
    while k < 4 and a >= cuts[k]:
        k += 1
    return k


def _peaks(line, thr):
    """길이 방향 선에서 기준(thr) 넘는 봉우리 개수(물결 개수)."""
    n, up = 0, False
    for v in line:
        if abs(v) >= thr and not up:
            n, up = n + 1, True
        elif abs(v) < thr * 0.6:
            up = False
    return n


def shape_of(coil: str, sheet: int, date: str | None = None):
    d = surface(coil, sheet, date)
    if not d or d.get("error") or not d.get("rows"):
        return d
    R, nb, n = d["rows"], len(d["rows"]), d.get("N", LP.N)
    k = PX_MM if PX_MM > 0 else 1.0
    unit, cuts = ("mm", LV_MM) if PX_MM > 0 else ("px", LV_PX)
    a, b = EDGE_TRIM, n - 1 - EDGE_TRIM
    # 폭 방향 3칸 중앙값(점 하나 튐 제거) + 단위 변환, 양 끝 EDGE_TRIM칸은 None
    G = []
    for r in R:
        G.append([round(_med(r[j - 1:j + 2]) * k, 2) if a <= j <= b and 0 < j < n - 1 else None for j in range(n)])
    best = (0.0, 0, a)
    for i, r in enumerate(G):
        for j, v in enumerate(r):
            if v is not None and abs(v) > abs(best[0]):
                best = (v, i, j)
    v, li, wi = best
    def _amax(v):
        v = [x for x in v if x is not None]
        return round(max(v, key=abs), 2) if v else 0.0
    edge0 = [_amax(r[a:a + 4]) for r in G]          # 가장자리 4칸(≈60mm) 중 가장 큰 값
    edge1 = [_amax(r[b - 3:b + 1]) for r in G]
    mid = [round(_med([x for x in r[n // 2 - 8:n // 2 + 8] if x is not None]), 2) for r in G]
    # 화면용 폭 묶음(20칸, 칸마다 절댓값 최대의 부호 있는 값)
    NG_ = 20
    span = b - a + 1
    grid = []
    for r in G:
        row = []
        for g in range(NG_):
            seg = [x for x in r[a + g * span // NG_:a + (g + 1) * span // NG_] if x is not None]
            row.append(max(seg, key=abs) if seg else 0.0)
        grid.append(row)
    zone = 0 if wi < n * 0.25 else 2 if wi > n * 0.75 else 1
    where = [SIDE0 + " 가장자리", "가운데", SIDE1 + " 가장자리"][zone]
    thr = cuts[1]
    if zone == 1:
        shape = "가운데 볼록" if v >= 0 else "가운데 꺼짐"
    else:
        line = edge0 if zone == 0 else edge1
        other = edge1 if zone == 0 else edge0
        pk = _peaks(line, thr)
        both = max((abs(x) for x in other), default=0) >= cuts[2]
        shape = ("양쪽 가장자리 물결" if both else "가장자리 물결") if pk >= 2 else ("가장자리 솟음" if v >= 0 else "가장자리 처짐")
    L = (d.get("len1") or 0) - (d.get("len0") or 0) or d.get("cut") or 0
    lvl = _lv(v, cuts)
    return {"sheet": d["sheet"], "box": d.get("box"), "cut": d.get("cut"), "len": round(L), "partial": d.get("partial"), "wd": d.get("wd"),
            "n": d.get("n"), "have": d.get("have"), "unit": unit, "levels": cuts, "levelNames": LV_NAME, "sides": [SIDE0, SIDE1],
            "grid": grid, "edge0": edge0, "edge1": edge1, "mid": mid, "cross": G[li],
            "max": {"v": v, "li": li, "wi": wi, "fromFront": round((li + 0.5) / nb * L), "zone": zone, "where": where,
                    "level": lvl, "levelName": LV_NAME[lvl], "peaks": _peaks(edge0 if zone == 0 else edge1 if zone == 2 else mid, thr)},
            "shape": shape, "calibrated": PX_MM > 0}


@app.get("/api/shape")
def api_shape(coil: str, sheet: int, date: str | None = None):
    try:
        return _j(shape_of(coil, sheet, date))
    except Exception as e:  # noqa: BLE001
        return _j({"error": str(e)[:160]}, 503)


# ── 현장 확인(AI 판정이 맞는지 사람이 누른 결과) — 개발 PC 로컬 SQLite, 한줌 DB에는 쓰지 않음 ──
_verify_lock = threading.RLock()   # _vdb()가 같은 잠금을 다시 잡으므로 재진입 가능해야 함
_VERIFY = {"db": None}
VERDICTS = {"ng": "진짜 불량", "ok": "정상(AI 틀림)", "skip": "넘김"}


def _vdb():
    import sqlite3
    with _verify_lock:
        if _VERIFY["db"] is None:
            (BASE / "data").mkdir(exist_ok=True)
            c = sqlite3.connect(str(BASE / "data" / "verify.sqlite"), check_same_thread=False)
            c.execute("CREATE TABLE IF NOT EXISTS verify(id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT, coil TEXT, sheet INTEGER, "
                      "plate_seq TEXT, db_id INTEGER, ai_judge TEXT, ai_feature TEXT, verdict TEXT, src TEXT, note TEXT)")
            c.commit()
            _VERIFY["db"] = c
        return _VERIFY["db"]


@app.post("/api/verify")
async def api_verify(request: Request):
    try:
        b = await request.json()
    except Exception:  # noqa: BLE001
        return _j({"error": "bad json"}, 400)
    v = str(b.get("verdict") or "")
    if v not in VERDICTS:
        return _j({"error": "verdict"}, 400)
    def num(x):
        try:
            return int(x)
        except Exception:  # noqa: BLE001
            return None
    row = (now_kst().strftime("%Y-%m-%d %H:%M:%S"), str(b.get("coil") or "")[:40], num(b.get("sheet")), str(b.get("plate") or "")[:40],
           num(b.get("dbId")), str(b.get("aiJudge") or "")[:20], str(b.get("aiFeature") or "")[:40], v, str(b.get("src") or "")[:20],
           str(b.get("note") or "")[:200])
    with _verify_lock:
        c = _vdb()
        cur = c.execute("INSERT INTO verify(at,coil,sheet,plate_seq,db_id,ai_judge,ai_feature,verdict,src,note) VALUES(?,?,?,?,?,?,?,?,?,?)", row)
        c.commit()
    return _j({"ok": True, "id": cur.lastrowid})


@app.get("/api/verify/list")
def api_verify_list(coil: str):
    with _verify_lock:
        rows = _vdb().execute("SELECT id,at,coil,sheet,plate_seq,db_id,ai_judge,ai_feature,verdict,src,note FROM verify WHERE coil=? ORDER BY id",
                              (coil[:40],)).fetchall()
    keys = ["id", "at", "coil", "sheet", "plate", "dbId", "aiJudge", "aiFeature", "verdict", "src", "note"]
    return _j({"rows": [dict(zip(keys, r)) for r in rows]})


@app.get("/api/coils")
def api_coils(date: str | None = None):
    """그날 평탄도 판정이 있는 코일 목록(지난 작업 보기용)."""
    day = _day(date)
    def f():
        d0, d1 = day + " 00:00:00", _next_day(day) + " 00:00:00"
        rows = db.q("SELECT coil_id c, DATE_FORMAT(MIN(captured_at),'%H:%i') a, DATE_FORMAT(MAX(captured_at),'%H:%i') b, COUNT(*) n, "
                    "SUM(final_judge='NG') ng, SUM(final_judge='OBSTRUCTION') ob FROM flatness_plate "
                    f"WHERE captured_at>={lit(d0)} AND captured_at<{lit(d1)} AND coil_id<>'' AND LENGTH(coil_id)>=5 AND coil_id NOT REGEXP '^0+$' GROUP BY coil_id ORDER BY MIN(captured_at)")
        out = []
        for r in rows:
            info = db.q(f"SELECT company_name c, specification s FROM erp_data WHERE product_name={lit(r['c'])} ORDER BY id DESC LIMIT 1")
            i = info[0] if info else {}
            out.append({"coil": r["c"], "from": r["a"], "to": r["b"], "plates": int(_num(r.get("n")) or 0), "ng": int(_num(r.get("ng")) or 0),
                        "obs": int(_num(r.get("ob")) or 0), "company": i.get("c"), "spec": i.get("s")})
        return {"day": day, "coils": out}
    try:
        return _j(cached(f"coils:{day}", 20, f))
    except Exception as e:  # noqa: BLE001
        return _j({"error": str(e)[:160]}, 503)


@app.get("/api/plateinfo")
def api_plateinfo(id: int):
    """평탄도 판정 1건 상세: 항목 값·기준, 판정 그림(검출 id), 녹화 영상 위치."""
    def f():
        r = db.q("SELECT id,DATE_FORMAT(captured_at,'%Y-%m-%d %H:%i:%s') t,coil_id coil,plate_seq s,box_idx b,segment_id seg,video_start_ms vs,"
                 "worst_feature w,worst_x wx,jump_value jump,local_dev_value local_dev,resid_value resid,bow_value bow,gap_value gap,"
                 f"edge_dev_value edge_dev,feature_thresholds th,final_judge j,rule_judge rj,model_judge mj,obstruction_reason o,profile_count pc FROM flatness_plate WHERE id={int(id)}")
        if not r:
            return {"error": "없음"}
        p = r[0]
        try:
            th = json.loads(p.get("th") or "{}")
        except Exception:  # noqa: BLE001
            th = {}
        feats = []
        for k in ("jump", "local_dev", "resid", "bow", "gap", "edge_dev"):
            v = _num(p.get(k))
            feats.append({"k": k, "v": v, "th": _num(th.get(k))})
        t = p["t"]
        a = fmt(parse(t) - dt.timedelta(seconds=8))
        b = fmt(parse(t) + dt.timedelta(seconds=8))
        det = db.q("SELECT id FROM detection_alert WHERE camera_id=2 AND coil_id=" + lit(p["coil"]) +
                   f" AND captured_at BETWEEN {lit(a)} AND {lit(b)} ORDER BY ABS(TIMESTAMPDIFF(SECOND,captured_at,{lit(t)})) LIMIT 1")
        vid = None
        if p.get("seg"):
            sg = db.q("SELECT segment_id seg, DATE_FORMAT(started_at,'%H:%i:%s') st, DATE_FORMAT(ended_at,'%H:%i:%s') en, files "
                      f"FROM recording_segment WHERE segment_id={lit(p['seg'])} LIMIT 1")
            if sg:
                try:
                    files = json.loads(sg[0].get("files") or "[]")
                except Exception:  # noqa: BLE001
                    files = []
                fcam = next((x for x in files if x.get("camera") == 2), files[0] if files else None)
                if fcam:
                    vid = {"seg": sg[0]["seg"], "file": fcam.get("name"), "st": sg[0].get("st"), "en": sg[0].get("en"),
                           "sec": max(0, int((_num(p.get("vs")) or 0) / 1000) - 5)}
        return {"id": p["id"], "t": t, "coil": p["coil"], "plate": p.get("s"), "box": p.get("b"), "judge": p.get("j"), "rule": p.get("rj"),
                "model": p.get("mj"), "worst": p.get("w"), "worstX": _num(p.get("wx")), "obstruction": p.get("o"), "profiles": p.get("pc"),
                "features": feats, "det": det[0]["id"] if det else None, "video": vid}
    try:
        return _j(cached(f"plateinfo:{id}", 30, f))
    except Exception as e:  # noqa: BLE001
        return _j({"error": str(e)[:160]}, 503)


@app.get("/api/verify/today")
def api_verify_today():
    day = now_kst().strftime("%Y-%m-%d")
    with _verify_lock:
        rows = _vdb().execute("SELECT verdict, COUNT(*) FROM verify WHERE at LIKE ? GROUP BY verdict", (day + "%",)).fetchall()
    return _j({"day": day, "count": {k: n for k, n in rows}})


@app.get("/api/live/profile")
def api_live_profile():
    sp = _PROF["sampler"]
    p = sp.last if sp else None
    age = round(time.time() + 9 * 3600 - p["ts"], 1) if p else None
    n = PROF.count()
    return _j({"profile": p, "age": age, "stat": sp.stat if sp else {"running": False}, "stored": n[0] if n else 0, "N": LP.N})


# ───────────────────────── 절단 판 입체(새 서비스, 2026-12-11) — levcut.py ─────────────────────────
# 실제로 잘린 판 1장마다 레이저 실측 표면. 기존 화면·API는 그대로 두고 /flat-cut, /api/cut/* 만 추가.
import levcut as LC  # noqa: E402

LC.register(app, {"db": db, "lit": lit, "fmt": fmt, "parse": parse, "esec": esec, "now_kst": now_kst, "cached": cached,
                  "prof": PROF, "N": LP.N, "env": _env, "line_state": line_state, "json": _j, "safe_day": _day,
                  "static": STATIC, "sampler": lambda: _PROF["sampler"]})

# ───────────────────────── 레벨링 불량 실시간(현장 태블릿, 새 서비스 2026-12-11) — levdefect.py ─────────────────────────
# 절단 판 입체(levcut) 계산 결과를 읽기만 함. /flat-defect, /api/defect/* 만 추가.
import levdefect as LD  # noqa: E402

LD.register(app, {"fmt": fmt, "now_kst": now_kst, "cached": cached, "env": _env, "line_state": line_state, "json": _j,
                  "safe_day": _day, "static": STATIC})


# ───────────────────────── 레벨링 불량 모니터링(현장 상용, 2026-12-14) ─────────────────────────
# 탭 ① 판 상태(= /flat-defect 와 같은 /api/defect/* 사용) · 탭 ② 불량 원본 영상(녹화 영상 + 판정 그림). 화면 파일만 추가, 기존 화면·API 변경 없음.
@app.get("/defect-monitor")
def page_defect_monitor():
    """레벨링 불량 모니터링 — 큰 글자 2탭(판 상태 / 불량 원본 영상) (2026-12-14)."""
    return FileResponse(str(STATIC / "defect-monitor.html"), media_type="text/html", headers=NOCACHE)


# ───────────────────────── 판 입체 등고선(2026-12-20) ─────────────────────────
# 판 1장이 왼쪽(레벨러)→오른쪽(적재)으로 레이저를 지나며 측정되는 모습을 입체 등고선으로. 날짜·코일·판 선택.
# 데이터는 기존 /api/cut/coils·sheets·surface·now(levcut)를 읽기만 함. 화면 파일만 추가.
@app.get("/flat-scan")
def page_flat_scan():
    """판 입체 등고선 — 레이저 실측 판을 왼쪽→오른쪽 측정 애니메이션으로 (2026-12-20)."""
    return FileResponse(str(STATIC / "flat-scan.html"), media_type="text/html", headers=NOCACHE)


# 트래픽 줄인 판 입체 API(2026-12-20) — /flat-scan 전용. levcut 계산을 그대로 읽어서 작게 줄여 보냄(levcut 수정 없음).
# · 높이 격자: 소수 JSON(판 1장 약 25KB) → 0.02px 단위 1바이트 정수 base64 + gzip(약 3KB)
# · 지난 날짜는 브라우저 캐시 6시간(12/20 7일→6시간: 계산을 고치면 그날 안에 화면에 반영), 오늘·진행 중은 캐시 안 함
# · now 는 꼭 필요한 값만(코일·작업 중·마지막 판 번호)
import base64 as _b64  # noqa: E402
import gzip as _gz  # noqa: E402

_SCAN_Q = 0.02  # 높이 1단위 = 0.02px (±2.54px까지, 그 위는 2.54로 — 색은 2.5px 이상 같은 색)


def _scan_call(path, **kw):
    for r in app.routes:
        if getattr(r, "path", None) == path:
            resp = r.endpoint(**kw)
            return json.loads(resp.body), resp.status_code
    return {"error": "no route"}, 500


def _scan_send(request: Request, obj, status=200, day=None, live=0):
    raw = json.dumps(obj, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    past = bool(day) and not live and status == 200 and not obj.get("error") and day < now_kst().strftime("%Y-%m-%d")
    h = {"Cache-Control": "private, max-age=21600" if past else "no-store", "Vary": "Accept-Encoding",
         "X-Raw-Bytes": str(len(raw))}
    if "gzip" in (request.headers.get("accept-encoding") or "") and len(raw) > 600:
        raw = _gz.compress(raw, 6)
        h["Content-Encoding"] = "gzip"
    return Response(content=raw, status_code=status, media_type="application/json", headers=h)


_MM_PX = float(os.environ.get("OHS_LASER_MM_PX", "1.70"))   # 12/23 실측: 녹색 벨트 1,300mm = 레이저 선 764px
_EDGE_MISS_MM = float(os.environ.get("OHS_EDGE_MISS_MM", "30"))  # 12/24: 20→30(읽기 간격 4px=7mm라 다 읽은 판도 21mm로 나옴). 한쪽 옆 끝을 이만큼 넘게 못 읽으면 '옆 끝 측정 안 됨'
_FILTER_MAX_PX = float(os.environ.get("OHS_FILTER_MAX_PX", "10"))
_EDGE_ZONE = int(os.environ.get("OHS_FILTER_EDGE_CELLS", "8"))  # 판 옆 끝 칸 수(64칸 중, 약 15cm)


def _scan_filter(o, rows, mrow, hv, N, nb, L):
    """가짜 값 거르기(2026-12-20 사용자 요청: 이물질·반사).
    ① 단면 1개에서만 보이는 튐: 주변(±3칸) 실제 단면 중 같은 쪽으로 60% 넘게 나온 단면이 2개 미만
    ② 판 끝 튐: 바깥 3칸이 바로 안쪽보다 1.0px 넘게 튐(판 끝 넘겨 잡음·반사)
    ③ 말이 안 되는 크기: 4px 넘음
    12/23 고침(판 끝까지 읽게 된 뒤 실제 판 옆 끝 웨이브 +5.6px가 ③으로 지워짐): ②·③도 ①과 같은 기준(±3칸 안 자기 포함 단면 2개 이상)에서
    같은 쪽으로 보이면 진짜 모양으로 보고 남김. 판 옆 끝 8칸(약 15cm)은 앞뒤 가까운 실제 단면 4개(60cm 안) 중
    1개 이상이 같은 쪽 절반 넘게 나와도 남김(단면 간격 약 25cm라 ±3칸에 이웃이 거의 없음). 다만 10px 넘으면 무조건 거름(OHS_FILTER_MAX_PX).
    걸러낸 칸은 같은 줄의 가까운 정상 칸 값으로 바꾸고 목록(o['filtered'])에 남김."""
    lv1 = (o.get("levels") or [0.6, 1.0])[1]
    sides = o.get("sides") or ["작업자 쪽", "카메라 쪽"]
    fake = {}
    reals = [q for q in range(nb) if q < len(hv) and hv[q] and mrow[q] and rows[q]]
    for k in range(nb):
        if not mrow[k]:
            continue
        r = rows[k]
        for j, v in enumerate(r):
            if v is None or abs(v) < lv1:
                continue
            why = None
            sup = sum(1 for q in range(max(0, k - 3), min(nb, k + 4))
                      if q < len(hv) and hv[q] and rows[q] and rows[q][j] is not None and rows[q][j] * v > 0 and abs(rows[q][j]) >= 0.6 * abs(v))
            # 12/23: 단면 간격(약 25cm)이 ±3칸(±15cm)보다 넓어 이웃 단면이 거의 안 잡힘 → 앞뒤 가까운 실제 단면 2개씩(60cm 안)도 봄
            near = [q for q in reals if q != k and abs(q - k) * L / nb <= 600]
            near = sorted(near, key=lambda q: abs(q - k))[:4]
            sup2 = 1 + sum(1 for q in near if rows[q][j] is not None and rows[q][j] * v > 0 and abs(rows[q][j]) >= 0.5 * abs(v))
            edge = j < _EDGE_ZONE or j >= N - _EDGE_ZONE
            if abs(v) > _FILTER_MAX_PX:
                why = "말이 안 되는 크기"
            elif sup >= 2 or (edge and sup2 >= 2):
                why = None          # 여러 단면에서 같은 쪽 → 진짜 모양(판 끝 웨이브 포함)
            elif abs(v) > 4.0:
                why = "말이 안 되는 크기"
            elif (j <= 2 and abs(v - r[3]) > 1.0) or (j >= N - 3 and abs(v - r[N - 4]) > 1.0):
                why = "판 끝 튐"
            else:
                why = "단면 1개에서만"
            if why:
                fake[(k, j)] = (v, why)
    for (k, j) in fake:
        r = rows[k]
        good = [q for q in range(N) if (k, q) not in fake and r[q] is not None]
        if good:
            q = min(good, key=lambda q: abs(q - j))
            r[j] = r[q]
    spots = {}
    for (k, j), (v, why) in fake.items():
        zone = 0 if j < N * 0.25 else 2 if j > N * 0.75 else 1
        key = (zone, why)
        sp = spots.setdefault(key, {"k0": k, "k1": k, "v": v, "why": why, "where": [sides[0] + " 가장자리", "가운데", sides[1] + " 가장자리"][zone], "cells": 0})
        sp["k0"], sp["k1"], sp["cells"] = min(sp["k0"], k), max(sp["k1"], k), sp["cells"] + 1
        if abs(v) > abs(sp["v"]):
            sp["v"] = v
    out = []
    for sp in sorted(spots.values(), key=lambda x: -abs(x["v"])):
        out.append({"f0": round(sp["k0"] / nb * L), "f1": round((sp["k1"] + 1) / nb * L), "v": round(sp["v"], 2),
                    "why": sp["why"], "where": sp["where"], "cells": sp["cells"]})
    o["filtered"] = out[:6]
    # 걸러낸 칸이 봉우리였던 구역은 뺌
    o["regions"] = [r for r in (o.get("regions") or []) if (r.get("k"), r.get("j")) not in fake]


def _scan_trust(o):
    """측정한 곳만 높이로 보여 주기(2026-12-20, 판 60 확인 후).
    levcut 은 레이저 단면이 없는 앞뒤 끝(filled=2)을 가장 가까운 단면으로 채움 → 단면 7개뿐인 판에서
    앞 875mm 가 통째로 +2.1px 로 보이는 일이 생김. 여기서는 그 줄을 '측정 없음'(None)으로 바꾸고,
    가장 큰 곳·구역을 측정한 줄 안에서 다시 고르고, 단면이 적으면 '측정 부족'으로 표시."""
    rows, fl, hv = o.get("rows"), o.get("filled") or [], o.get("have") or []
    if not isinstance(rows, list):
        return
    nb, N, L = len(rows), o.get("N") or 64, o.get("cut") or 2438
    mrow = [bool(rows[k]) and not (k < len(fl) and fl[k] == 2) for k in range(nb)]   # 측정(또는 단면 사이 이음) 줄
    _scan_filter(o, rows, mrow, hv, N, nb, L)
    # 12/20 검증(판정 자체 점검): ① 판 양 끝 EDGE_TRIM칸은 레이저 끝·판 모서리 흔들림이라 뺌(AU01729A 주의 이상 53판 중 51판이
    # 카메라 쪽 끝 칸) ② 단면이 실제로 있는 줄(filled=0)에서만 가장 큰 곳을 고름 — 이음·멈춤 보정 줄은 예측값(판 15: 1.56→0.75)
    def _f(k):
        return int(fl[k]) if k < len(fl) and str(fl[k]).isdigit() else 0
    real = [k for k in range(nb) if mrow[k] and _f(k) == 0]
    use = real or [k for k in range(nb) if mrow[k]]
    a0, a1 = EDGE_TRIM, N - EDGE_TRIM
    best = None
    for k in use:
        for j, v in enumerate(rows[k]):
            if a0 <= j < a1 and v is not None and (best is None or abs(v) > abs(best[0])):
                best = (v, k, j)
    # ③ 레이저 선 계단: 폭 방향 이웃 칸이 0.8px 넘게 뛰는 줄이 많으면 선 읽기 오류(QJ3CXA 판 2~70의 '가운데 -3px').
    #    정상 판은 이웃 칸 차가 0.5px 안(12/20 표본 8판), 1.5mm 판이 폭 20mm 안에서 그렇게 꺾일 수 없음.
    jumps = 0
    for k in real:
        v = rows[k][a0:a1]
        if v and all(x is not None for x in v) and max(abs(v[q + 1] - v[q]) for q in range(len(v) - 1)) > 0.8:
            jumps += 1
    sides = o.get("sides") or ["작업자 쪽", "카메라 쪽"]
    lv = (o.get("levels") or [0.6, 1.0, 1.5, 2.5])
    if best:
        v, k, j = best
        zone = 0 if j < N * 0.25 else 2 if j > N * 0.75 else 1
        lvl = sum(1 for t in lv if abs(v) >= t)
        names = o.get("levelNames") or []
        nprof = sum(1 for q in range(max(0, k - 1), min(len(hv), k + 2)) if hv[q])
        o["max"] = {"v": round(v, 2), "li": k, "wi": j, "fromFront": round((k + 0.5) / nb * L), "level": lvl,
                    "levelName": names[lvl] if lvl < len(names) else None, "zone": zone,
                    "where": [sides[0] + " 가장자리", "가운데", sides[1] + " 가장자리"][zone], "nProf": nprof}
    else:
        o["max"] = {"v": None}
    keep = []
    for r in o.get("regions") or []:
        k0 = max(r.get("k0", 0), next((k for k in range(nb) if mrow[k]), nb))
        k1 = min(r.get("k1", nb - 1), max((k for k in range(nb) if mrow[k]), default=-1))
        if k1 < k0:
            continue
        r["k0"], r["k1"] = k0, k1
        r["f0"], r["f1"] = round(k0 / nb * L), round((k1 + 1) / nb * L)
        r["nProf"] = sum(1 for q in range(k0, min(len(hv), k1 + 1)) if hv[q])
        keep.append(r)
    o["regions"] = keep
    meas = [k for k in range(nb) if mrow[k]]
    o["measured"] = [round(meas[0] / nb * L), round((meas[-1] + 1) / nb * L)] if meas else None
    n, cov = o.get("n") or 0, o.get("cov") or 0
    o["trust"] = "none" if not meas else ("low" if n < 10 or cov < 0.3 or not real else "ok")
    o["edgeTrim"] = EDGE_TRIM
    if o.get("warm"):      # 코일 앞부분: 비교 기준이 아직 없음 → 휨 값을 말하지 않음(12/28)
        o["trust"], o["max"], o["regions"] = "none", {"v": None}, []
        o["cause"] = {"k": "base", "label": "기준 잡는 중", "text": "코일을 막 시작해 비교할 기준이 아직 없습니다. 판이 몇 장 더 지나가면 앞 판까지 함께 나옵니다."}
    # 12/23 사용자 확인(G26L170025B 판 전부 옆 끝 웨이브인데 대부분 '괜찮음'): 레이저가 판 옆 끝까지 못 읽으면
    # 옆 끝은 측정 안 된 것 → '괜찮음'이 아니라 '옆 끝 측정 안 됨'. 판 폭(mm) ÷ _MM_PX 와 읽힌 폭(wpx)을 비교.
    wpx, wd = o.get("wpx"), o.get("wd") or 0
    if wpx and wd and _MM_PX > 0:
        miss = (wd - wpx * _MM_PX) / 2
        if miss > _EDGE_MISS_MM:
            o["edgeMiss"] = {"mm": round(miss), "readMm": round(wpx * _MM_PX)}
    elif wd:
        o["edgeMiss"] = {"mm": None, "readMm": None}    # 읽힌 폭 기록 없음(옛 계산) → 옆 끝 확인 못 함
    if real and jumps >= 3 and jumps >= 0.2 * len(real):
        o["trust"] = "low" if o["trust"] == "ok" else o["trust"]
        o["stepErr"] = {"rows": jumps, "of": len(real)}
        o["cause"] = {"k": "step", "label": "레이저 선 계단(측정 오류 의심)",
                      "text": f"단면 {len(real)}줄 중 {jumps}줄에서 레이저 선 높이가 계단처럼 튐 — 판 실제 모양이 아닐 가능성이 큼(반사·선 끊김). 판정에서 뺍니다."}


_CAUSE = {}


def _scan_cause(o, coil, date, sheet, live):
    """측정이 빈 까닭을 현장에서 조치할 수 있게 구분(2026-12-20 사용자 요청).
    판이 레이저 아래를 지난 시간(앞 판 절단 − 8초 ~ 이 판 절단)에서
    ① 레이저 선을 못 찾은 그림(data/miss, 3일 보관) 또는 한줌 '가림 의심' 기록 → 반사·가림
    ② 한줌 녹화가 유휴(IDLE) → 한줌 검사 꺼짐(PAD 박스 시작 확인)
    ③ 그 밖 → 카메라 그림을 못 받음"""
    if o.get("trust") == "ok" or o.get("stepErr") or o.get("warm"):   # 계단 오류는 _scan_trust가 이미 까닭을 적음
        return
    key = (coil, date, sheet)
    if key in _CAUSE:
        o["cause"] = _CAUSE[key]
        return
    try:
        sh, _ = _scan_call("/api/cut/sheets", coil=coil, date=date, live=live)
        S = sh.get("sheets") or []
        idx = next((q for q, x in enumerate(S) if x.get("i") == sheet), None)
        if idx is None or not S[idx].get("t"):
            return
        t1 = parse(S[idx]["t"])
        t0 = parse(S[idx - 1]["t"]) if idx > 0 and S[idx - 1].get("t") else t1 - dt.timedelta(seconds=15)
        t0 -= dt.timedelta(seconds=8)
        miss = 0
        try:
            d = BASE / "data" / "miss" / t0.strftime("%Y-%m-%d")
            a, b = t0.strftime("%H%M%S"), t1.strftime("%H%M%S")
            if d.is_dir():
                miss = sum(1 for f in os.listdir(d) if a <= f[:6] <= b)
        except Exception:  # noqa: BLE001
            pass
        mid = t0 + (t1 - t0) / 2
        # (Supabase 경유 조회일 때 방화벽이 'OR … IS NULL' 같은 문장을 막아서 단순하게 묻고 여기서 고름)
        seg = db.q("SELECT kind,started_at,ended_at FROM recording_segment WHERE started_at BETWEEN " +
                   lit(fmt(mid - dt.timedelta(hours=12))) + " AND " + lit(fmt(mid)))
        kind = None
        for r in sorted(seg or [], key=lambda r: str(r.get("started_at"))):
            e = r.get("ended_at")
            if e is None or parse(str(e)) >= mid:
                kind = r.get("kind")
        ob = db.q("SELECT SUM(final_judge='OBSTRUCTION') ob, COUNT(*) n FROM flatness_plate WHERE captured_at BETWEEN " +
                  lit(fmt(t0)) + " AND " + lit(fmt(t1 + dt.timedelta(seconds=40))))
        obn = int((ob[0].get("ob") or 0)) if ob else 0
        if miss > 0 or obn > 0:
            why = ", ".join(x for x in ((f"선 못 찾은 그림 {miss}장" if miss else ""), (f"한줌 가림 의심 {obn}건" if obn else "")) if x)
            c = {"k": "glare", "label": "반사·가림 확인", "text": f"레이저 선이 끊겨 보였습니다({why}) — 조명 반사·이물질·레이저 창 오염 확인"}
        elif kind == "IDLE":
            c = {"k": "idle", "label": "한줌 검사 꺼짐", "text": "한줌 장비가 '작업 아님(유휴)'이라 평탄도 검사가 멈춰 있었습니다 — PAD 박스 시작 확인"}
        else:
            c = {"k": "noframe", "label": "카메라 그림 없음", "text": "카메라 그림을 받지 못했습니다 — 개발 PC·한줌 AI 서버 연결 확인"}
        c["miss"], c["obstruct"], c["seg"] = miss, obn, kind
        o["cause"] = c
        if not live:
            _CAUSE[key] = c
    except Exception as e:  # noqa: BLE001
        o["cause"] = {"k": "unknown", "label": "원인 확인 중", "text": str(e)[:80]}


@app.get("/api/scan/now")
def api_scan_now(request: Request):
    o, st = _scan_call("/api/cut/now")
    keep = {k: o.get(k) for k in ("coil", "active", "day", "last", "lastAt", "error")}
    p = o.get("partial")
    keep["fed"] = p.get("fed") if p else None
    return _scan_send(request, keep, st)


@app.get("/api/scan/coils")
def api_scan_coils(request: Request, date: str | None = None):
    o, st = _scan_call("/api/cut/coils", date=date)
    # 고객사 이름은 보여 줌(12/20 사용자: 작업은 거래처·규격으로 고름). 개발 PC 화면은 접속 코드 뒤에 있음
    return _scan_send(request, o, st, day=o.get("day") or date)


@app.get("/api/scan/sheets")
def api_scan_sheets(request: Request, coil: str, date: str | None = None, live: int = 0):
    o, st = _scan_call("/api/cut/sheets", coil=coil, date=date, live=live)
    o["sheets"] = [{k: s.get(k) for k in ("i", "box", "cut", "partial", "hmax", "t", "n", "cov")} for s in o.get("sheets") or []]
    return _scan_send(request, o, st, day=date, live=live)


@app.get("/api/scan/surface")
def api_scan_surface(request: Request, coil: str, sheet: int, date: str | None = None, live: int = 0):
    o, st = _scan_call("/api/cut/surface", coil=coil, sheet=sheet, date=date, live=live, raw=0)
    _scan_trust(o)
    _scan_cause(o, coil, date, sheet, live)
    _scan_pack(o)
    return _scan_send(request, o, st, day=date, live=live)


def _scan_pack(o):
    """판 표면 줄(rows)을 작게 줄여 담음(q·qs·qN), filled·have는 글자열로."""
    rows = o.pop("rows", None)
    if rows is not None:
        N = o.get("N") or (len(next((r for r in rows if r), [])) or 64)
        buf = bytearray()
        for r in rows:
            if not r:
                buf.extend(b"\x80" * N)  # -128 = 단면 없는 줄
                continue
            for v in r:
                q = 0 if v is None else int(round(v / _SCAN_Q))
                buf.append(max(-127, min(127, q)) & 0xFF)
        o["q"] = _b64.b64encode(bytes(buf)).decode("ascii")
        o["qs"] = _SCAN_Q
        o["qN"] = N
    for k in ("filled", "have"):
        if isinstance(o.get(k), list):
            o[k] = "".join(str(int(x or 0))[:1] for x in o[k])


@app.get("/api/scan/passing")
def api_scan_passing(request: Request, coil: str, date: str | None = None):
    """지금 레이저 밑을 지나는 판의 입체(판정 없음, levcut.passing). 그릴 것이 없으면 빈 답."""
    try:
        o = {k: v for k, v in (LC.passing(coil, _day(date) if date else now_kst().strftime("%Y-%m-%d")) or {}).items() if k != "_rows"}
        _scan_pack(o)
        return _scan_send(request, o)
    except Exception as e:  # noqa: BLE001
        return _scan_send(request, {"error": str(e)[:80]}, 503)


@app.get("/api/scan/shot")
def api_scan_shot(at: float, date: str | None = None):
    """판이 레이저를 지나갈 때 남겨 둔 사진(at = 그날 0시부터 초). 녹화가 끝나기 전에도 바로 보임(12/28)."""
    r = _store().shot(_day(date) if date else now_kst().strftime("%Y-%m-%d"), max(0.0, min(86400.0, at)))
    if not r:
        return Response(status_code=404, content=b"no shot", media_type="text/plain", headers={"Cache-Control": "no-store"})
    return Response(content=r[0], media_type="image/jpeg", headers={"Cache-Control": "private, max-age=3600", "X-Shot-At": "%.2f" % r[1]})


# 코일 전체 한눈에(2026-12-20 사용자: '적재 더미 옆모습' + '코일 한 장 지도')
# 판마다 길이 24칸 × 폭 8칸으로 줄인 높이(측정한 줄만, 이물질·반사 걸러낸 뒤) — 판 1장 192바이트.
# 500장 코일 전체 약 100KB → gzip 약 40KB, 지난 날짜는 브라우저 캐시 7일. 실시간은 새 판 1장만(a=b=판 번호).
_MAP = {}
_MAP_NL, _MAP_NW, _MAP_Q = 24, 8, 0.05
_MAP_LV = [None]


def _scan_mini(o):
    rows, fl = o.get("rows"), o.get("filled") or []
    if not isinstance(rows, list) or not rows:
        return None
    nb, N = len(rows), o.get("N") or 64
    out = bytearray()
    for a in range(_MAP_NL):
        k0, k1 = a * nb // _MAP_NL, max(a * nb // _MAP_NL + 1, (a + 1) * nb // _MAP_NL)
        rs = [rows[k] for k in range(k0, min(nb, k1)) if rows[k] and not (k < len(fl) and fl[k] == 2)]
        for b in range(_MAP_NW):
            c0, c1 = b * N // _MAP_NW, max(b * N // _MAP_NW + 1, (b + 1) * N // _MAP_NW)
            vals = [r[x] for r in rs for x in range(c0, min(N, c1)) if r[x] is not None]
            if not vals:
                out.append(0x80)
                continue
            v = max(vals, key=abs)
            out.append(max(-127, min(127, int(round(v / _MAP_Q)))) & 0xFF)
    return bytes(out)


def _map_ttl(hit):
    """판 계산 보관 시간(초). 막 자른 판(90초 안)은 뒤쪽이 아직 레이저를 지나는 중이라 3초, 그 뒤 10분 (2026-12-24)."""
    try:
        cut = parse(str(hit[1][3]))
        made = dt.datetime.utcfromtimestamp(hit[0] + 9 * 3600)
        return 3 if (made - cut.replace(tzinfo=None)).total_seconds() < 90 else 600
    except Exception:  # noqa: BLE001
        return 600


def _trial_cols(o):
    """시험 점수(12/25) 두 칸: 1=옆 끝 물결 · 2=가운데 솟음 · 0=괜찮음 · None=점수 없음, 그리고 가운데 값."""
    t = o.get("trial") or {}
    return {"edge": 1, "cen": 2, "": 0}.get(t.get("hit")), t.get("cen")


@app.get("/api/scan/coilmap")
def api_scan_coilmap(request: Request, coil: str, date: str | None = None, live: int = 0, a: int = 1, b: int = 9999):
    sh, st = _scan_call("/api/cut/sheets", coil=coil, date=date, live=live)
    if sh.get("error"):
        return _scan_send(request, sh, st)
    past = bool(date) and not live and date < now_kst().strftime("%Y-%m-%d")
    plates, buf = [], bytearray()
    for s in sh.get("sheets") or []:
        i = s.get("i")
        if s.get("partial") or i is None or i < a or i > b:
            continue
        key = (coil, date, i)
        hit = _MAP.get(key)
        # 12/28: 다시 계산해 이 판에 들어간 줄이 바뀌었으면 옛 값을 버림('많이 휨'인데 '0줄 읽음'으로 함께 나오던 것)
        sig = (s.get("n") or 0, s.get("hmax") or 0)
        if hit and live and time.time() - hit[0] > 3 and (hit[3][0] != sig[0] or abs(hit[3][1] - sig[1]) > 0.1):
            hit = None
        if not hit or time.time() - hit[0] > (21600 if past else _map_ttl(hit)):   # 지난 날도 6시간마다 다시 계산(계산을 고치면 반영)
            o, _ = _scan_call("/api/cut/surface", coil=coil, sheet=i, date=date, live=live, raw=0)
            if o.get("error"):
                continue
            _scan_trust(o)
            m = o.get("max") or {}
            _MAP_LV[0] = o.get("levels") or _MAP_LV[0]
            g = _scan_mini(o) or b"\x80" * (_MAP_NL * _MAP_NW)
            meas = o.get("measured")
            row = [i, s.get("box"), s.get("cut"), s.get("t"), m.get("v"), m.get("level") or 0,
                   {"ok": 2, "low": 1}.get(o.get("trust"), 0), len(o.get("filtered") or []),
                   round((meas[1] - meas[0]) / (o.get("cut") or 2438) * 100) if meas else 0, o.get("n") or 0,
                   1 if o.get("edgeMiss") else 0, 1 if o.get("stepErr") else 0, 1 if _from_rec(s.get("t")) else 0,
                   *_trial_cols(o), 1 if o.get("warm") else 0]
            hit = (time.time(), row, g, sig)
            _MAP[key] = hit
            if len(_MAP) > 20000:
                for k in list(_MAP)[:5000]:
                    _MAP.pop(k, None)
        plates.append(hit[1])
        buf.extend(hit[2])
    out = {"coil": coil, "day": date, "nl": _MAP_NL, "nw": _MAP_NW, "qs": _MAP_Q,
           "cols": ["i", "box", "cut", "t", "max", "lv", "trust", "filtered", "measPct", "n", "edge", "step", "rec", "tHit", "tCen", "warm"],
           "plates": plates, "g": _b64.b64encode(bytes(buf)).decode("ascii"), "levels": _MAP_LV[0],
           "sides": ["작업자 쪽", "카메라 쪽"], "total": sum(1 for s in sh.get("sheets") or [] if not s.get("partial"))}
    return _scan_send(request, out, st, day=date, live=live)


# 현장 태블릿(2026-12-20 사용자: 입체 판 + 지금 코일 정보 + 센서 켜짐 + 지난 작업 찾기) — /flat-now (기존 /flat-tablet 판 모양 화면과 별개)
# 한 번 묻는 값을 작게: 코일·장수·속도·센서 상태 약 0.5KB. 작업 중 3초, 쉴 때 30초, 화면 가려지면 멈춤(화면 쪽).
_SEG = {"at": 0, "v": None}
_SENS_PREV = {"ok": None, "miss": None, "at": 0, "rate": None}


def _hanjum_seg():
    if time.time() - _SEG["at"] < 15:
        return _SEG["v"]
    try:
        n = now_kst()
        r = db.q("SELECT kind,DATE_FORMAT(started_at,'%Y-%m-%d %H:%i:%s') a FROM recording_segment WHERE started_at>=" +
                 lit(fmt(n - dt.timedelta(hours=12))) + " ORDER BY started_at DESC LIMIT 1")
        _SEG["v"] = r[0] if r else None
    except Exception as e:  # noqa: BLE001
        _SEG["v"] = {"error": str(e)[:60]}
    _SEG["at"] = time.time()
    return _SEG["v"]


def _sensors(line):
    """센서·수집 상태 5가지. st: ok(초록) · idle(회색, 라인 쉼) · warn(주황) · err(빨강)."""
    moving, plc_on = bool(line.get("moving")), bool(line.get("plcOn"))
    out = []
    # ① 레벨러 PLC
    if plc_on:
        ld = line.get("load")
        out.append({"k": "plc", "name": "레벨러 PLC", "st": "ok", "txt": ("운전 중" if moving else "켜짐 · 정지") + (f" · 부하 {ld:.0f}%" if ld is not None else "")})
    else:
        out.append({"k": "plc", "name": "레벨러 PLC", "st": "idle", "txt": "기록 없음 — 장비 꺼짐"})
    # ② 한줌 검사(작업 구간)
    sg = _hanjum_seg() or {}
    kind = (sg.get("kind") or "").upper()
    if sg.get("error"):
        out.append({"k": "job", "name": "한줌 검사", "st": "err", "txt": "DB 확인 못 함"})
    elif kind == "JOB":
        out.append({"k": "job", "name": "한줌 검사", "st": "ok", "txt": "검사 중"})
    elif moving:
        out.append({"k": "job", "name": "한줌 검사", "st": "warn", "txt": "꺼짐(유휴) — PAD 박스 시작 확인"})
    else:
        out.append({"k": "job", "name": "한줌 검사", "st": "idle", "txt": "대기" if kind else "기록 없음"})
    # ③ 평탄도 카메라(판정 그림 / 원본)
    fa = LL.frames["flat"].at if hasattr(LL, "frames") else 0
    ra = LL.frames["flatraw"].at if hasattr(LL, "frames") else 0
    age = min([time.time() - a for a in (fa, ra) if a] or [None]) if (fa or ra) else None
    if age is not None and age < 10:
        out.append({"k": "cam", "name": "평탄도 카메라", "st": "ok", "txt": "그림 들어옴" + (" (원본)" if not fa or (ra and ra > fa) else "")})
    elif moving:
        er = LL.frames["flat"].err if hasattr(LL, "frames") else None
        out.append({"k": "cam", "name": "평탄도 카메라", "st": "err", "txt": "그림 안 들어옴" + (f" · {er[:30]}" if er else "")})
    else:
        out.append({"k": "cam", "name": "평탄도 카메라", "st": "idle", "txt": "대기"})
    # ④ 레이저 단면 수집(levprofile) — 최근 저장 시각 + 선 찾은 비율
    sp = _PROF.get("sampler")
    if not sp:
        out.append({"k": "laser", "name": "레이저 단면", "st": "err", "txt": "수집기 안 돎"})
    else:
        s = sp.stat
        now = time.time()
        if _SENS_PREV["ok"] is not None and now - _SENS_PREV["at"] >= 20:
            dok, dmiss = s["ok"] - _SENS_PREV["ok"], s["miss"] - _SENS_PREV["miss"]
            _SENS_PREV["rate"] = round(dok / (dok + dmiss) * 100) if dok + dmiss > 0 else None
            _SENS_PREV.update(ok=s["ok"], miss=s["miss"], at=now)
        elif _SENS_PREV["ok"] is None:
            _SENS_PREV.update(ok=s["ok"], miss=s["miss"], at=now)
        ago = (now + 9 * 3600 - sp.last["ts"]) if sp.last else None
        rate = _SENS_PREV["rate"]
        if ago is not None and ago < 10:
            st = "warn" if rate is not None and rate < 50 else "ok"
            out.append({"k": "laser", "name": "레이저 단면", "st": st, "txt": "들어옴" + (f" · 선 찾음 {rate}%" if rate is not None else "") + (" — 반사·가림 확인" if st == "warn" else "")})
        elif moving:
            out.append({"k": "laser", "name": "레이저 단면", "st": "err", "txt": "안 들어옴" + (f" · {int(ago)}초 전 마지막" if ago is not None and ago < 3600 else "")})
        else:
            out.append({"k": "laser", "name": "레이저 단면", "st": "idle", "txt": "대기"})
    # ⑤ DB(한줌 서버)
    if db.err:
        out.append({"k": "db", "name": "한줌 DB", "st": "err", "txt": "연결 오류"})
    else:
        out.append({"k": "db", "name": "한줌 DB", "st": "ok", "txt": "연결됨"})
    return out


@app.get("/flat-now")
def page_flat_now():
    return FileResponse(str(STATIC / "flat-now.html"), media_type="text/html", headers=NOCACHE)


@app.get("/api/scan/tnow")
def api_scan_tnow(request: Request):
    o, st = _scan_call("/api/cut/now")
    m = o.get("meta") or {}
    line = o.get("line") or {}
    keep = {k: o.get(k) for k in ("coil", "active", "day", "last", "lastAt", "error")}
    keep["partial"] = o.get("partial")
    keep["info"] = {"company": m.get("company"), "spec": m.get("spec"), "rule": m.get("rule"), "done": m.get("done"),
                    "est": m.get("estSheets"), "plan": m.get("planTotal"), "countText": (m.get("count") or {}).get("text"),
                    "box": len(m.get("boxes") or []), "speed": m.get("speed"), "from": m.get("from")} if m else None
    keep["line"] = {"moving": line.get("moving"), "plcOn": line.get("plcOn"), "load": line.get("load")}
    try:
        keep["sensors"] = _sensors(line)
    except Exception as e:  # noqa: BLE001
        keep["sensors"] = [{"k": "x", "name": "상태", "st": "err", "txt": str(e)[:60]}]
    return _scan_send(request, keep, st)


# ───────── 평탄도 사무실 화면 (2026-12-20 사용자: "현장 태블릿 단순하게 + 전체 서비스 모두 상용 적용") ─────────
# /flat-ops 운영 일지(현장 운영자) · /flat-quality 품질 분석(영상·판정 사진) · /flat-sales 영업 요약 · /flat-report 고객용 검사 기록(인쇄/PDF)
# 읽기만(한줌 DB·PLC·개발 PC 단면). 쓰는 것은 확인 기록(verify)뿐. 영상은 재생 누를 때만 Vercel 재생기(leveling-video.html)가 받음.
VERDICTS.setdefault("dirt", "이물질")
VERDICTS.setdefault("glare", "조명 반사")


def _office_page(fname):
    def h():
        return FileResponse(str(STATIC / fname), media_type="text/html", headers=NOCACHE)
    return h


for _p, _f in (("/flat-ops", "flat-ops.html"), ("/flat-quality", "flat-quality.html"),
               ("/flat-sales", "flat-sales.html"), ("/flat-report", "flat-report.html")):
    app.get(_p)(_office_page(_f))


def _verified(coil):
    """코일의 판마다 마지막 사람 확인(verdict)."""
    with _verify_lock:
        rows = _vdb().execute("SELECT sheet,verdict,src,at,note FROM verify WHERE coil=? AND sheet IS NOT NULL ORDER BY id", (coil[:40],)).fetchall()
    out = {}
    for sh, v, src, at, note in rows:
        if v == "skip":
            continue
        out[int(sh)] = {"v": v, "src": src, "at": at, "note": note}
    return out


def _coil_rows(coil, date):
    """coilmap과 같은 계산·같은 캐시(_MAP). 판마다 [i, box, cut, t, max, lv, trust, filtered, measPct, n, edge]."""
    sh, st = _scan_call("/api/cut/sheets", coil=coil, date=date, live=0)
    if sh.get("error"):
        return None, sh
    past = bool(date) and date < now_kst().strftime("%Y-%m-%d")
    rows = []
    for s in sh.get("sheets") or []:
        i = s.get("i")
        if s.get("partial") or i is None:
            continue
        key = (coil, date, i)
        hit = _MAP.get(key)
        if not hit or time.time() - hit[0] > (21600 if past else _map_ttl(hit)):   # 지난 날도 6시간마다 다시 계산(계산을 고치면 반영)
            o, _ = _scan_call("/api/cut/surface", coil=coil, sheet=i, date=date, live=0, raw=0)
            if o.get("error"):
                continue
            _scan_trust(o)
            m = o.get("max") or {}
            _MAP_LV[0] = o.get("levels") or _MAP_LV[0]
            g = _scan_mini(o) or b"\x80" * (_MAP_NL * _MAP_NW)
            meas = o.get("measured")
            row = [i, s.get("box"), s.get("cut"), s.get("t"), m.get("v"), m.get("level") or 0,
                   {"ok": 2, "low": 1}.get(o.get("trust"), 0), len(o.get("filtered") or []),
                   round((meas[1] - meas[0]) / (o.get("cut") or 2438) * 100) if meas else 0, o.get("n") or 0,
                   1 if o.get("edgeMiss") else 0, 1 if o.get("stepErr") else 0, 1 if _from_rec(s.get("t")) else 0,
                   *_trial_cols(o), 1 if o.get("warm") else 0]
            hit = (time.time(), row, g, (s.get("n") or 0, s.get("hmax") or 0))
            _MAP[key] = hit
        rows.append(hit[1])
    return rows, sh


_SUM = {}


@app.get("/api/scan/coilsum")
def api_scan_coilsum(request: Request, coil: str, date: str):
    """코일 1개 요약(약 0.3KB): 판 수, 괜찮음·주의·많이 휨·측정 부족, 사람 확인 결과. 지난 날짜는 10분 캐시."""
    key = (coil, date)
    hit = _SUM.get(key)
    ttl = 600 if date and date < now_kst().strftime("%Y-%m-%d") else 60   # 오늘 작업은 1분(12/20 검증: 10분 늦게 보임)
    if hit and time.time() - hit[0] < ttl:
        o = dict(hit[1])
    else:
        rows, sh = _coil_rows(coil, date)
        if rows is None:
            return _scan_send(request, sh, 503)
        c = {"total": len(rows), "ok": 0, "warn": 0, "ng": 0, "low": 0, "none": 0, "filtered": 0}
        bad, ngl = [], []
        for r in rows:
            c["filtered"] += 1 if r[7] else 0
            if r[6] == 0:
                c["none"] += 1
            elif r[6] == 1:
                c["low"] += 1
            elif r[5] >= 3:
                c["ng"] += 1
                bad.append(r[0])
                ngl.append(r[0])
            elif r[5] >= 2:
                c["warn"] += 1
                bad.append(r[0])
            else:
                c["ok"] += 1
        meta = sh.get("meta") or {}
        ts = sorted(str(r[3]) for r in rows if r[3])
        o = {"coil": coil, "day": date, "counts": c, "bad": bad, "ngList": ngl,
             "t0": ts[0][11:16] if ts else None, "t1": ts[-1][11:16] if ts else None,   # 첫 판~마지막 판 절단 시각
             "_pl": [(r[0], r[5], r[6]) for r in rows],   # 판마다 (번호, 단계, 신뢰) — 고객용 셈(cust)에 씀, 응답에서는 뺌
             "info": {k: meta.get(k) for k in ("company", "spec", "rule", "from", "to", "planTotal", "boxes")},
             "levels": _MAP_LV[0]}
        _SUM[key] = (time.time(), dict(o))
        if len(_SUM) > 3000:
            for k in list(_SUM)[:1000]:
                _SUM.pop(k, None)
    vf = _verified(coil)
    o["verified"] = {k: sum(1 for x in vf.values() if x["v"] == k) for k in VERDICTS if k != "skip"}
    o["checkedBad"] = sum(1 for i in o.get("bad") or [] if i in vf)
    o["pendNg"] = sum(1 for i in o.get("ngList") or [] if i not in vf)
    # 고객용 셈(검사 기록 flat-report와 같은 규칙, 판 1장 = 상태 1개라 합이 total과 같음):
    # 사람이 ng → 불량 / 레이저 부족·없음 → 측정 부족 / 많이 휨인데 확인 전 → 확인 중 / 나머지 → 기준 안
    cu = {"ok": 0, "pend": 0, "ng": 0, "low": 0}
    for i, lv, tr in o.pop("_pl", None) or []:
        v = vf.get(i)
        k = "ng" if v and v["v"] == "ng" else "low" if tr != 2 else "pend" if lv >= 3 and not v else "ok"
        cu[k] += 1
    o["cust"] = cu
    return _scan_send(request, o, 200, day=date)


@app.get("/api/scan/verified")
def api_scan_verified(coil: str):
    return _j({"coil": coil, "rows": {str(k): v for k, v in _verified(coil).items()}, "names": VERDICTS})


@app.get("/api/scan/day")
def api_scan_day(request: Request, date: str | None = None):
    """운영 일지 하루 시간 줄: 분 단위 PLC 이송·한줌 녹화 구간(JOB/IDLE)·레이저 단면 수. 약 3KB."""
    day = _day(date)

    def f():
        d0, d1 = day + " 00:00:00", _next_day(day) + " 00:00:00"
        # 움직임 = 그 1분 안에 MOVELENSV 값이 바뀜(12/20 검증: 멈춰도 마지막 위치로 굳어 있는 날이 있어 >0 만으로는 틀림)
        plc = db.q("SELECT DATE_FORMAT(TIMESTAMP,'%H:%i') m, (MAX(MOVELENSV)-MIN(MOVELENSV))>50 mv, MAX(COIL_ID) c FROM LEVELING_DATA "
                   f"WHERE TIMESTAMP>={lit(d0)} AND TIMESTAMP<{lit(d1)} GROUP BY m ORDER BY m")
        segs = db.q("SELECT segment_id s, kind k, DATE_FORMAT(started_at,'%Y-%m-%d %H:%i:%s') a, DATE_FORMAT(ended_at,'%Y-%m-%d %H:%i:%s') b "
                    f"FROM recording_segment WHERE started_at<{lit(d1)} AND (ended_at IS NULL OR ended_at>={lit(d0)}) ORDER BY started_at")
        # 분마다 잘린 판 수(MOVELENSV가 100mm 넘게 떨어짐 = 판 1장 절단). 창 함수가 안 되면 빈 값.
        cuts = {}
        try:
            for r in db.q("SELECT m, COUNT(*) n FROM (SELECT DATE_FORMAT(TIMESTAMP,'%H:%i') m, MOVELENSV v, "
                          "LAG(MOVELENSV) OVER (ORDER BY TIMESTAMP) pv FROM LEVELING_DATA "
                          f"WHERE TIMESTAMP>={lit(d0)} AND TIMESTAMP<{lit(d1)}) x WHERE pv-v>100 GROUP BY m"):
                hh, mm = str(r["m"]).split(":")
                cuts[int(hh) * 60 + int(mm)] = int(r["n"])
        except Exception:  # noqa: BLE001
            cuts = {}
        t0 = esec(parse(d0))
        laser = {}
        try:
            st = _store()
            with st.lock:
                c = st._c()
                for m, n in c.execute("SELECT CAST((ts-?)/60 AS INT) m, COUNT(*) FROM prof WHERE ts>=? AND ts<? GROUP BY m",
                                      (t0, t0, t0 + 86400)).fetchall():
                    laser[int(m)] = n
                c.close()
        except Exception:  # noqa: BLE001
            laser = {}
        on, mv, nc = [0] * 1440, [0] * 1440, [0] * 1440
        for r in plc:
            hh, mm = str(r["m"]).split(":")
            k = int(hh) * 60 + int(mm)
            on[k] = 1
            mv[k] = 1 if r.get("mv") else 0
            cid = str(r.get("c") or "").strip("0 ")
            nc[k] = 1 if (mv[k] and not cid) else 0   # 판은 움직이는데 PLC 코일 번호가 비어 있음(0000000000)
        seg = []
        for r in segs:
            a = max(0, int((esec(parse(r["a"])) - t0) // 60))
            b = min(1440, int((esec(parse(r["b"])) - t0) // 60) + 1) if r.get("b") else min(1440, int((esec(now_kst()) - t0) // 60) + 1)
            seg.append({"s": r["s"], "k": (r.get("k") or "").upper(), "a": a, "b": b})
        return {"day": day, "on": "".join(map(str, on)), "mv": "".join(map(str, mv)), "nc": "".join(map(str, nc)),
                "cut": [cuts.get(k, 0) for k in range(1440)] if cuts else None,
                "laser": [laser.get(k, 0) for k in range(1440)], "seg": seg}

    past = day < now_kst().strftime("%Y-%m-%d")
    try:
        return _scan_send(request, cached(f"scan:day:{day}", 3600 if past else 60, f), 200, day=day)
    except Exception as e:  # noqa: BLE001
        return _j({"error": str(e)[:160]}, 503)


# ───────────────────────── 슬리터 2 라인 현황(개발 PC, 2026-12-21) — s2line.py ─────────────────────────
# 연구실 /slitter2-line.html 과 같은 화면을 개발 PC에서: 공장 DB는 2초에 한 번만 읽어 모든 화면에 나눔(Supabase 조회 함수 안 씀),
# AI 검출(vims)만 30초 캐시로 대신 받음. /slitter2-line, /api/s2/* 만 추가 — 기존 화면·API 변경 없음.
import s2line as S2  # noqa: E402

S2.register(app, {"db": db, "cached": cached, "now_kst": now_kst, "lit": lit, "send": _scan_send, "json": _j,
                  "safe_day": _day, "next_day": _next_day, "static": STATIC})

# 레벨링 라인 현황(2026-12-21 사용자: "레벨링 장비도 슬리터2와 비슷하게, 평탄도를 누르면 입체적으로")
# 공장 DB(LEVELING_DATA·erp_data·flatness_plate)는 개발 PC가 직접 읽고 공유, 판 입체는 기존 /flat-now 를 띄움.
# /leveling-line, /api/lv/* 만 추가 — 기존 화면·API 변경 없음.
import lvline as LV  # noqa: E402

def _surf_verdicts(ids):
    """표면 카메라 사진을 사람이 확인한 결과 {검출 id: (기록 번호, 결과)}. '넘김'은 확인 취소로 봄."""
    ids = {int(i) for i in ids}
    with _verify_lock:
        rows = _vdb().execute("SELECT id,db_id,verdict FROM verify WHERE src='surface' AND db_id IS NOT NULL ORDER BY id").fetchall()
    return {d: (i, v) for i, d, v in rows if d in ids}


LV.register(app, {"db": db, "cached": cached, "now_kst": now_kst, "lit": lit, "send": _scan_send, "json": _j,
                  "safe_day": _day, "next_day": _next_day, "static": STATIC, "vision": VISION_SRC, "data": BASE / "data",
                  "surf_verdicts": _surf_verdicts})

# 슬리터 1 라인 현황(2026-12-21 사용자: "슬리터 1 공정도 슬리터 2처럼 — PLC는 없지만 작업 현황은 있으니")
# 그린ERP 작업 지시(erp_data SLITING) 상태만 읽음. /slitter1-line, /api/s1/* 만 추가 — 기존 화면·API 변경 없음.
import s1line as S1  # noqa: E402

S1.register(app, {"db": db, "cached": cached, "now_kst": now_kst, "lit": lit, "send": _scan_send, "json": _j,
                  "safe_day": _day, "next_day": _next_day, "static": STATIC})

# 공장 공정 한눈에(2026-12-21 사용자: "공정 전체를 볼 수 있는 공장 상태, 서비스 지도에서 각 공정에 들어가게")
# 슬리터 1·2·레벨링 지금 상태·오늘 완료·대기(정체). /factory-lines, /api/fl/now 만 추가 — 읽기만, 10초 캐시.
import fline as FL  # noqa: E402

FL.register(app, {"db": db, "cached": cached, "now_kst": now_kst, "lit": lit, "send": _scan_send, "json": _j,
                  "safe_day": _day, "next_day": _next_day, "static": STATIC})

# 레벨러 AI 헬퍼 새 화면(2026-12-24 사용자: "새로운 UI를 개발 PC에 별도 URL로") — aihelper.py
# 작업 목록 → 박스·장수·장비 그림·문제를 한 페이지에서. 누르기는 상용판(/leveler)과 같은 브리지로만 보냄.
# /ai-helper, /api/ah/* 만 추가 — 기존 화면·API 변경 없음.
import aihelper as AH  # noqa: E402

AH.register(app, {"db": db, "cached": cached, "now_kst": now_kst, "lit": lit, "send": _scan_send, "json": _j, "static": STATIC, "data": BASE / "data",
                  "coil_rows": _coil_rows, "verified": _verified, "sensors": _sensors, "line_state": line_state,
                  "phone": os.environ.get("OHS_TENSION_CAM", "http://100.98.52.80:8080/")})

# 평탄도 알람 기록(2026-12-25 사용자: "소리 없이 며칠 기록 먼저") — levalarm.py
# 판마다 시험 점수를 보고 알람이 울렸을 때를 data/flat_alarm/날짜.jsonl 에 적기만 함(소리·화면 알람·라인 신호 없음).
# /flat-alarm-log, /api/alarm/log 만 추가 — 기존 화면·API 변경 없음. 끄기: OHS_ALARM_LOG=0
import levalarm as LA  # noqa: E402

LA.register(app, {"now_kst": now_kst, "cached": cached, "json": _j, "safe_day": _day, "static": STATIC, "data": BASE / "data",
                  "line_state": line_state, "verified": _verified})

# 오성 통합 시스템(2026-12-26 사용자: "영업·인사·ERP·생산·PLC·빔스·평탄도를 모두 고려한 최적의 시스템을 개발 서버에") — one_sys.py
# 코일 번호 하나로 모든 기록을 잇고, 여러 시스템의 문제를 '할 일' 한 줄로 모음. 읽기만, 쓰는 곳은 data/one.db 뿐(라인·그린ERP·빔스로 보내는 것 없음).
# /ohsung, /api/one/* 만 추가 — 기존 화면·API 변경 없음. 끄기: OHS_ONE=0


def _one_profile():
    """레이저 단면이 마지막으로 저장된 시각(한국 시각 글자). 아직 없으면 None."""
    sp = _PROF.get("sampler")
    return fmt(dt.datetime(1970, 1, 1) + dt.timedelta(seconds=sp.last["ts"])) if sp and sp.last else None


try:        # 여기서 문제가 생겨도 쓰던 화면은 그대로 켜지게
    import one_sys as ONE  # noqa: E402
    ONE.register(app, {"db": db, "cached": cached, "now_kst": now_kst, "lit": lit, "send": _scan_send, "json": _j, "static": STATIC, "data": BASE / "data",
                       "coil_rows": _coil_rows, "profile": _one_profile, "db_state": _db_state})
except Exception as _x:  # noqa: BLE001
    print("[one] 통합 시스템을 켜지 못함:", repr(_x)[:300], flush=True)

# 코일별 두께·표면 불량 사진(2026-12-26 사용자: "두께나 불량 이미지를 각 코일별로 넣게, 개발서버에, 핸드폰용으로") — coilphoto.py
# 휴대폰에서 올린 사진·두께 값·불량 종류를 이 PC data/coil_photo.sqlite 와 data/coil_photo/ 에만 저장(그린ERP·공장 DB·라인으로 보내는 것 없음).
# /coil-photo, /coil-photo-slitter1·-slitter2·-leveler(영어, 장비마다 따로), /api/cp/* 만 추가 — 기존 화면·API 변경 없음. 끄기: OHS_COIL_PHOTO=0
try:        # 여기서 문제가 생겨도 쓰던 화면은 그대로 켜지게
    import coilphoto as CP  # noqa: E402
    CP.register(app, {"db": db, "cached": cached, "now_kst": now_kst, "lit": lit, "json": _j, "static": STATIC, "data": BASE / "data"})
except Exception as _x:  # noqa: BLE001
    print("[coil-photo] 켜지 못함:", repr(_x)[:300], flush=True)

# 3D 공장 현황(2026-12-28 사용자: "공장을 3D로, 거기서 각자 선택, 사무실·서버와 작업지시·완료·불량이 오가는 것도 역동적으로") — f3d.py
# 세 라인·사무실·서버 3D, 그날 실제 기록의 시각대로 정보 카드가 움직임. /factory-3d, /api/f3/day 만 추가 — 읽기만(오늘 10초 캐시), 기존 화면·API 변경 없음.
try:        # 여기서 문제가 생겨도 쓰던 화면은 그대로 켜지게
    import f3d as F3  # noqa: E402
    F3.register(app, {"db": db, "cached": cached, "now_kst": now_kst, "lit": lit, "send": _scan_send, "json": _j,
                      "safe_day": _day, "next_day": _next_day, "static": STATIC})
except Exception as _x:  # noqa: BLE001
    print("[factory-3d] 켜지 못함:", repr(_x)[:300], flush=True)

# 코일 품질 결과서(2026-12-29 사용자: "Vercel 말고 개발서버에 해줘, 영상이랑 이미지를 볼 때 트래픽이 많이 생겨") — qreport.py
# /quality-report, /qr/... 만 추가 — 읽기만, 받은 사진·영상은 data/qr_cache 에 보관(최대 2GB). 기존 화면·API 변경 없음.
try:        # 여기서 문제가 생겨도 쓰던 화면은 그대로 켜지게
    import qreport as QR  # noqa: E402
    QR.register(app, {"static": STATIC, "data": BASE / "data", "vision": VISION_SRC, "db": db, "cached": cached, "now_kst": now_kst,
                      "lit": lit, "json": _j, "safe_day": _day, "send": _scan_send, "scan_call": _scan_call, "scan_trust": _scan_trust})
except Exception as _x:  # noqa: BLE001
    print("[quality-report] 켜지 못함:", repr(_x)[:300], flush=True)
