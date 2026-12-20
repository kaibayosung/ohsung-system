"""판 입체 등고선(/flat-scan.html) 저장본 만들기 — 읽기만 함.

개발 PC(세이지 관리 장비)에는 아무것도 설치하거나 바꾸지 않습니다.
이미 돌고 있는 개발 PC 화면 API(/api/cut/coils·sheets·surface)를 읽어서
이 저장소의 public/flat-scan-data/ 아래 JSON 파일로 저장합니다.
그 다음 git push 하면 Vercel 연구실의 /flat-scan.html 에 나타납니다.

사용법 (사무실 PC, 저장소 폴더에서):
    python tools/export_flat_scan.py --pin 접속코드                 # 어제·오늘
    python tools/export_flat_scan.py --pin 접속코드 --date 2026-12-17
    python tools/export_flat_scan.py --pin 접속코드 --days 5         # 최근 5일
    python tools/export_flat_scan.py --pin 접속코드 --date 2026-12-17 --coil ACG2610020008

접속 코드는 환경변수 MON_PIN 으로 줘도 됩니다. 코드는 파일에 저장하지 않습니다.
고객사 이름은 공개 파일에 넣지 않습니다(화면에서 숨김 규칙과 같음).
"""
import argparse
import datetime as dt
import json
import os
import sys
import time
import urllib.parse
import urllib.request

BASE = "https://desktop-tdp9hrt.tail8d1b48.ts.net/mon"
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "public", "flat-scan-data")
KEEP = ("i", "box", "fromTop", "cut", "t", "partial", "rows", "filled", "have", "N", "nb", "binMm", "n", "nStop",
        "cov", "gap", "wd", "levels", "levelNames", "sides", "noise", "db", "regions", "max", "error")


def get(base, pin, path, **q):
    url = base.rstrip("/") + path + ("?" + urllib.parse.urlencode(q) if q else "")
    req = urllib.request.Request(url, headers={"Cookie": "mon_pin=" + pin, "User-Agent": "flat-scan-export"})
    for k in range(3):
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                return json.loads(r.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            if e.code == 401:
                sys.exit("접속 코드가 맞지 않습니다 (401).")
            if k == 2:
                raise
        except Exception:  # noqa: BLE001
            if k == 2:
                raise
        time.sleep(2)


def rnd(v):
    if isinstance(v, float):
        return round(v, 2)
    if isinstance(v, list):
        return [rnd(x) for x in v]
    if isinstance(v, dict):
        return {k: rnd(x) for k, x in v.items()}
    return v


def dump(path, obj):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, separators=(",", ":"))
    os.replace(tmp, path)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--pin", default=os.environ.get("MON_PIN", ""))
    ap.add_argument("--base", default=BASE)
    ap.add_argument("--date", action="append", help="YYYY-MM-DD (여러 번 가능)")
    ap.add_argument("--days", type=int, default=2, help="--date 가 없을 때 오늘부터 며칠")
    ap.add_argument("--coil", action="append")
    a = ap.parse_args()
    if not a.pin:
        sys.exit("--pin 접속코드 (또는 환경변수 MON_PIN) 가 필요합니다.")
    today = dt.date.today()
    days = a.date or [(today - dt.timedelta(days=k)).isoformat() for k in range(a.days)]

    idx_path = os.path.join(OUT, "index.json")
    try:
        idx = json.load(open(idx_path, encoding="utf-8"))
    except Exception:  # noqa: BLE001
        idx = {"days": {}, "pick": {}}

    for day in days:
        co = get(a.base, a.pin, "/api/cut/coils", date=day)
        if co.get("error"):
            print(day, "코일 목록 오류:", co["error"]); continue
        kept = []
        for c in co.get("coils", []):
            coil = c["coil"]
            if a.coil and coil not in a.coil:
                continue
            sh = get(a.base, a.pin, "/api/cut/sheets", coil=coil, date=day)
            sheets = sh.get("sheets") or []
            if sh.get("error") or not sheets:
                print(day, coil, "판 없음", sh.get("error", "")); continue
            meta = {k: v for k, v in (sh.get("meta") or {}).items() if k not in ("company", "customer")}
            d = os.path.join(OUT, day, coil)
            ok = 0
            for s in sheets:
                sf = get(a.base, a.pin, "/api/cut/surface", coil=coil, sheet=s["i"], date=day)
                dump(os.path.join(d, f"{s['i']}.json"), rnd({k: v for k, v in sf.items() if k in KEEP}))
                ok += 0 if sf.get("error") else 1
            dump(os.path.join(d, "sheets.json"), rnd({"meta": meta, "sheets": sheets}))
            kept.append({"coil": coil, "from": c.get("from"), "to": c.get("to"), "spec": c.get("spec"), "n": len(sheets)})
            print(day, coil, f"판 {len(sheets)}장 (입체 {ok}장) 저장")
        if kept:
            old = {x["coil"]: x for x in idx["days"].get(day, [])}
            old.update({x["coil"]: x for x in kept})
            idx["days"][day] = sorted(old.values(), key=lambda x: x.get("from") or "")
            idx["pick"][day] = max(idx["days"][day], key=lambda x: x.get("n") or 0)["coil"]
    idx["at"] = dt.datetime.now().strftime("%Y-%m-%d %H:%M")
    dump(idx_path, idx)
    print("끝. 저장 위치:", os.path.abspath(OUT), "→ git add public/flat-scan-data && git commit && git push")


if __name__ == "__main__":
    main()
