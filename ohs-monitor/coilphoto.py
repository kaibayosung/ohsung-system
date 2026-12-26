# -*- coding: utf-8 -*-
"""코일별 두께·표면 불량 사진 (개발 PC, 2026-12-26) — 휴대폰 화면 /coil-photo-slitter1·-slitter2·-leveler(영어), /coil-photo(세 라인 함께), API /api/cp/*

작업자가 휴대폰으로 코일을 고르고 ① 두께 사진 + 잰 두께 값, ② 표면 사진 + 불량 종류를 남긴다.
- 쓰는 곳은 이 PC뿐: 기록 data/coil_photo.sqlite, 사진 data/coil_photo/<날짜>/. 그린ERP·공장 DB·라인·세이지 장비에는 아무것도 쓰지 않음(공장 DB는 SELECT만).
- 두께는 잰 값(thick)과 주문 두께(ord)를 따로 둔다. 주문과 크게 다르면(far) 표시만 하고 '불량'이라 정하지 않음.
- 휴대폰이 같은 것을 다시 보내도(신호가 끊긴 뒤 등) 한 번만 남음: 휴대폰이 만든 번호 uid.
- 지우기 = ended 시각만 적음. 사진 파일도 남아 있어 되돌릴 수 있음. 고친 내용은 log 표에 남김.
끄기: 환경변수 OHS_COIL_PHOTO=0
"""
import base64
import datetime as dt
import io
import json
import os
import re
import sqlite3
import threading

from PIL import Image, ImageOps

C = {}
LINES = {"s1": ("슬리터 1", "'SLITING'"), "s2": ("슬리터 2", "'SLITING2'"), "lv": ("레벨링", "'LEVELLING','LEVELING'")}
WT = {"SLITING": "s1", "SLITING2": "s2", "LEVELLING": "lv", "LEVELING": "lv"}
TYPES = {"ok": "이상 없음", "scratch": "긁힘", "dent": "찍힘·눌림", "stain": "녹·얼룩", "wave": "휨·웨이브", "edge": "옆 끝 불량", "other": "그 밖"}
MAX_BODY, MAX_PHOTO, EDGE, SMALL = 24_000_000, 6, 2000, 420
F = "'%Y-%m-%d %H:%i:%s'"
SCHEMA = """
CREATE TABLE IF NOT EXISTS rec(id INTEGER PRIMARY KEY, uid TEXT UNIQUE NOT NULL, kind TEXT NOT NULL, line TEXT NOT NULL, coil TEXT NOT NULL, job INTEGER, cu TEXT, spec TEXT,
  ord REAL, thick REAL, types TEXT, sev TEXT, memo TEXT, shot TEXT, at TEXT NOT NULL, ended TEXT);
CREATE TABLE IF NOT EXISTS photo(rec INTEGER, n INTEGER, file TEXT NOT NULL, w INTEGER, h INTEGER, PRIMARY KEY(rec, n));
CREATE TABLE IF NOT EXISTS log(id INTEGER PRIMARY KEY, at TEXT, rec INTEGER, act TEXT, body TEXT);
CREATE INDEX IF NOT EXISTS rec_coil ON rec(coil);
CREATE INDEX IF NOT EXISTS rec_at ON rec(at);
"""
Image.MAX_IMAGE_PIXELS = 60_000_000


class Bad(Exception):
    pass


def ts():
    return C["now_kst"]().strftime("%Y-%m-%d %H:%M:%S")


def ok_coil(c):
    return bool(c) and not re.fullmatch(r"0+|1{12}", str(c))        # 0000000000·111111111111 = 번호 없음


def order_thick(spec):
    """'0.95X4XC' → 0.95. 규격이 두께로 시작하지 않으면(예: 'AA', '100') None."""
    m = re.match(r"^\s*(\d{1,2}(?:\.\d+)?)\s*[xX×*]", str(spec or ""))
    v = float(m[1]) if m else None
    return v if v and 0.05 <= v <= 30 else None


def far(thick, order):
    """주문 두께와 '크게 다름': 6%와 0.03mm 가운데 큰 쪽을 넘으면(값을 잘못 눌렀는지 보라는 뜻. 현장 기준이 정해지면 바꿀 것)."""
    return bool(thick and order and abs(thick - order) > max(0.03, order * 0.06) + 1e-9)


