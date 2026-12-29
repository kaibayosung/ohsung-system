# -*- coding: utf-8 -*-
"""코일 품질 결과서 (개발 PC, 2026-12-29)

사용자 12/29: "Vercel 말고 개발서버에 해줘, 영상이랑 이미지를 볼 때 트래픽이 많이 생겨" → 화면·사진·영상을 모두 개발 PC에서 보냄.
- 화면: /quality-report?line=s2|lv&date=&coil=&lang=en   파일: static/quality-report.html, static/qr/
- 대표 코일의 사진·영상은 static/qr/media_*.json 묶음(자동 받기가 .jpg/.mp4를 복사하지 않아 글자로 묶음) → 처음 한 번 data/qr_cache 에 풀어 둠
- 다른 코일의 사진·영상은 한 번 받으면 data/qr_cache 에 보관(최대 2GB, 오래 안 본 것부터 지움)
읽기만 함. 기존 화면·API 변경 없음.
"""
import base64
import datetime as dt
import hashlib
import json
import mimetypes
import re
import threading
import time
import urllib.parse
import urllib.request
from bisect import bisect_right

from fastapi import Request
from fastapi.responses import JSONResponse, Response

FN = "https://mnlnbwcbgfgftdgawanh.supabase.co/functions/v1/"
MAX_BYTES = 2 * 1024 ** 3
TYPES = {".js": "application/javascript", ".css": "text/css", ".json": "application/json", ".html": "text/html"}
WEEK = "private, max-age=604800"
_locks, _lk = {}, threading.Lock()


def day_count(LV, CF, day):
    """그날 코일마다 실제로 자른 판(레벨링 라인 화면·AI 헬퍼와 같은 규칙: lvline._cut_times, coilfix.py).
    번호 없이 잘린 판은 바로 앞뒤 작업이 같은 코일일 때만 그 코일에 넣음. moved = 다른 번호로 기록된 구간(그 번호의 검사 기록은 실제 코일 것)."""
    ic, ib, it = (LV.KEYS.index(k) for k in ("c", "box", "ts"))
    rows = LV._buf(day)["rows"]
    s19 = lambda t: str(t)[:19].replace("T", " ")   # noqa: E731
    real = lambda c: bool(c) and not re.fullmatch(r"0+", str(c))   # noqa: E731
    work = [(s19(x[it]), x[ic], x[ib]) for x in rows if real(x[ic]) and x[it]]
    ts = [w[0] for w in work]
    out = {}
    for c, times in LV._cut_times(day).items():
        for t in map(s19, times):
            i = bisect_right(ts, t)
            if real(c):
                own = next((w for w in reversed(work[:i]) if w[1] == c), None)
                box = own[2] if own else None
            else:
                a, b = work[i - 1] if i else None, work[i] if i < len(work) else None
                if not a or not b or a[1] != b[1]:
                    continue
                c2, box = b[1], b[2]
                out.setdefault(c2, []).append((t, box))
                continue
            out.setdefault(c, []).append((t, box))
    coils = {}
    for c, v in out.items():
        v.sort(key=lambda x: x[0])
        bx = {}
        for _, b in v:
            bx[int(b or 1)] = bx.get(int(b or 1), 0) + 1
        coils[c] = {"n": len(v), "boxes": [{"n": k, "sheets": bx[k]} for k in sorted(bx)], "at": [t[11:] for t, _ in v]}
    return {"day": day, "coils": coils, "moved": [{"from": f["from"], "to": f["to"], "coil": f["coil"]} for f in CF.rows() if f["from"][:10] == day]}


DRIFT = 0.25        # 가운데 솟음 알림 기준: 레벨링 라인 화면(leveling-line.html FC_DRIFT)과 같은 값
FLAT_COLS = ["i", "t", "cut", "cls", "v", "n", "li", "wi", "front", "zone", "dr", "at"]



def _sec(t):
    h, m, x = str(t).split(":")
    return int(h) * 3600 + int(m) * 60 + int(x)


def flat_class(o):
    """판 1장의 판별. 라인 화면(leveling-line.html fcJudge·fcBad)과 같은 규칙."""
    m = o.get("max") or {}
    v, lv, n = m.get("v"), m.get("level") or 0, o.get("n") or 0
    tr = {"ok": 2, "low": 1}.get(o.get("trust"), 0)
    if o.get("warm") or not tr or v is None or o.get("stepErr") or (tr < 2 and n < 5 and (o.get("cut") or 0) > 600 * n):
        return "none"
    if lv >= 2:
        return ("bent" if tr == 2 or n >= 12 else "part") if abs(v) >= 1.5 else "slight"
    return "flat" if tr == 2 and not o.get("edgeMiss") else "part"


