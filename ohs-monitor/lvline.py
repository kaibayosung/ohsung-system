# -*- coding: utf-8 -*-
"""레벨링 라인 현황 (개발 PC, 새 서비스 2026-12-21)

슬리터 2 라인 현황(/slitter2-line, s2line.py)과 같은 방식:
- 개발 PC가 공장 DB(LEVELING_DATA)를 2초에 한 번만 읽어 메모리에 쌓아 두고 모든 화면에 나눠 줌.
- 그린ERP 작업 지시(erp_data LEVELLING), 평탄도 장비 기록(flatness_plate)도 개발 PC가 직접 읽고 캐시.
- 판 입체(평탄도)는 기존 /flat-now 화면(levcut 레이저 단면)을 그대로 띄움 — 여기서는 새로 계산하지 않음.

화면: /leveling-line   API: /api/lv/*   (읽기만 — 기존 화면·API 변경 없음)
"""
import datetime as dt
import json
import threading
import time
import urllib.request
from bisect import bisect_right

import coilfix as CF
import surfcls as SC
import surfrec as SR

PATCH = {"ver": "v1.0", "at": "2026-12-21", "note": "레벨링 라인 현황 첫 판"}
C = {}

COLS = [("ID", "id"), ("TIMESTAMP", "ts"), ("COIL_ID", "c"), ("BOXIDX", "box"), ("CUTLENSET", "cutlen"),
        ("MOVELENSV", "mov"), ("SPEEDPPS", "pps"), ("CUTSPEED", "cspd"), ("INVERTERSPEEDPER", "ldp"),  # MariaDB 예약어 load 는 별칭 못 씀 → ldp (화면 norm()이 load로 바꿈)
        ("SPEEDSET", "spd")]
SEL = ",".join(f"{a} {b}" for a, b in COLS)
KEYS = [b for _, b in COLS]
FN = "https://mnlnbwcbgfgftdgawanh.supabase.co/functions/v1/leveling-status"
ANON = ("eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im1ubG5id2NiZ2ZnZnRkZ2F3YW5oIiwicm9sZSI6"
        "ImFub24iLCJpYXQiOjE3Njk0NTYxMDQsImV4cCI6MjA4NTAzMjEwNH0.-tS-m6hezjEclG0er5yUXERisE0uE3BYVJlviJKkQAo")

_bufs, _block = {}, threading.Lock()
_IC, _IB = KEYS.index("c"), KEYS.index("box")


def _today():
    return C["now_kst"]().strftime("%Y-%m-%d")


def _iso(v):
    return str(v)[:19].replace(" ", "T") + "Z" if v else v   # 'Z'가 붙어도 실제는 한국 시각(KST 벽시계)


def _row(r):
    out = []
    for k in KEYS:
        v = r.get(k)
        if k == "ts" and v is not None:
            v = _iso(v)
        elif k != "c" and isinstance(v, str):
            try:
                v = float(v)
            except ValueError:
                v = None
        out.append(v)
    return _fix(out)


def _fix(r):
    """번호 없이 또는 다른 번호로 잘린 판을 실제 코일로(coilfix.py)."""
    f = CF.find(r[1]) if r[1] else None
    if f:
        r[_IC], r[_IB] = f
    return r


def _buf(day):
    """그날 PLC 원자료. 지난 날은 한 번 읽고 보관(최근 4일), 오늘은 2초에 한 번만 새 줄(ID>마지막)."""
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
            rows = C["db"].q(f"SELECT {SEL} FROM LEVELING_DATA WHERE TIMESTAMP>={C['lit'](day)} AND TIMESTAMP<{C['lit'](nx)} ORDER BY ID")
            b["rows"] = [_row(r) for r in rows]
            b["last"] = int(b["rows"][-1][0]) if b["rows"] else b["last"]
            b["at"], b["fix"] = time.time(), CF.ver()
        elif day == _today() and time.time() - b["at"] >= 2:
            b["at"] = time.time()
            try:
                if not b["last"]:
                    m = C["db"].q(f"SELECT MAX(ID) m FROM LEVELING_DATA WHERE TIMESTAMP<{C['lit'](day)}")
                    b["last"] = int((m[0] or {}).get("m") or 0) if m else 0
                rows = C["db"].q(f"SELECT {SEL} FROM LEVELING_DATA WHERE ID>{int(b['last'])} AND TIMESTAMP<{C['lit'](nx)} "
                                 f"ORDER BY ID LIMIT 3000")
                add = [_row(r) for r in rows if str(r.get("ts") or "")[:10] == day]
                if rows:
                    b["last"] = max(b["last"], int(rows[-1]["id"]))
                b["rows"].extend(add)
            except Exception:  # noqa: BLE001  (다음 조회 때 다시)
                pass
        if b.get("fix") != CF.ver():        # 바로잡은 것이 늘면 이미 읽은 줄에도 적용
            b["fix"] = CF.ver()
            for r in b["rows"]:
                _fix(r)
        return b