class Store:
    def __init__(self, data):
        self.dir, self.lock, self.saved = data, threading.RLock(), None
        (data / "coil_photo").mkdir(parents=True, exist_ok=True)
        self.c = sqlite3.connect(str(data / "coil_photo.sqlite"), check_same_thread=False)
        self.c.row_factory = sqlite3.Row
        self.c.execute("PRAGMA journal_mode=WAL")
        self.c.executescript(SCHEMA)

    def q(self, sql, *a):
        with self.lock:
            return [dict(r) for r in self.c.execute(sql, a).fetchall()]

    def backup(self):
        """하루 한 번 기록 사본(30일). 사진 파일은 사본을 만들지 않음."""
        day = ts()[:10]
        if self.saved == day:
            return
        d = self.dir / "coil_photo_backup"
        d.mkdir(exist_ok=True)
        f = d / f"rec-{day}.sqlite"
        if not f.exists():
            with self.lock:
                b = sqlite3.connect(str(f))
                self.c.backup(b)
                b.close()
        for p in sorted(d.glob("rec-????-??-??.sqlite"))[:-30]:
            p.unlink()
        self.saved = day


# ───────── 코일 목록(공장 DB, 읽기만) ─────────
def _order(r):
    return {"job": int(r["id"]), "line": WT.get(r["wt"]), "coil": r["coil"], "cu": re.sub(r"\(주\)|㈜|주식회사", "", r["cu"] or "").strip(), "spec": r["spec"], "ord": order_thick(r["spec"]),
            "st": {"완료": "done", "진행중": "run"}.get(r["st"], "wait"), "wd": r["wd"], "ut": r["ut"]}


SEL = f"SELECT id,work_type wt,product_name coil,company_name cu,specification spec,status st,LEFT(work_date,10) wd,DATE_FORMAT(update_time,{F}) ut FROM erp_data"


def _live(line):
    """장비가 지금 물고 있는 코일 번호(10분 안의 기록만). 슬리터 1은 장비 신호가 없음."""
    t = {"s2": "plc_data", "lv": "LEVELING_DATA"}.get(line)
    if not t:
        return None
    r = C["db"].q(f"SELECT DATE_FORMAT(TIMESTAMP,{F}) t,COIL_ID c FROM {t} ORDER BY ID DESC LIMIT 1")
    if not r or not ok_coil(r[0]["c"]) or not r[0]["t"]:
        return None
    return r[0]["c"] if abs((C["now_kst"]() - dt.datetime.fromisoformat(r[0]["t"])).total_seconds()) < 600 else None


def _orders(line):
    day = C["now_kst"]().date()
    a, b = (day - dt.timedelta(days=4)).isoformat(), (day - dt.timedelta(days=3)).isoformat()
    lit = C["lit"]
    rows = C["db"].q(f"{SEL} WHERE work_type IN ({LINES[line][1]}) AND work_date>={lit((day - dt.timedelta(days=20)).isoformat())} AND product_name NOT LIKE 'TEST%' "
                     f"AND ((status<>'완료' AND work_date>={lit(a)}) OR (status='완료' AND update_time>={lit(b)})) ORDER BY id DESC LIMIT 200")
    return [_order(r) for r in rows]


def coils(line):
    if line not in LINES:
        raise Bad("라인을 골라 주세요")
    rows = [dict(r) for r in C["cached"](("cp", line), 10, lambda: _orders(line))]
    try:
        live = C["cached"](("cp-live", line), 5, lambda: _live(line))
    except Exception:  # noqa: BLE001  (장비 기록을 못 읽어도 목록은 보여 줌)
        live = None
    today = ts()[:10]
    now = None
    if live:          # 같은 번호가 여러 지시에 나오면 진행 중 → 기다림 → 끝난 것 차례로 고름
        same = [r for r in rows if r["coil"] == live]
        now = dict(min(same, key=lambda r: ("run", "wait", "done").index(r["st"])) if same else {"job": None, "line": line, "coil": live, "cu": "", "spec": None, "ord": None, "st": "run"}, why="plc")
    else:
        run = [r for r in rows if r["st"] == "run" and (r["ut"] or r["wd"] or "")[:10] == today]
        if len(run) == 1:                                    # 둘 이상이면 어느 것인지 모르므로 고르게 함
            now = dict(run[0], why="run")
    cnt = {}
    for r in C["st"].q("SELECT coil,kind,COUNT(*) n FROM rec WHERE ended IS NULL AND at>=? GROUP BY coil,kind", (C["now_kst"]() - dt.timedelta(days=30)).strftime("%Y-%m-%d")):
        cnt.setdefault(r["coil"], {})[r["kind"]] = r["n"]
    for r in rows + ([now] if now else []):
        r["n"] = cnt.get(r["coil"], {})
    k = {"run": 0, "wait": 1, "done": 2}
    rows = sorted((r for r in rows if r["st"] == "done"), key=lambda r: r["ut"] or "", reverse=True)[:25] + [r for r in rows if r["st"] != "done"]
    rows.sort(key=lambda r: k[r["st"]])
    return {"line": line, "now": now, "rows": rows, "at": ts()}


