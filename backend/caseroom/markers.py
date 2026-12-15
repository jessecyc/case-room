"""Streaming parser for the control markers the AI interviewer embeds in its speech. Mirrors server/markers.js.

Markers: [[STAGE:name]] [[EXHIBIT:id]] [[TIMER:seconds]] [[AS:Speaker Name]] [[END]]
Text outside markers is emitted as speech; markers become structured actions.
"""

from __future__ import annotations

import math
import re
from collections.abc import Callable

MARKER_RE = re.compile(r"^\[\[(STAGE|EXHIBIT|TIMER|AS|END)(?::([^\]]{0,60}))?\]\]$")
STAGES = ["opening", "fit", "prompt", "structure", "analysis", "synthesis", "qa", "closing"]


def parse_marker(raw: str) -> dict | None:
    m = MARKER_RE.match(raw)
    if not m:
        return None
    kind, arg = m.group(1), (m.group(2) or "").strip()
    if kind == "STAGE":
        stage = arg.lower()
        return {"type": "stage", "stage": stage} if stage in STAGES else None
    if kind == "EXHIBIT":
        return {"type": "exhibit", "id": arg} if arg else None
    if kind == "TIMER":
        try:
            seconds = math.floor(float(arg) + 0.5)  # JavaScript's Math.round, not banker's rounding
        except (ValueError, OverflowError):
            return None
        return {"type": "timer", "seconds": seconds} if 0 < seconds <= 3600 else None
    if kind == "AS":
        return {"type": "speaker", "name": arg} if arg else None
    if kind == "END":
        return {"type": "end"}
    return None


class MarkerStream:
    def __init__(self, on_text: Callable[[str], None], on_action: Callable[[dict], None]):
        self.buf = ""
        self.on_text = on_text
        self.on_action = on_action

    def push(self, chunk: str) -> None:
        self.buf += chunk
        self._drain(False)

    def flush(self) -> None:
        self._drain(True)
        if self.buf:
            self.on_text(self.buf)
        self.buf = ""

    def _drain(self, final: bool) -> None:
        while True:
            start = self.buf.find("[[")
            if start == -1:
                # keep a trailing "[" in case it is the start of a marker
                if not final and self.buf.endswith("["):
                    out = self.buf[:-1]
                    if out:
                        self.on_text(out)
                    self.buf = "["
                else:
                    if self.buf:
                        self.on_text(self.buf)
                    self.buf = ""
                return
            if start > 0:
                self.on_text(self.buf[:start])
                self.buf = self.buf[start:]
            end = self.buf.find("]]")
            if end == -1:
                if not final and len(self.buf) < 80:
                    return  # wait for the rest of the marker
                # not a marker: release the brackets as text
                self.on_text("[[")
                self.buf = self.buf[2:]
                continue
            raw = self.buf[: end + 2]
            action = parse_marker(raw)
            if action:
                self.on_action(action)
            else:
                self.on_text(raw)
            self.buf = self.buf[end + 2 :]
            # swallow a newline directly after a marker so markers don't leave blank lines
            if action and self.buf.startswith("\n"):
                self.buf = self.buf[1:]


def split_markers(text: str) -> dict:
    """Strip markers from a complete string (used for transcripts / demo mode)."""
    parts: list[str] = []
    actions: list[dict] = []
    ms = MarkerStream(parts.append, actions.append)
    ms.push(text)
    ms.flush()
    return {"text": "".join(parts), "actions": actions}