def _cuts(rows):
    """판 1장 절단 = 이송 위치(MOVELENSV)가 100mm 넘게 줄어든 순간 (레벨링 판 수 규칙, 12/17 352장 = ERP 352장)."""
    out, prev = [], None
    for r in rows:
        mv = r.get("mov")
        try:
            mv = float(mv) if mv is not None else None
        except (TypeError, ValueError):
            mv = None
        if mv is not None and prev is not None and prev[0] - mv > 100:
            out.append((r.get("c") or prev[1], r.get("ts")))
        if mv is not None:
            prev = (mv, r.get("c"))
    return out


class _NotPlate:
    """표면 검출 사진이 '철판 위 표시'인지, 벨트·테이프·손과 도구·조명인지 확인한 결과(surfcls). 새 검출만 작은 사진(약 8KB)을 1장씩 받아 확인하고 파일에 남김.
    큰 사진(약 80KB)은 한줌 회선을 몇 초씩 차지해(12/24 실측 2~6초) 같은 회선의 DB 조회와 겹치지 않게 작은 것을 씀.
    한줌 기록(detection_alert)은 읽기만 하고 바꾸지 않음."""

    def __init__(self, vision, path):
        self.vision, self.path = vision, path
        self.lock, self.wake = threading.Lock(), threading.Event()
        self.res, self.todo, self.fail, self.th = {}, [], {}, None
        try:
            d = json.loads(path.read_text(encoding="utf-8"))
            if d.get("ver") == SC.VER:
                self.res = d["res"]
        except (OSError, ValueError, KeyError):
            pass

    def look(self, day, rows):
        """{id: 'belt'|'tape'|'near'|''}. '' = 철판 위 표시. 아직 확인 못 한 것은 빠져 있고, 뒤에서 확인하도록 맡겨 둠."""
        with self.lock:
            known = {r["id"]: self.res[str(r["id"])][1] for r in rows if str(r["id"]) in self.res}
            queued = {t[0] for t in self.todo}
            new = [(r["id"], day, r["roi"], r["k"] == "OBSTRUCTION_SUSPECTED") for r in rows if r["id"] not in known and r["id"] not in queued
                   and self.fail.get(r["id"], (0, 0))[1] < time.time()]
            self.todo[:0] = reversed(new)          # 방금 본 날짜·최신 것부터
            if self.todo and self.th is None:
                self.th = threading.Thread(target=self._run, name="surf-not-plate", daemon=True)
                self.th.start()
        if new:
            self.wake.set()
        return known

    def pending(self, day):
        """지금 확인을 기다리는 수(사진을 못 받아 나중으로 미룬 것은 뺌)."""
        with self.lock:
            return sum(1 for t in self.todo if t[1] == day)

    def _run(self):
        while True:
            with self.lock:
                job = self.todo[0] if self.todo else None
            if job is None:
                self.wake.wait()
                self.wake.clear()
                continue
            did, day, roi, big = job
            t0 = time.time()
            val = None
            try:
                req = urllib.request.Request(f"{self.vision}/api/leveling/detections/{int(did)}/image?thumb=1", headers={"User-Agent": "ohs-monitor"})
                with urllib.request.urlopen(req, timeout=20) as r:
                    val = SC.classify(r.read(), roi, big) or ""
            except Exception:  # noqa: BLE001  (사진을 못 받으면 '결함 의심'에 그대로 두고 5분·10분·… 뒤 다시)
                pass
            with self.lock:
                self.todo = [t for t in self.todo if t[0] != did]
                if val is None:
                    n = self.fail.get(did, (0, 0))[0] + 1
                    self.fail[did] = (n, time.time() + min(6 * 3600, 300 * n))
                else:
                    self.fail.pop(did, None)
                    self.res[str(did)] = [day, val]
                    data = json.dumps({"ver": SC.VER, "res": self.res}, separators=(",", ":"))
            if val is not None:
                try:
                    self.path.parent.mkdir(parents=True, exist_ok=True)
                    tmp = self.path.with_suffix(".tmp")
                    tmp.write_text(data, encoding="utf-8")
                    tmp.replace(self.path)
                except OSError:
                    pass
            time.sleep(max(0.5, min(10, time.time() - t0)))     # 받는 데 걸린 만큼 쉼(회선을 절반 넘게 쓰지 않게)


