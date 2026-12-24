# -*- coding: utf-8 -*-
"""표면 AI 카메라: 철판만 분석한 결과를 남기는 곳 (2026-12-24 사용자 "철판만 분석해서 남기는것도 잊지 마")

개발 PC data/surf_plate.sqlite 에 날짜별로 남긴다(한줌 기록은 읽기만 함).
  day  = 그날 검출 몇 건을 봤고, 벨트·테이프·손과 도구·조명을 빼고 철판 위 표시가 몇 건, 몇 장이었나
  coil = 같은 내용을 코일별로(자른 장수 포함). 표시가 없던 코일도 '봤다'는 기록이 남음
  mark = 철판 위 표시 하나하나(시각, 코일, 박스, 자른 장수, 자리, 크기, 사람 확인)
  data/surf_plate/<날짜>/<id>.jpg = 그 표시의 큰 사진(한줌이 사진을 지워도 남게)
주의: 표시 0건은 '흠집 없음'이 아니라 '사진에서 찾은 것 없음'. 하얗게 날아간 자리의 흠집은 사진에 안 보인다(surfcls 참고).
"""
import csv
import io
import json
import sqlite3
import threading
import urllib.request

MARK = ["id", "day", "ts", "c", "b", "cut", "k", "sc", "th", "roi", "g", "n", "hl", "photo"]
CO = ["day", "coil", "seen", "belt", "tape", "near", "ok", "marks", "plates", "cuts"]