def find(q):
    q = re.sub(r"[^0-9A-Za-z가-힣_\-.()]", "", q or "")[:40]         # 따옴표·역슬래시가 남지 않으므로 아래 조회에 그대로 넣음
    if len(q) < 3:
        raise Bad("코일 번호를 세 글자 넘게 넣어 주세요")
    rows = [_order(r) for r in C["db"].q(f"{SEL} WHERE LOCATE('{q}',product_name)>0 ORDER BY id DESC LIMIT 40")]
    return {"rows": [r for r in rows if r["line"]][:25]}


# ───────── 기록 ─────────
def _out(rows):
    if not rows:
        return []
    ids = [r["id"] for r in rows]
    n = {}
    for i in range(0, len(ids), 400):
        p = ids[i:i + 400]
        n.update({r["rec"]: r["n"] for r in C["st"].q(f"SELECT rec,COUNT(*) n FROM photo WHERE rec IN ({','.join('?' * len(p))}) GROUP BY rec", *p)})
    out = []
    for r in rows:
        t = json.loads(r["types"] or "[]")
        out.append({"id": r["id"], "kind": r["kind"], "line": r["line"], "coil": r["coil"], "job": r["job"], "cu": r["cu"], "spec": r["spec"], "at": r["at"], "thick": r["thick"], "order": r["ord"],
                    "far": far(r["thick"], r["ord"]), "types": t, "typeNames": [TYPES.get(x, x) for x in t], "sev": r["sev"], "memo": r["memo"], "photos": n.get(r["id"], 0), "ended": r["ended"]})
    return out


def of_coil(coil):
    """그 코일에 남긴 것(지운 것은 뺌), 오래된 것부터. 통합 시스템 등 다른 화면이 같이 씀."""
    return _out(C["st"].q("SELECT * FROM rec WHERE coil=? AND ended IS NULL ORDER BY at,id", str(coil)))


def recent(q=None, before=None, line=None):
    a, w = [], "ended IS NULL"
    if line in LINES:
        w += " AND line=?"
        a.append(line)
    if q:
        w += " AND coil LIKE ? ESCAPE '\\'"
        a.append("%" + re.sub(r"([\\%_])", r"\\\1", q.strip()[:40]) + "%")
    if before:
        w += " AND id<?"
        a.append(int(before))
    rows = C["st"].q(f"SELECT * FROM rec WHERE {w} ORDER BY id DESC LIMIT 61", *a)
    return {"rows": _out(rows[:60]), "more": len(rows) > 60}


def _thick(v):
    try:
        v = round(float(v), 3)
    except (TypeError, ValueError):
        raise Bad("두께 값을 넣어 주세요") from None
    if not 0.05 <= v <= 30:
        raise Bad("두께 값을 다시 봐 주세요 (0.05~30 mm)")
    return v


def _coil(v):
    v = re.sub(r"\s+", " ", str(v or "")).strip()
    if not (2 <= len(v) <= 40) or re.search(r"[<>\"'\\\x00-\x1f]", v) or not ok_coil(v):
        raise Bad("코일 번호를 확인해 주세요")
    return v


