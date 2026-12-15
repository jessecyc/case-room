"""The interview clock. Normally just the real time.

The eval harness replays a 30-minute interview in about 3 minutes, so it starts the server with
CASEROOM_SIM_CLOCK=1 and says how long each answer would have taken to speak. Without that, the
interviewer would never feel time pressure and every report would say the candidate rushed.
"""

from __future__ import annotations

import os
import time
from datetime import datetime, timezone

SIMULATED = os.environ.get("CASEROOM_SIM_CLOCK") == "1"


def iso(ms: float) -> str:
    """Milliseconds since the epoch as an ISO string, the way JavaScript writes dates."""
    dt = datetime.fromtimestamp(ms / 1000, tz=timezone.utc)
    return dt.isoformat(timespec="milliseconds").replace("+00:00", "Z")


def real_ms() -> float:
    return time.time() * 1000


def real_iso() -> str:
    return iso(real_ms())


def parse_ms(value: str) -> float:
    return datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp() * 1000


def now_ms(session: dict) -> float:
    return real_ms() + ((session.get("simOffsetMs") or 0) if SIMULATED else 0)


def now_iso(session: dict) -> str:
    return iso(now_ms(session))


def pass_time(session: dict, seconds) -> None:
    if not SIMULATED or not isinstance(seconds, (int, float)) or isinstance(seconds, bool) or not seconds > 0:
        return
    session["simOffsetMs"] = (session.get("simOffsetMs") or 0) + min(seconds, 3600) * 1000
