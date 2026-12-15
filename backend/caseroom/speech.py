"""Reads the `text` of a say(text) tool call while its JSON is still arriving, so speech streams.

The API streams a tool's input as fragments of JSON (input_json_delta). This decoder pulls the
characters of one string field out of those fragments as soon as they are complete, including
escape sequences split across fragments.
"""

from __future__ import annotations

import json
import re

_START = {name: re.compile(rf'"{name}"\s*:\s*"') for name in ("text", "speaker")}
_HEX = re.compile(r"[0-9a-fA-F]{4}")
_ESCAPES = {'"': '"', "\\": "\\", "/": "/", "b": "\b", "f": "\f", "n": "\n", "r": "\r", "t": "\t"}


class FieldStream:
    def __init__(self, field: str = "text"):
        self.raw = ""
        self.field = field
        self.pos: int | None = None  # where the field's value starts in raw, once found
        self.done = False

    def feed(self, fragment: str) -> str:
        """Add a fragment of JSON and return the newly decoded characters of the field."""
        self.raw += fragment
        if self.done:
            return ""
        if self.pos is None:
            m = _START[self.field].search(self.raw)
            if not m:
                return ""
            self.pos = m.end()
        out = []
        i = self.pos
        while i < len(self.raw):
            ch = self.raw[i]
            if ch == '"':
                self.done = True
                i += 1
                break
            if ch != "\\":
                out.append(ch)
                i += 1
                continue
            if i + 1 >= len(self.raw):
                break  # the escape is split across fragments: wait for the rest
            nxt = self.raw[i + 1]
            if nxt != "u":
                out.append(_ESCAPES.get(nxt, nxt))
                i += 2
                continue
            hex1 = self.raw[i + 2 : i + 6]
            if len(hex1) < 4:
                break
            code = int(hex1, 16) if _HEX.fullmatch(hex1) else 0xFFFD
            if 0xD800 <= code <= 0xDBFF:  # a surrogate pair needs its second half
                second = self.raw[i + 6 : i + 12]
                if len(second) < 6:
                    break
                out.append(json.loads(f'"\\u{hex1}{second}"') if second.startswith("\\u") else "�")
                i += 12 if second.startswith("\\u") else 6
                continue
            out.append(chr(code))
            i += 6
        self.pos = i
        return "".join(out)


def field_value(raw: str, field: str) -> str | None:
    """A complete string field from partial JSON, or None if it has not fully arrived."""
    m = re.search(rf'"{field}"\s*:\s*"((?:[^"\\]|\\.)*)"', raw)
    if not m:
        return None
    try:
        return json.loads(f'"{m.group(1)}"')
    except ValueError:
        return None