def _photo(b64):
    """받은 사진을 열어 보고 다시 저장함: 사진이 아닌 것은 막고, 위치 같은 숨은 정보(EXIF)는 남기지 않음."""
    try:
        im = Image.open(io.BytesIO(base64.b64decode(str(b64).split(",")[-1], validate=True)))
        icc = im.info.get("icc_profile")
        im = ImageOps.exif_transpose(im).convert("RGB")
    except Exception:  # noqa: BLE001
        raise Bad("사진을 열지 못했습니다. 다시 찍어 주세요") from None
    im.thumbnail((EDGE, EDGE))
    sm = im.copy()
    sm.thumbnail((SMALL, SMALL))
    out = []
    for x, ql in ((im, 85), (sm, 78)):
        b = io.BytesIO()
        x.save(b, "JPEG", quality=ql, icc_profile=icc)
        out.append(b.getvalue())
    return out[0], out[1], im.width, im.height


def save(b):
    uid = str(b.get("uid") or "")
    if not re.fullmatch(r"[0-9a-zA-Z\-]{16,40}", uid):
        raise Bad("보낸 내용이 이상합니다")
    st = C["st"]
    old = st.q("SELECT id FROM rec WHERE uid=?", uid)
    if old:
        return {"id": old[0]["id"], "again": True}
    kind, line = b.get("kind"), b.get("line")
    if kind not in ("thick", "surface") or line not in LINES:
        raise Bad("보낸 내용이 이상합니다")
    coil, pics = _coil(b.get("coil")), b.get("photos")
    if not isinstance(pics, list) or not 1 <= len(pics) <= MAX_PHOTO:
        raise Bad(f"사진은 1장부터 {MAX_PHOTO}장까지 올릴 수 있습니다")
    thick = _thick(b.get("thick")) if kind == "thick" else None
    types = [t for t in TYPES if t in (b.get("types") or [])] if kind == "surface" else []
    if kind == "surface" and not types or "ok" in types and len(types) > 1:
        raise Bad("표면 상태를 골라 주세요")
    sev = b.get("sev") if b.get("sev") in ("low", "high") and types and "ok" not in types else None
    spec = str(b.get("spec") or "")[:60] or None
    job = b.get("job") if isinstance(b.get("job"), int) else None
    shot = b.get("shot") if re.fullmatch(r"\d{4}-\d\d-\d\d \d\d:\d\d:\d\d", str(b.get("shot") or "")) else None
    done = [_photo(p) for p in pics]
    at = ts()
    d = st.dir / "coil_photo" / at[:10]
    d.mkdir(parents=True, exist_ok=True)
    names = []
    for i, (big, small, w, h) in enumerate(done, 1):          # 사진을 먼저 쓰고, 다 써진 뒤에 기록을 남김
        name = f"{at[:10]}/{uid}-{i}"
        for suf, raw in ((".jpg", big), ("_t.jpg", small)):
            p = st.dir / "coil_photo" / (name + suf)
            tmp = p.with_suffix(f".{threading.get_ident()}.tmp")
            tmp.write_bytes(raw)
            tmp.replace(p)
        names.append((i, name, w, h))
    try:
        with st.lock, st.c:
            rid = st.c.execute("INSERT INTO rec(uid,kind,line,coil,job,cu,spec,ord,thick,types,sev,memo,shot,at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                               (uid, kind, line, coil, job, str(b.get("cu") or "")[:60] or None, spec, order_thick(spec), thick, json.dumps(types), sev,
                                str(b.get("memo") or "").strip()[:300] or None, shot, at)).lastrowid
            st.c.executemany("INSERT INTO photo(rec,n,file,w,h) VALUES(?,?,?,?,?)", [(rid, *x) for x in names])
    except sqlite3.IntegrityError:                            # 같은 것이 거의 동시에 두 번 온 때
        return {"id": st.q("SELECT id FROM rec WHERE uid=?", uid)[0]["id"], "again": True}
    try:
        st.backup()
    except Exception as e:  # noqa: BLE001  (사본을 못 만들어도 저장은 된 것)
        print("[coil-photo] backup", str(e)[:120], flush=True)
    return {"id": rid}


