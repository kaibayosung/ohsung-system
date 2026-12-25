# -*- coding: utf-8 -*-
"""오성 통합 시스템의 자체 기록(개발 PC 파일 data/one.db). 사람이 이 화면에서 누르거나 적은 것만 담는다.

그린ERP·현장 DB·VIMS 자료는 여기로 복사하지 않는다(원본이 하나여야 숫자가 어긋나지 않음). 금액도 저장하지 않는다.
지우기는 없다: 취소·종료 시각(ended)만 적어 언제든 되돌릴 수 있게 한다. 하루 한 번 data/one_backup/ 에 사본(30일).
"""
import datetime as dt
import json
import sqlite3
import threading

SCHEMA = """
CREATE TABLE IF NOT EXISTS task(key TEXT PRIMARY KEY, first TEXT, last TEXT, state TEXT DEFAULT 'open', until TEXT, who TEXT, note TEXT, by TEXT, at TEXT, sig TEXT, body TEXT);
CREATE TABLE IF NOT EXISTS person(id INTEGER PRIMARY KEY, name TEXT NOT NULL, job TEXT, lang TEXT, can TEXT DEFAULT '{}', ended TEXT, at TEXT);
CREATE TABLE IF NOT EXISTS place(day TEXT, line TEXT, people TEXT, by TEXT, at TEXT, PRIMARY KEY(day, line));
CREATE TABLE IF NOT EXISTS leave(id INTEGER PRIMARY KEY, person INTEGER, a TEXT, b TEXT, kind TEXT, by TEXT, at TEXT, ended TEXT);
CREATE TABLE IF NOT EXISTS memo(id INTEGER PRIMARY KEY, kind TEXT, key TEXT, body TEXT, by TEXT, at TEXT, ended TEXT);
CREATE TABLE IF NOT EXISTS role(uid TEXT PRIMARY KEY, name TEXT, role TEXT, money INTEGER, by TEXT, at TEXT);
CREATE TABLE IF NOT EXISTS log(id INTEGER PRIMARY KEY, at TEXT, by TEXT, act TEXT, body TEXT);
CREATE INDEX IF NOT EXISTS memo_key ON memo(kind, key);
"""


class Store:
    def __init__(self, data, now):
        self.dir, self.now, self.lock = data, now, threading.RLock()
        data.mkdir(parents=True, exist_ok=True)
        self.c = sqlite3.connect(str(data / "one.db"), check_same_thread=False)
        self.c.row_factory = sqlite3.Row
        self.c.execute("PRAGMA journal_mode=WAL")
        self.c.executescript(SCHEMA)
        self.saved = None

    def ts(self):
        return self.now().strftime("%Y-%m-%d %H:%M:%S")

    def q(self, sql, *a):
        with self.lock:
            return [dict(r) for r in self.c.execute(sql, a).fetchall()]

    def run(self, steps, by=None, act=None, body=None):
        """여러 줄을 한 번에(하나라도 실패하면 모두 취소). act를 주면 누가 무엇을 눌렀는지 함께 남김."""
        with self.lock, self.c:
            n = None
            for sql, a in steps:
                n = self.c.execute(sql, a).lastrowid
            if act:
                self.c.execute("INSERT INTO log(at,by,act,body) VALUES(?,?,?,?)", (self.ts(), by, act, json.dumps(body, ensure_ascii=False)))
            return n

    def backup(self):
        day = self.now().strftime("%Y-%m-%d")
        if self.saved == day:
            return
        d = self.dir / "one_backup"
        d.mkdir(exist_ok=True)
        f = d / f"one-{day}.db"
        if not f.exists():
            with self.lock:
                b = sqlite3.connect(str(f))
                self.c.backup(b)
                b.close()
        old = (self.now() - dt.timedelta(days=30)).strftime("%Y-%m-%d")
        for p in d.glob("one-????-??-??.db"):
            if p.stem[4:] < old:
                p.unlink()
        self.saved = day

    # ── 할 일 ──
    def see(self, found, scope):
        """이번에 찾은 할 일을 적는다. 처음 본 날(first)이 남아 '며칠째'를 알 수 있다.
        scope(이번에 살핀 규칙 이름) 안에서 더는 안 나오는 것은 저절로 끝난 것으로 적는다."""
        t = self.ts()
        with self.lock, self.c:
            have = {r["key"]: dict(r) for r in self.c.execute("SELECT * FROM task")}
            for x in found:
                h = have.get(x["key"])
                b = json.dumps(x, ensure_ascii=False)
                if not h:
                    self.c.execute("INSERT INTO task(key,first,last,sig,body) VALUES(?,?,?,?,?)", (x["key"], x.get("since") or t[:10], t, x.get("sig"), b))
                elif h["state"] == "gone" or h["state"] == "done" and x.get("sig") != h["sig"]:
                    # 사라졌다 다시 생겼거나, '확인함' 뒤에 내용이 더 나빠졌으면 다시 올림
                    self.c.execute("UPDATE task SET state='open',first=?,last=?,sig=?,body=?,until=NULL WHERE key=?", (x.get("since") or t[:10], t, x.get("sig"), b, x["key"]))
                else:
                    self.c.execute("UPDATE task SET last=?,body=? WHERE key=?", (t, b, x["key"]))
            now = {x["key"] for x in found}
            for k, h in have.items():
                if k.split(":")[0] in scope and k not in now and h["state"] != "gone":
                    self.c.execute("UPDATE task SET state='gone',last=? WHERE key=?", (t, k))

    def tasks(self):
        """열려 있는 것 + 미뤘다가 날이 된 것."""
        day, out = self.ts()[:10], []
        for r in self.q("SELECT * FROM task WHERE state IN ('open','later') ORDER BY first"):
            if r["state"] == "later" and (r["until"] or "") > day:
                continue
            out.append(dict(json.loads(r["body"]), first=r["first"], who=r["who"], note=r["note"], noteBy=r["by"], noteAt=r["at"]))
        return out
