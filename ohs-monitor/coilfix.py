"""코일 번호 바로잡기 — 번호 없이 잘렸거나 다른 번호로 기록된 판을 실제 코일로 보이게 함(12/29 사용자: "지금 하는 작업을 어제 유창 작업에 추가로").

공장 DB는 고치지 않고, 이 PC가 읽은 PLC 줄의 코일·박스만 바꿔 보여 줌.
- coil_fix.json: 사람이 확인해 코드와 함께 올린 것
- data/coil_fix_auto.json: AI 헬퍼가 어제 작업을 이을 때, 번호가 들어가기 전에 잘린 판을 적은 것
한 줄 = {"from","to": "YYYY-MM-DD HH:MM:SS", "coil", "box"}
"""
import json
import pathlib
import threading

HERE = pathlib.Path(__file__).resolve().parent
AUTO = HERE / "data" / "coil_fix_auto.json"
_lock, _v = threading.Lock(), {"rows": None, "n": 0}


def _read(p):
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return []
    except (OSError, ValueError) as e:
        print("[coilfix]", p.name, str(e)[:120], flush=True)
        return []


def rows():
    with _lock:
        if _v["rows"] is None:
            _v["rows"] = _read(HERE / "coil_fix.json") + _read(AUTO)
        return _v["rows"]


def ver():
    return _v["n"]


def find(t):
    """그 시각의 바로잡은 (코일, 박스). 없으면 None."""
    t = str(t)[:19].replace("T", " ")
    r = next((r for r in rows() if r["from"] <= t <= r["to"]), None)
    return (r["coil"], r["box"]) if r else None


def add(frm, to, coil, box):
    rows()
    r = {"from": frm, "to": to, "coil": coil, "box": box}
    with _lock:
        a = _read(AUTO) + [r]
        AUTO.parent.mkdir(parents=True, exist_ok=True)
        tmp = AUTO.with_suffix(".tmp")
        tmp.write_text(json.dumps(a, ensure_ascii=False, indent=1), encoding="utf-8")
        tmp.replace(AUTO)
        _v["rows"] = _v["rows"] + [r]
        _v["n"] += 1