class Rec:
    """파일은 처음 쓸 때 만든다(배포 검사용 import에서 빈 파일이 생기지 않게)."""

    def __init__(self, root, ver, vision):
        self.root, self.ver, self.vision = root, ver, vision
        self.lock, self.db, self.last = threading.RLock(), None, {}

    def _db(self):
        if self.db is None:
            self.root.mkdir(parents=True, exist_ok=True)
            c = sqlite3.connect(str(self.root / "surf_plate.sqlite"), check_same_thread=False)
            c.execute("CREATE TABLE IF NOT EXISTS day(day TEXT PRIMARY KEY, ver INTEGER, at TEXT, seen INTEGER, belt INTEGER, tape INTEGER, "
                      "near INTEGER, ok INTEGER, marks INTEGER, plates INTEGER)")
            c.execute("CREATE TABLE IF NOT EXISTS coil(day TEXT, coil TEXT, seen INTEGER, belt INTEGER, tape INTEGER, near INTEGER, ok INTEGER, "
                      "marks INTEGER, plates INTEGER, cuts INTEGER, PRIMARY KEY(day, coil))")
            c.execute("CREATE TABLE IF NOT EXISTS mark(id INTEGER PRIMARY KEY, day TEXT, ts TEXT, c TEXT, b INTEGER, cut INTEGER, k TEXT, sc REAL, "
                      "th REAL, roi TEXT, g INTEGER, n INTEGER, hl TEXT, photo INTEGER)")
            c.commit()
            self.db = c
        return self.db

    def photo(self, day, did):
        return self.root / "surf_plate" / str(day) / f"{int(did)}.jpg"

    def save(self, day, rows, cuts, at):
        """그날 확인이 모두 끝난 결과를 통째로 바꿔 적음(내용이 같으면 쓰지 않음). 사람이 '불량 아님'으로 확인한 표시도 np='ok'로 남김."""
        coils = {c: [0] * 6 + [set()] for c in cuts}
        for r in rows:
            t = coils.setdefault(r["c"] or "", [0] * 6 + [set()])
            t[0] += 1
            i = {"belt": 1, "tape": 2, "near": 3, "ok": 4}.get(r["np"], 5)
            t[i] += 1
            if i == 5:
                t[6].add(r["g"])
        marks = [(r["id"], day, r["ts"], r["c"], r["b"], r["cut"], r["k"], r["sc"], r["th"], json.dumps(r["roi"]), r["g"], r["n"],
                  r["hl"] or ("NORMAL" if r["np"] == "ok" else None)) for r in rows if r["np"] in (None, "ok")]
        co = [(day, c, *t[:6], len(t[6]), len(cuts.get(c, []))) for c, t in sorted(coils.items()) if t[0] or len(c.strip("0")) > 0]
        sig = hash((repr(marks), repr(co)))
        with self.lock:
            if self.last.get(day) == sig:
                return
            db = self._db()
            tot = [sum(c[i] for c in co) for i in range(2, 9)]
            old = db.execute("SELECT ver,seen FROM day WHERE day=?", (day,)).fetchone()
            if old and old[0] == self.ver and old[1] > tot[0]:       # 한줌이 옛 기록을 지웠거나 사진을 못 받은 것 → 남긴 기록을 줄이지 않음
                return
            with db:
                db.execute("DELETE FROM coil WHERE day=?", (day,))
                db.execute("DELETE FROM mark WHERE day=?", (day,))
                db.executemany("INSERT OR REPLACE INTO mark VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)", [m + (int(self.photo(day, m[0]).exists()),) for m in marks])
                db.executemany("INSERT INTO coil VALUES(?,?,?,?,?,?,?,?,?,?)", co)
                db.execute("INSERT OR REPLACE INTO day VALUES(?,?,?,?,?,?,?,?,?,?)", (day, self.ver, at, *tot))
            self.last[day] = sig

    def _have(self):
        return self.db is not None or (self.root / "surf_plate.sqlite").exists()

    def days(self):
        """{날짜: (규칙 버전, 본 수, 철판 위 표시, 판 수)}"""
        with self.lock:
            return {r[0]: r[1:] for r in self._db().execute("SELECT day,ver,seen,marks,plates FROM day")} if self._have() else {}

    def rows(self, frm):
        """남긴 기록: 코일별 표, 철판 위 표시."""
        with self.lock:
            if not self._have():
                return [], []
            co = [dict(zip(CO, r)) for r in self._db().execute(f"SELECT {','.join(CO)} FROM coil WHERE day>=? ORDER BY day DESC,coil", (frm,))]
            mk = [dict(zip(MARK, r)) for r in self._db().execute(f"SELECT {','.join(MARK)} FROM mark WHERE day>=? ORDER BY ts", (frm,))]
        for m in mk:
            m["roi"] = json.loads(m["roi"])
        return co, mk

    def one_photo(self):
        """아직 안 받은 큰 사진 1장을 받아 둠. 받을 것이 없으면 False."""
        with self.lock:
            r = self._db().execute("SELECT id,day FROM mark WHERE photo=0 ORDER BY id DESC LIMIT 1").fetchone() if self._have() else None
        if not r:
            return False
        did, day = r
        val = 1
        try:
            req = urllib.request.Request(f"{self.vision}/api/leveling/detections/{int(did)}/image", headers={"User-Agent": "ohs-monitor"})
            with urllib.request.urlopen(req, timeout=30) as f:
                b = f.read()
            p = self.photo(day, did)
            p.parent.mkdir(parents=True, exist_ok=True)
            tmp = p.with_suffix(".tmp")
            tmp.write_bytes(b)
            tmp.replace(p)
        except Exception:  # noqa: BLE001  (못 받은 것은 -1: 다시 켜거나 그날 결과가 바뀌면 또 받아 봄)
            val = -1
        with self.lock, self._db() as db:
            db.execute("UPDATE mark SET photo=? WHERE id=?", (val, did))
        return True

    def csv(self, frm):
        """엑셀에서 바로 열리는 표(코일별 + 표시별)."""
        co, mk = self.rows(frm)
        f = io.StringIO()
        w = csv.writer(f)
        w.writerow(["코일별: 철판 위 표시 0건은 '흠집 없음'이 아니라 '사진에서 찾은 것 없음'입니다"])
        w.writerow(["날짜", "코일", "자른 장수", "AI 검출 확인", "빈 벨트", "테이프", "손·도구·조명", "사람이 불량 아님으로 확인", "철판 위 표시", "불량 의심 판"])
        for c in co:
            w.writerow([c["day"], c["coil"], c["cuts"], c["seen"], c["belt"], c["tape"], c["near"], c["ok"], c["marks"], c["plates"]])
        w.writerow([])
        w.writerow(["철판 위 표시"])
        w.writerow(["시각", "코일", "박스", "그때까지 자른 장수", "가로 위치(사진 왼쪽부터 %)", "세로 위치(위부터 %)", "크기(AI 면적 px)", "사람 확인", "사진 번호"])
        for m in mk:
            x, y, a, b = (float(v or 0) for v in m["roi"])
            w.writerow([m["ts"][:19].replace("T", " "), m["c"], m["b"], m["cut"], round((x + a / 2) * 100), round((y + b / 2) * 100), round(m["sc"]),
                        {"DEFECT": "불량", "NORMAL": "불량 아님"}.get(m["hl"], "확인 전"), m["id"]])
        return ("\ufeff" + f.getvalue()).encode("utf-8")