def flat_lite(o):
    """판 1장에서 화면에 쓸 것만: 판별, 가운데 솟음 값, 높이 30 × 32칸."""
    m, c, lt = o.get("max") or {}, flat_class(o), o.get("lt") or {}
    n, buf = o.get("n") or 0, bytearray()
    rows, fl = o.get("rows") or [], o.get("filled") or []
    for k in range(0, 60, 2):
        pair = [x for x in (k, k + 1) if x < len(rows) and rows[x] and not (x < len(fl) and fl[x] == 2)]
        for j in range(0, 64, 2):
            v = [rows[x][y] for x in pair for y in (j, j + 1) if y < len(rows[x]) and rows[x][y] is not None] if c != "none" else []
            buf.append(int(max(-127, min(127, round(sum(v) / len(v) / .05)))) & 255 if v else 128)
    at = lt.get(m.get("li"), lt.get(str(m.get("li"))))
    cen = (o.get("trial") or {}).get("cen") if n >= 8 and not o.get("warm") else None
    return {"p": [o["i"], str(o["t"])[11:19], o.get("cut"), c, m.get("v"), n, m.get("li"), m.get("wi"), m.get("fromFront"), m.get("zone"), None, at],
            "cen": cen, "g": bytes(buf), "wd": o.get("wd")}


def flat_pack(lites):
    """코일 전체. 한 장으로는 괜찮아도 가운데가 여러 장 이어서 솟으면 'rise'(쌓이면 휨) — 라인 화면 fcDrift 와 같은 규칙."""
    plates, q = [], []
    for o in lites:
        p = list(o["p"])
        if o["cen"] is not None:
            q = (q + [o["cen"]])[-10:]
            if len(q) == 10:
                mid = sum(sorted(q)[4:6]) / 2
                p[10] = round(mid, 2) if abs(mid) >= DRIFT else None
        if p[10] is not None and p[3] in ("flat", "part"):
            p[3] = "rise"
        plates.append(p)
    return {"nl": 30, "nw": 32, "qs": .05, "wd": next((o["wd"] for o in lites if o.get("wd")), None), "cols": FLAT_COLS,
            "plates": plates, "g": base64.b64encode(b"".join(o["g"] for o in lites)).decode()}

_state = {"packs": {}, "pruned": 0.0}


def _lock(k):
    with _lk:
        if len(_locks) > 2000:
            _locks.clear()
        return _locks.setdefault(k, threading.Lock())


def _send(request, path, ctype, cache=WEEK):
    """파일 보내기. 영상은 필요한 부분만(Range)."""
    size = path.stat().st_size
    m = re.match(r"bytes=(\d*)-(\d*)$", request.headers.get("range") or "")
    h = {"Cache-Control": cache, "Accept-Ranges": "bytes"}
    if not m or not (m.group(1) or m.group(2)) or not size:
        return Response(path.read_bytes(), media_type=ctype, headers=h)
    if m.group(1):
        a, b = int(m.group(1)), min(int(m.group(2) or size - 1), size - 1)
    else:
        a, b = max(0, size - int(m.group(2))), size - 1
    if a > b:
        return Response(status_code=416, headers={"Content-Range": f"bytes */{size}"})
    with open(path, "rb") as f:
        f.seek(a)
        body = f.read(b - a + 1)
    h["Content-Range"] = f"bytes {a}-{b}/{size}"
    return Response(body, status_code=206, media_type=ctype, headers=h)


