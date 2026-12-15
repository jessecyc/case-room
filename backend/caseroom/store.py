"""File-based persistence for interview sessions and drill attempts. Mirrors server/store.js.

The files are the same JSON the Node server writes, so either backend can open the other's sessions.
"""

from __future__ import annotations

import json
import re
import secrets
from datetime import datetime

from .clock import parse_ms, real_iso
from .config import DRILL_LOG, SESSIONS_DIR

_cache: dict[str, dict] = {}


def new_id(prefix: str = "s") -> str:
    return f"{prefix}-{datetime.now().strftime('%Y%m%d')}-{secrets.token_hex(4)}"


def _file(sid: str):
    return SESSIONS_DIR / f"{re.sub(r'[^a-zA-Z0-9-]', '', sid)}.json"


def save_session(s: dict) -> dict:
    s["updatedAt"] = real_iso()
    _cache[s["id"]] = s
    _file(s["id"]).write_text(json.dumps(s, ensure_ascii=False, indent=1), encoding="utf-8")
    return s


def get_session(sid: str) -> dict | None:
    if sid in _cache:
        return _cache[sid]
    f = _file(sid)
    if not f.exists():
        return None
    s = json.loads(f.read_text(encoding="utf-8"))
    s["busy"] = False  # a turn interrupted by a server restart must not block the session
    _cache[sid] = s
    return s


def delete_session(sid: str) -> None:
    _cache.pop(sid, None)
    f = _file(sid)
    if f.exists():
        f.unlink()


def list_sessions() -> list[dict]:
    out = []
    for f in SESSIONS_DIR.glob("*.json"):
        try:
            s = get_session(f.stem)
            if s:
                out.append(summarize(s))
        except (OSError, ValueError) as e:
            print(f"[store] unreadable session {f.name} {e}")
    return sorted(out, key=lambda x: x["createdAt"], reverse=True)


def summarize(s: dict) -> dict:
    ev = s.get("evaluation")
    done = s["status"] in ("completed", "evaluated")
    shown = s["config"].get("caseChosen") or done
    case = s.get("case") or {}
    duration = None
    if s.get("startedAt") and s.get("endedAt"):
        duration = round((parse_ms(s["endedAt"]) - parse_ms(s["startedAt"])) / 1000)
    return {
        "id": s["id"],
        "createdAt": s["createdAt"],
        "updatedAt": s.get("updatedAt"),
        "status": s["status"],
        "unfinished": s["status"] == "active",
        "restarts": s.get("restarts") or 0,
        "format": s["config"]["format"],
        "firmId": s["config"]["firmId"],
        "firmName": (s.get("firm") or {}).get("name", ""),
        "language": s["config"]["language"],
        "mode": s["config"]["mode"],
        "demo": bool(s.get("demo")),
        "caseId": case.get("id"),
        # a randomly drawn case stays hidden until the interview is finished (no spoilers on restart)
        "caseTitle": case.get("title") if shown else None,
        "caseType": case.get("caseType") if shown else None,
        "durationSec": duration,
        "overall": (ev or {}).get("overall", {}).get("score") if ev else None,
        "verdict": (ev or {}).get("overall", {}).get("verdict") if ev else None,
        "evalDemo": bool((ev or {}).get("demo")),
        "headline": (ev or {}).get("overall", {}).get("headline") if ev else None,
        "dimensions": [{"key": d["key"], "name": d["name"], "score": d["score"], "improvement": d.get("improvement")} for d in (ev or {}).get("dimensions", [])],
        "practicePlan": [{"drill": p["drill"], "focus": p["focus"]} for p in (ev or {}).get("practicePlan", [])],
        "hintsUsed": s.get("hintsUsed") or 0,
    }


# ---- drill attempts: a single JSON-lines log
def log_drill(entry: dict) -> None:
    with open(DRILL_LOG, "a", encoding="utf-8") as f:
        f.write(json.dumps({**entry, "at": real_iso()}, ensure_ascii=False) + "\n")


def read_drill_log(limit: int = 200) -> list[dict]:
    if not DRILL_LOG.exists():
        return []
    lines = [line for line in DRILL_LOG.read_text(encoding="utf-8").strip().split("\n") if line]
    out = []
    for line in lines[-limit:]:
        try:
            out.append(json.loads(line))
        except ValueError:
            pass
    return list(reversed(out))