def edit(b):
    """지우기·되돌리기, 두께 값 고치기, 다른 코일로 옮기기. 바꾸기 전 내용을 log에 남김."""
    st, rid = C["st"], b.get("id")
    r = st.q("SELECT * FROM rec WHERE id=?", rid) if isinstance(rid, int) else []
    if not r:
        raise Bad("기록을 찾지 못했습니다")
    r, act = r[0], b.get("act")
    if act == "del":
        new = {"ended": ts()}
    elif act == "undel":
        new = {"ended": None}
    elif act == "thick" and r["kind"] == "thick":
        new = {"thick": _thick(b.get("thick"))}
    elif act == "coil":
        if b.get("line") not in LINES:
            raise Bad("라인을 골라 주세요")
        spec = str(b.get("spec") or "")[:60] or None
        new = {"coil": _coil(b.get("coil")), "line": b["line"], "job": b.get("job") if isinstance(b.get("job"), int) else None, "cu": str(b.get("cu") or "")[:60] or None, "spec": spec, "ord": order_thick(spec)}
    else:
        raise Bad("보낸 내용이 이상합니다")
    with st.lock, st.c:
        st.c.execute(f"UPDATE rec SET {','.join(k + '=?' for k in new)} WHERE id=?", (*new.values(), rid))
        st.c.execute("INSERT INTO log(at,rec,act,body) VALUES(?,?,?,?)", (ts(), rid, act, json.dumps({k: r[k] for k in new}, ensure_ascii=False)))
    return {"row": _out(st.q("SELECT * FROM rec WHERE id=?", rid))[0]}


def register(app, ctx):
    from fastapi import Request
    from fastapi.concurrency import run_in_threadpool
    from fastapi.responses import FileResponse
    if os.environ.get("OHS_COIL_PHOTO") == "0":
        return
    C.update(ctx)
    C["st"] = Store(ctx["data"])

    def answer(fn, *a):
        try:
            return ctx["json"]({"ok": True, **fn(*a)})
        except Bad as e:
            return ctx["json"]({"error": str(e), "bad": True}, 400)
        except Exception as e:  # noqa: BLE001
            print("[coil-photo]", repr(e)[:200], flush=True)
            return ctx["json"]({"error": "잠시 뒤 다시 해 주세요"}, 503)

    @app.get("/coil-photo")
    @app.get("/coil-photo-slitter1")          # 장비마다 따로 된 주소: 영어로 시작, 그 장비로 고정(화면이 주소를 보고 정함)
    @app.get("/coil-photo-slitter2")
    @app.get("/coil-photo-leveler")
    def cp_page():
        """코일별 두께·불량 사진 올리기(휴대폰)."""
        return FileResponse(str(ctx["static"] / "coil-photo.html"), media_type="text/html", headers={"Cache-Control": "no-store"})

    @app.get("/api/cp/coils")
    def cp_coils(line: str):
        return answer(coils, line)

    @app.get("/api/cp/find")
    def cp_find(q: str):
        return answer(find, q)

    @app.get("/api/cp/recs")
    def cp_recs(coil: str | None = None, q: str | None = None, before: int | None = None, line: str | None = None):
        return answer(lambda: {"rows": of_coil(coil)[::-1]} if coil else recent(q, before, line))

    @app.get("/api/cp/img/{rid}/{n}")
    def cp_img(rid: int, n: int, t: int = 0):
        r = C["st"].q("SELECT file FROM photo WHERE rec=? AND n=?", rid, n)
        p = C["st"].dir / "coil_photo" / (r[0]["file"] + ("_t.jpg" if t else ".jpg")) if r else None
        if not p or not p.exists():
            return ctx["json"]({"error": "사진이 없습니다"}, 404)
        return FileResponse(str(p), media_type="image/jpeg", headers={"Cache-Control": "private, max-age=2592000", "X-Content-Type-Options": "nosniff"})

    def post(name, fn):
        async def h(request: Request):
            if request.headers.get("x-cp") != "1":            # 다른 사이트가 몰래 보내지 못하게(같은 주소의 화면만 붙일 수 있음)
                return ctx["json"]({"error": "header"}, 403)
            raw = bytearray()
            async for c in request.stream():
                raw += c
                if len(raw) > MAX_BODY:
                    return ctx["json"]({"error": "사진이 너무 큽니다", "bad": True}, 413)
            try:
                b = json.loads(bytes(raw))
                assert isinstance(b, dict)
            except Exception:  # noqa: BLE001
                return ctx["json"]({"error": "내용을 읽지 못했습니다", "bad": True}, 400)
            return await run_in_threadpool(answer, fn, b)
        app.add_api_route("/api/cp/" + name, h, methods=["POST"], name="cp-" + name, response_model=None)
    post("save", save)
    post("edit", edit)