def register(app, ctx):
    static, cache = ctx["static"] / "qr", ctx["data"] / "qr_cache"

    def write(p, body):
        p.parent.mkdir(parents=True, exist_ok=True)
        t = p.with_name(p.name + ".%d.tmp" % threading.get_ident())
        t.write_bytes(body)
        t.replace(p)

    def unpack(line):
        """묶음을 한 번만 풀기. 묶음이 바뀌면 새 폴더에 다시 풂."""
        src = static / f"media_{line}.json"
        st = src.stat()
        key = f"{line}_{st.st_size}_{int(st.st_mtime)}"
        d = cache / "pack" / key
        if _state["packs"].get(line) == key and (d / "ok").exists():
            return d
        with _lock("pack" + line):
            if not (d / "ok").exists():
                for name, b in json.loads(src.read_text("utf-8")).items():
                    if re.fullmatch(r"(s2|lv)/(p/)?[\w.]+", name):
                        write(d / name, base64.b64decode(b))
                write(d / "ok", b"1")
            _state["packs"][line] = key
        return d

    def prune():
        if time.time() - _state["pruned"] < 3600:
            return
        _state["pruned"] = time.time()
        fs = sorted(((f.stat().st_mtime, f.stat().st_size, f) for f in (cache / "net").glob("*") if f.is_file()), reverse=True)
        tot = 0
        for _, n, f in fs:
            tot += n
            if tot > MAX_BYTES:
                f.unlink(missing_ok=True)

    def fetch(key, ext, urls):
        """한 번 받은 사진·영상은 다시 받지 않음."""
        p = cache / "net" / (hashlib.sha1(key.encode()).hexdigest() + ext)
        if p.exists():
            return p
        with _lock(p.name):
            if p.exists():
                return p
            err = None
            for u, sig in urls:
                try:
                    with urllib.request.urlopen(urllib.request.Request(u, headers={"User-Agent": "ohs-monitor"}), timeout=30) as r:
                        body = r.read()
                    if any(body[o:o + len(s)] == s for o, s in sig):     # 오류 글이 사진으로 보관되지 않게
                        write(p, body)
                        try:
                            prune()
                        except OSError:
                            pass
                        return p
                    err = "not media"
                except Exception as e:  # noqa: BLE001
                    err = str(e)[:120]
            raise RuntimeError(err or "no source")

    JPG, MP4 = [(0, b"\xff\xd8"), (0, b"\x89PNG")], [(4, b"ftyp")]

    def version():
        """화면 파일이 바뀌면 달라지는 표. 파일 주소에 붙여 브라우저가 옛 파일을 못 쓰게 함."""
        h = hashlib.sha1()
        for n in ("app.js", "hero3d.js", "flat3d.js", "surfcls.js", "style.css"):
            h.update((static / n).read_bytes())
        return h.hexdigest()[:10]

    @app.get("/quality-report")
    def page_quality_report():
        """코일 품질 결과서 — 슬리터·레벨러, 통계·사진·영상·판 입체."""
        v = version()
        t = (ctx["static"] / "quality-report.html").read_text("utf-8").replace("qr/app.js", "qr/app.js?v=" + v).replace("qr/style.css", "qr/style.css?v=" + v)
        return Response(t, media_type="text/html; charset=utf-8", headers={"Cache-Control": "no-store"})

    @app.get("/qr/ver")
    def qr_ver():
        """열어 둔 화면이 새 판이 올라왔는지 묻는 곳. 다르면 스스로 다시 염."""
        return Response('{"v":"%s"}' % version(), media_type="application/json", headers={"Cache-Control": "no-store"})

    @app.get("/qr/lvday")
    def qr_lvday(date: str = None):
        """그날 레벨러 코일별 실제 장수·박스·자른 시각."""
        import coilfix as CF
        import lvline as LV
        day = ctx["safe_day"](date)
        live = day == ctx["now_kst"]().strftime("%Y-%m-%d")
        try:
            return ctx["json"](ctx["cached"]("qr:day:" + day, 5 if live else 6 * 3600, lambda: day_count(LV, CF, day)))
        except Exception as e:  # noqa: BLE001
            return JSONResponse({"error": str(e)[:160]}, status_code=503)

    @app.get("/qr/lvjob")
    def qr_lvjob(coil: str, date: str = None):
        """여러 날에 나눠 자른 코일: 앞뒤 7일 안 날짜별 장수."""
        import coilfix as CF
        import lvline as LV
        day = ctx["safe_day"](date)
        now = ctx["now_kst"]().strftime("%Y-%m-%d")

        def f():
            d = dt.date.fromisoformat(day)
            q = ("SELECT DISTINCT DATE_FORMAT(started_at,'%Y-%m-%d') d FROM recording_segment WHERE coil_id=" + ctx["lit"](coil) +
                 f" AND started_at>='{d - dt.timedelta(days=7)}' AND started_at<'{d + dt.timedelta(days=8)}' ORDER BY d")
            days = sorted({x["d"] for x in ctx["db"].q(q)} | {day})[:6]
            out = []
            for x in days:
                n = ctx["cached"]("qr:day:" + x, 5 if x == now else 6 * 3600, lambda x=x: day_count(LV, CF, x))["coils"].get(coil, {}).get("n", 0)
                if n:
                    out.append([x, n])
            return {"coil": coil, "days": out, "n": sum(n for _, n in out)}
        try:
            return ctx["json"](ctx["cached"](f"qr:job:{coil}:{day}", 60, f))
        except Exception as e:  # noqa: BLE001
            return JSONResponse({"error": str(e)[:160]}, status_code=503)

    @app.get("/qr/lvflat")
    def qr_lvflat(request: Request, coil: str, date: str = None, tail: int = 0):
        """아무 코일이나 판마다 평탄도 — 라인 화면이 쓰는 레이저 계산(levcut)을 그대로 씀."""
        day = ctx["safe_day"](date)
        live = day == ctx["now_kst"]().strftime("%Y-%m-%d")
        call = ctx["scan_call"]

        def f():
            now = time.time()
            at = []
            if live:
                c = ctx["cached"]("qr:day:" + day, 5, lambda: _today_count(day))["coils"].get(coil)
                at = c["at"] if c else []
            t = ctx["now_kst"]().strftime("%H:%M:%S")
            cutting = 1 if at and _sec(t) - _sec(at[-1]) < 600 else 0
            sh, _ = call("/api/cut/sheets", coil=coil, date=day, live=cutting)
            if sh.get("error"):
                return {"error": sh["error"]}
            keep = _state.setdefault("flat", {}).get((coil, day), {})
            new = {}
            for x in sh.get("sheets") or []:
                i = x.get("i")
                if x.get("partial") or i is None:
                    continue
                sig, h = (x.get("n") or 0, round(x.get("hmax") or 0, 1)), keep.get(i)
                # 막 자른 판은 뒤쪽이 아직 레이저를 지나는 중이라 다시 계산, 지난 판은 그대로(라인 화면이 느려지지 않게)
                fresh = live and _sec(t) - _sec(str(x.get("t"))[11:19]) < 120
                if h and h[1] == sig and now - h[0] < (5 if fresh else 1800 if live else 6 * 3600):
                    new[i] = h
                    continue
                o, _ = call("/api/cut/surface", coil=coil, sheet=i, date=day, live=cutting, raw=0)
                if not o.get("error"):
                    ctx["scan_trust"](o)
                    new[i] = (now, sig, flat_lite(o))
            if len(_state["flat"]) > 12:
                _state["flat"].clear()
            _state["flat"][(coil, day)] = new
            return dict(flat_pack([new[i][2] for i in sorted(new)]), coil=coil, date=day, cutting=cutting)

        def _today_count(d):
            import coilfix as CF
            import lvline as LV
            return day_count(LV, CF, d)
        try:
            with _lock("flat"):             # 한 번에 하나만 계산(라인 화면이 느려지지 않게)
                r = ctx["cached"](f"qr:flat:{coil}:{day}", 8 if live else 6 * 3600, f)
            if tail and not r.get("error"):        # 작업 중 화면이 새 판이 있는지만 작게 물어봄
                r = {"n": len(r["plates"]), "tail": r["plates"][-15:], "cutting": r.get("cutting", 0)}
            return ctx["send"](request, r)
        except Exception as e:  # noqa: BLE001
            return JSONResponse({"error": str(e)[:160]}, status_code=503)

    @app.get("/qr/img/{did}")
    def qr_img(request: Request, did: int):
        """레벨러 카메라 사진: 공장 비전 서버에서 바로, 안 되면 함수로."""
        try:
            p = fetch(f"lv{did}", ".jpg", [(f"{ctx['vision']}/api/leveling/detections/{did}/image", JPG),
                                           (f"{FN}leveling-quality?mode=img&id={did}", JPG)])
        except Exception as e:  # noqa: BLE001
            return JSONResponse({"error": str(e)[:160]}, status_code=502)
        return _send(request, p, "image/jpeg")

    @app.get("/qr/vims")
    def qr_vims(request: Request, path: str = ""):
        """슬리터 AI 검출 사진·짧은 영상(세이지 빔스)."""
        ext = path[-4:].lower()
        if len(path) > 400 or ".." in path or not path.startswith("event") or ext not in (".jpg", ".png", ".mp4"):
            return JSONResponse({"error": "path"}, status_code=400)
        try:
            p = fetch("s2" + path, ext, [(FN + "vims?mode=img&path=" + urllib.parse.quote(path, safe=""), MP4 if ext == ".mp4" else JPG)])
        except Exception as e:  # noqa: BLE001
            return JSONResponse({"error": str(e)[:160]}, status_code=502)
        return _send(request, p, mimetypes.types_map.get(ext, "image/jpeg") if ext != ".mp4" else "video/mp4")

    @app.get("/qr/{name:path}")
    def qr_file(request: Request, name: str):
        m = re.fullmatch(r"(s2|lv)/(p/)?[\w]+\.(jpg|mp4)", name)
        try:
            if m:
                p = unpack(m.group(1)) / name
                if p.exists():
                    return _send(request, p, "video/mp4" if m.group(3) == "mp4" else "image/jpeg")
            elif re.fullmatch(r"((s2|lv|vendor)/)?[\w.\-]+\.(js|css|json|html)", name) and not name.startswith("media_"):
                p = static / name
                if p.is_file():
                    return _send(request, p, TYPES[p.suffix], WEEK if name.startswith("vendor/") else "no-cache")
        except OSError as e:
            return JSONResponse({"error": str(e)[:160]}, status_code=500)
        return JSONResponse({"error": "none"}, status_code=404)