def _cut_times(day):
    """코일별 절단 시각. 화면 leveling-line cutsFrom 과 같은 규칙: 이송 위치가 100mm 넘게 줄면 절단,
    다만 절단 길이까지 못 간 채 멈춰 있다가 0으로 돌린 것(수동 되돌림·앞머리 자르기)은 안 셈."""
    i_ts, i_c, i_mv, i_len = (KEYS.index(k) for k in ("ts", "c", "mov", "cutlen"))
    rows = _buf(day)["rows"]
    sec = [dt.datetime.fromisoformat(r[i_ts][:19]).timestamp() if r[i_ts] else 0.0 for r in rows]
    drops, spd = [], {}
    for i in range(1, len(rows)):
        a, b = rows[i - 1], rows[i]
        if a[i_mv] is None or b[i_mv] is None:
            continue
        d, s = b[i_mv] - a[i_mv], sec[i] - sec[i - 1]
        if d < -100:
            drops.append(i)
        elif d > 50 and 0 < s < 15 and b[i_c]:
            spd.setdefault(b[i_c], []).append(d / s)
    top = {c: sorted(v)[int(len(v) * 0.9)] for c, v in spd.items()}
    out = {}
    for i in drops:
        a, b, p = rows[i - 1], rows[i], rows[i - 2] if i >= 2 else None
        c, full = b[i_c] or a[i_c], a[i_len] or 0
        if full >= 100 and a[i_mv] < full - 600:
            still = p is not None and p[i_mv] is not None and abs(p[i_mv] - a[i_mv]) < 5
            if still or full - a[i_mv] + max(0, b[i_mv]) > (top.get(c) or top.get(a[i_c]) or 0) * (sec[i] - sec[i - 1] + 1):
                continue
        out.setdefault(c, []).append(b[i_ts])
    return out


def register(app, ctx):
    from fastapi import Request
    from fastapi.responses import FileResponse
    C.update(ctx)
    np_store = _NotPlate(ctx["vision"], ctx["data"] / "surf_not_plate.json")
    rec = SR.Rec(ctx["data"], SC.VER, ctx["vision"])
    send, j = ctx["send"], ctx["json"]

    @app.get("/leveling-line")
    def page_lvline():
        """레벨링 라인 현황 — 3D 라인, 장비별 PLC 실데이터, 오늘 실적·속도·평탄도 (2026-12-21)."""
        return FileResponse(str(ctx["static"] / "leveling-line.html"), media_type="text/html",
                            headers={"Cache-Control": "no-store"})

    @app.get("/leveling-line-small")
    def page_lvline_small():
        """레벨링 라인 현황 작은 글씨판 — 같은 화면, 글씨 2/3 (2026-12-22)."""
        return FileResponse(str(ctx["static"] / "leveling-line-small.html"), media_type="text/html",
                            headers={"Cache-Control": "no-store"})

    @app.get("/leveling-tablet")
    def page_lvtab():
        """레벨링 현장 태블릿 — 지금 코일·박스·상태만 크게 (2026-12-21)."""
        return FileResponse(str(ctx["static"] / "leveling-tablet.html"), media_type="text/html",
                            headers={"Cache-Control": "no-store"})

    @app.get("/leveling-flat-tablet")
    def page_lvflattab():
        """레벨링 평탄도 현장 태블릿 — 발주사·규격·코일 ID·박스·장수 + 실시간 판 입체 + 앞·뒤 불량 (2026-12-21, /flat-now API 그대로)."""
        return FileResponse(str(ctx["static"] / "leveling-flat-tablet.html"), media_type="text/html",
                            headers={"Cache-Control": "no-store"})

    @app.get("/api/lv/rows")
    def lv_rows(request: Request, date: str = None, after: int = 0):
        day = ctx["safe_day"](date)
        try:
            b = _buf(day)
        except Exception as e:  # noqa: BLE001
            return j({"error": str(e)[:160]}, 503)
        rows = b["rows"]
        if after:
            lo, hi = 0, len(rows)
            while lo < hi:
                m = (lo + hi) // 2
                if rows[m][0] <= after:
                    lo = m + 1
                else:
                    hi = m
            rows = rows[lo:lo + 3000]
        return send(request, {"day": day, "cols": KEYS, "rows": rows, "last": b["last"]}, 200,
                    day=day, live=1 if day == _today() else 0)

    @app.get("/api/lv/lastday")
    def lv_lastday():
        def f():
            r = C["db"].q("SELECT TIMESTAMP t FROM LEVELING_DATA WHERE SPEEDPPS>0 ORDER BY ID DESC LIMIT 1")
            return {"t": str((r[0] or {}).get("t") or "")[:10] if r else ""}
        try:
            return j(C["cached"]("lv:lastday", 300, f))
        except Exception as e:  # noqa: BLE001
            return j({"error": str(e)[:160]}, 503)

    @app.get("/api/lv/erp")
    def lv_erp(request: Request, date: str = None):
        """그린ERP 작업 지시(erp_data 레벨링, 그날 포함 14일). 30초에 한 번만 조회."""
        day = ctx["safe_day"](date)
        frm = (dt.datetime.strptime(day, "%Y-%m-%d") - dt.timedelta(days=14)).strftime("%Y-%m-%d")

        def f():
            rows = C["db"].q("SELECT id,product_name p,company_name co,specification s,used_weight w,process_rule r,status st,"
                             "LEFT(work_date,10) wd,update_time ut,started_at sa FROM erp_data WHERE work_type='LEVELLING' "
                             f"AND work_date>={C['lit'](frm)} AND work_date<={C['lit'](day)} ORDER BY id")
            for r in rows:
                for k in ("ut", "sa"):
                    if r.get(k):
                        r[k] = _iso(r[k])
            return {"rows": rows}
        try:
            return send(request, C["cached"]("lv:erp:" + day, 30 if day == _today() else 3600, f))
        except Exception as e:  # noqa: BLE001
            return j({"error": str(e)[:160]}, 503)

    @app.get("/api/lv/status")
    def lv_status(request: Request, date: str = None):
        """코일 정보(고객사·규격·무게·금액·표면 검출·ERP 장수) — 기존 leveling-status 함수를 개발 PC가 대신 받아 캐시(오늘 30초, 지난 날 1시간)."""
        day = ctx["safe_day"](date)

        def f():
            req = urllib.request.Request(FN + "?mode=list&date=" + day, headers={"apikey": ANON, "Authorization": "Bearer " + ANON,
                                                                             "User-Agent": "ohs-monitor"})
            with urllib.request.urlopen(req, timeout=25) as r:
                return json.loads(r.read().decode("utf-8"))
        try:
            return send(request, C["cached"]("lv:st:" + day, 30 if day == _today() else 3600, f))
        except Exception as e:  # noqa: BLE001
            return j({"error": str(e)[:160]}, 503)

    res_path, res_lock = ctx["data"] / "coil_result.json", threading.Lock()

    def res_all():
        try:
            return json.loads(res_path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            return {}

    @app.get("/api/lv/result")
    def lv_result(date: str = None):
        """현장 결과(좋음·나쁨) — 그날 코일별. 개발 PC 파일(coil_result.json)에만 있음 (2026-12-24)."""
        with res_lock:
            try:
                return j({"rows": res_all().get(ctx["safe_day"](date), {})})
            except (OSError, ValueError) as e:
                return j({"error": str(e)[:160]}, 503)

    @app.post("/api/lv/result")
    async def lv_result_save(request: Request):
        """{date, coil, v}: v = good | bad | null(지움)."""
        try:
            b = await request.json()
            day, coil, v = ctx["safe_day"](b.get("date")), str(b.get("coil") or "")[:40], b.get("v")
        except (ValueError, AttributeError):
            return j({"error": "bad json"}, 400)
        if not coil or v not in ("good", "bad", None):
            return j({"error": "value"}, 400)
        with res_lock:
            try:
                d = res_all()              # 파일을 못 읽으면 덮어쓰지 않음
                if v:
                    d.setdefault(day, {})[coil] = {"v": v, "at": C["now_kst"]().strftime("%Y-%m-%d %H:%M:%S")}
                else:
                    d.get(day, {}).pop(coil, None)
                tmp = res_path.with_suffix(".tmp")
                tmp.write_text(json.dumps(d, ensure_ascii=False), encoding="utf-8")
                tmp.replace(res_path)
            except (OSError, ValueError) as e:
                return j({"error": str(e)[:160]}, 503)
        return j({"ok": True})

    @app.get("/api/lv/flat")
    def lv_flat(request: Request, date: str = None):
        """평탄도 장비(한줌) 측정 기록 — 그날. 오늘 20초, 지난 날 1시간 캐시."""
        day = ctx["safe_day"](date)

        def f():
            rows = C["db"].q("SELECT captured_at ts,coil_id c,final_judge j FROM flatness_plate "
                             f"WHERE captured_at>={C['lit'](day)} AND captured_at<{C['lit'](C['next_day'](day))} ORDER BY id")
            return {"cols": ["ts", "c", "j"], "rows": [[_iso(r.get("ts")), r.get("c"), r.get("j")] for r in rows]}
        try:
            return send(request, C["cached"]("lv:flat:" + day, 20 if day == _today() else 3600, f))
        except Exception as e:  # noqa: BLE001
            return j({"error": str(e)[:160]}, 503)

    def surf_raw(day):
        """그날 표면 검출(detection_alert camera_id=1). 같은 종류가 4초 안에 이어지면 1건(점수 가장 높은 장면)."""
        rows = C["db"].q("SELECT id,captured_at ts,coil_id c,box_idx b,plate_seq q,anomaly_class k,score sc,threshold th,human_label hl,"
                         "roi_x rx,roi_y ry,roi_w rw,roi_h rh FROM detection_alert WHERE camera_id=1 "
                         f"AND captured_at>={C['lit'](day)} AND captured_at<{C['lit'](C['next_day'](day))} ORDER BY captured_at LIMIT 5000")
        out, cur = [], None
        for r in rows:
            t = str(r.get("ts"))[:19].replace("T", " ")
            try:
                sec = dt.datetime.strptime(t, "%Y-%m-%d %H:%M:%S").timestamp()
            except ValueError:
                continue
            sc = float(r.get("sc") or 0)
            k = r.get("k") or ""
            if cur and cur["k"] == k and cur["c"] == r.get("c") and sec - cur["_l"] < 4:
                cur["n"] += 1
                cur["_l"] = sec
                if r.get("hl"):
                    cur["hl"] = r.get("hl")
                if sc > cur["sc"]:
                    cur.update(id=r["id"], ts=_iso(t), sc=sc, q=r.get("q"), b=r.get("b"),
                               roi=[r.get("rx"), r.get("ry"), r.get("rw"), r.get("rh")])
                continue
            cur = {"id": r["id"], "ts": _iso(t), "c": r.get("c"), "b": r.get("b"), "q": r.get("q"), "k": k, "sc": sc,
                   "th": r.get("th"), "hl": r.get("hl"), "n": 1, "_l": sec, "roi": [r.get("rx"), r.get("ry"), r.get("rw"), r.get("rh")]}
            out.append(cur)
        for o in out:
            o.pop("_l", None)
        return {"day": day, "raw": len(rows), "rows": out}

    def surf_day(day):
        """그날 검출마다 np(철판 위 표시가 아닌 까닭: belt/tape/near/ok, 없으면 None), chk(사진 확인 끝), cut(그때까지 자른 장수),
        g(같은 판으로 묶은 대표 id). 확인이 다 끝나면 기록(surfrec)에 남김."""
        base = C["cached"]("lv:surf:" + day, 15 if day == _today() else 3600, lambda: surf_raw(day))
        known = np_store.look(day, [o for o in base["rows"] if all(v is not None for v in o["roi"])])
        try:
            cuts = {c or "": v for c, v in _cut_times(day).items()}
        except Exception:  # noqa: BLE001  (장비 기록을 못 읽어도 검출은 보여 줌)
            cuts = None
        try:
            said = ctx["surf_verdicts"]([o["id"] for o in base["rows"]])
        except Exception:  # noqa: BLE001
            said = {}
        rows = [dict(o, np=known.get(o["id"]) or None, chk=int(o["id"] in known), g=o["id"],
                     cut=None if cuts is None else bisect_right(cuts.get(o["c"] or "", []), o["ts"])) for o in base["rows"]]
        mid = {o["id"]: (float(o["roi"][0]) + float(o["roi"][2]) / 2, float(o["roi"][1]) + float(o["roi"][3]) / 2) for o in rows if o["id"] in known}
        near = [o for o in rows if o["np"] == "near"]
        groups = {}
        for o in rows:
            if not o["chk"] or o["np"]:
                continue
            x, y = mid[o["id"]]
            # 판이 바뀌어도 같은 자리에 조명 반사가 잡힌 적이 있으면 그 빛줄기임(판의 흠집은 판과 함께 움직임)
            if any(abs(mid[p["id"]][0] - x) <= 0.006 and abs(mid[p["id"]][1] - y) <= 0.1 and (p["c"], p["cut"]) != (o["c"], o["cut"]) for p in near):
                o["np"] = "near"
                continue
            key = (o["c"], o["cut"]) if o["cut"] is not None else o["id"]
            groups.setdefault(key, []).append(o)
        for g in groups.values():
            top = max(g, key=lambda o: o["sc"])
            v = [said[o["id"]] for o in g if o["id"] in said]        # 같은 판의 사진 중 하나라도 사람이 확인했으면 그 판 전체에 적용(마지막 것)
            v = max(v)[1] if v else None
            for o in g:
                o["g"] = top["id"]
                if v in ("ok", "dirt", "glare"):
                    o.update(np="ok", hl="NORMAL")
                elif v == "ng":
                    o["hl"] = "DEFECT"
        pend = np_store.pending(day)
        if not pend:
            try:
                rec.save(day, [o for o in rows if o["chk"]], cuts or {}, C["now_kst"]().strftime("%Y-%m-%d %H:%M:%S"))
            except Exception as e:  # noqa: BLE001  (기록을 못 남겨도 화면은 보여 줌)
                print("[surfrec]", str(e)[:160], flush=True)
        return dict(base, rows=rows, pend=pend)

    C["surf_day"] = surf_day       # AI 헬퍼(aihelper.py)도 같은 결과를 씀

    def surf_counts():
        def f():
            frm = (ctx["now_kst"]() - dt.timedelta(days=45)).strftime("%Y-%m-%d")
            rows = C["db"].q("SELECT DATE_FORMAT(captured_at,'%Y-%m-%d') d,COUNT(*) n,SUM(anomaly_class='DEFECT') k FROM detection_alert "
                             f"WHERE camera_id=1 AND captured_at>={C['lit'](frm)} GROUP BY d ORDER BY d DESC")
            return [[r["d"], int(r["n"] or 0), int(r["k"] or 0)] for r in rows]
        return C["cached"]("lv:surfdays", 600, f)

    def surf_loop():
        """화면을 아무도 안 봐도 오늘 것을 1분마다 보고 남김. 지난 날(45일)은 라인이 쉬는 18~07시에 하루씩 채움."""
        time.sleep(40)
        while True:
            try:
                d = surf_day(_today())
                if not d["pend"]:
                    n = 0
                    while n < 5 and rec.one_photo():
                        n += 1
                        time.sleep(4)
                    if not 7 <= C["now_kst"]().hour < 18:
                        have = rec.days()
                        for day, *_ in surf_counts():
                            if day != _today() and have.get(day, (0,))[0] != SC.VER:
                                surf_day(day)
                                break
            except Exception as e:  # noqa: BLE001
                print("[surf]", str(e)[:160], flush=True)
            time.sleep(60)

    @app.on_event("startup")
    def surf_start():
        threading.Thread(target=surf_loop, name="surf-loop", daemon=True).start()

    @app.get("/api/lv/surf")
    def lv_surf(request: Request, date: str = None):
        """표면 AI 카메라 검출 — 그날. AI 검출 = 의심(사람 확인 전). 오늘 15초, 지난 날 1시간 캐시. 칸 뜻은 surf_day.
        한줌 plate_seq(q)는 약 40초마다 오르는 조각 번호라 장수가 아님 → cut(PLC)을 씀."""
        try:
            return send(request, surf_day(ctx["safe_day"](date)))
        except Exception as e:  # noqa: BLE001
            return j({"error": str(e)[:160]}, 503)

    @app.get("/api/lv/surfdays")
    def lv_surfdays(request: Request):
        """최근 45일 날짜별. [날짜, 전체, 한줌 '결함', 사진 확인이 끝났나(1/0), 불량 의심 판 수]"""
        try:
            have = rec.days()
            return send(request, {"rows": [r + [int(r[0] in have and have[r[0]][0] == SC.VER), have.get(r[0], (0, 0, 0, 0))[3]] for r in surf_counts()]})
        except Exception as e:  # noqa: BLE001
            return j({"error": str(e)[:160]}, 503)

    @app.get("/api/lv/surfrec")
    def lv_surfrec(request: Request, days: int = 45, csv: int = 0):
        """철판만 분석해 남긴 기록(개발 PC surf_plate.sqlite). coils = 코일별 수, rows = 철판 위 표시. csv=1 이면 엑셀용 파일."""
        from fastapi.responses import Response
        frm = (ctx["now_kst"]() - dt.timedelta(days=max(1, min(3650, days)))).strftime("%Y-%m-%d")
        try:
            if csv:
                return Response(content=rec.csv(frm), media_type="text/csv; charset=utf-8",
                                headers={"Content-Disposition": f'attachment; filename="surface_plate_{_today()}.csv"'})
            co, mk = rec.rows(frm)
            return send(request, {"from": frm, "coils": co, "rows": [dict(m, np="ok" if m["hl"] == "NORMAL" else None, chk=1) for m in mk]})
        except Exception as e:  # noqa: BLE001
            return j({"error": str(e)[:160]}, 503)

    @app.get("/api/lv/surfimg/{did}")
    def lv_surfimg(did: int, day: str):
        """남겨 둔 큰 사진. 없으면 한줌 사진 주소로 보냄."""
        from fastapi.responses import RedirectResponse
        p = rec.photo(ctx["safe_day"](day), did)
        return FileResponse(p, media_type="image/jpeg") if p.exists() else RedirectResponse(f"../../../det/{did}")

    @app.get("/api/lv/baseline")
    def lv_baseline(request: Request):
        """평소 속도 기준: 최근 45일 코일별 분당 판 수(가동한 분만) + ERP 규격. 6시간에 한 번만 조회."""
        def f():
            d = C["now_kst"]().date()
            frm = (d - dt.timedelta(days=45)).strftime("%Y-%m-%d")
            frm2 = (d - dt.timedelta(days=55)).strftime("%Y-%m-%d")
            # 절단 = 이송 위치가 100mm 넘게 줄어든 줄 — DB 안에서 LAG로 세고 코일별 합만 받음 (12/21: 줄을 다 받으면 30초 넘게 걸려 화면이 늦게 떴음)
            rows = C["db"].q("SELECT c, COUNT(*) n, COUNT(DISTINCT LEFT(ts,16)) m, AVG(cl) l FROM (SELECT COIL_ID c, TIMESTAMP ts, MOVELENSV mv, CUTLENSET cl, "
                             "LAG(MOVELENSV) OVER (ORDER BY ID) pm FROM LEVELING_DATA "
                             f"WHERE TIMESTAMP>={C['lit'](frm)}) x WHERE pm-mv>100 GROUP BY c HAVING COUNT(*)>=20")
            sp = [{"c": r["c"], "n": int(r["n"]), "m": int(r["m"]), "l": round(float(r.get("l") or 0)), "s": round(int(r["n"]) / max(1, int(r["m"])), 3)}
                  for r in rows if r.get("c") and set(str(r["c"])) - {"0"}]
            er = C["db"].q("SELECT product_name p, specification s, process_rule r FROM erp_data "
                           f"WHERE work_type='LEVELLING' AND work_date>={C['lit'](frm2)}")
            return {"sp": sp, "er": er}
        try:
            return send(request, C["cached"]("lv:base2", 6 * 3600, f))
        except Exception as e:  # noqa: BLE001
            return j({"error": str(e)[:160]}, 503)
