"""Small text helpers shared by the graph and the group room."""

from __future__ import annotations

from .markers import split_markers


def strip_markers(text: str) -> str:
    return split_markers(text)["text"]


_ACTION_MARKERS = {"set_stage": ("STAGE", "stage"), "show_exhibit": ("EXHIBIT", "exhibit_id"), "start_timer": ("TIMER", "seconds")}


def _reply_in_markers(content: list[dict], interviewer: str) -> str:
    calls = [b for b in content if b.get("type") == "tool_use"]
    spoke = any(b["name"] == "say" for b in calls)
    out = []
    speaker = interviewer
    for b in content:
        if b.get("type") == "text" and not spoke:  # next to say(), plain text was never heard
            out.append(b["text"])
        if b.get("type") != "tool_use":
            continue
        args = b.get("input") or {}
        if b["name"] == "say":
            who = args.get("speaker") or interviewer
            if who != speaker:
                out.append(f"[[AS:{who}]]")
                speaker = who
            out.append(str(args.get("text") or ""))
        elif b["name"] == "end_interview":
            out.append("[[END]]")
        elif b["name"] in _ACTION_MARKERS:
            marker, field = _ACTION_MARKERS[b["name"]]
            out.append(f"[[{marker}:{args.get(field)}]]")
    return "\n".join(x for x in out if x.strip()) or "…"


def history_in_markers(messages: list[dict], interviewer: str) -> list[dict]:
    """The conversation as the marker protocol would have written it: no tool calls, no tool results.
    A request without tools may not contain either. Stored history is left as it is."""
    out = []
    for m in messages:
        content = m["content"]
        kinds = {b.get("type") for b in content} if isinstance(content, list) else set()
        if m["role"] == "assistant" and "tool_use" in kinds:
            m = {**m, "content": _reply_in_markers(content, interviewer)}
        elif "tool_result" in kinds:
            said = "\n".join(b["text"] for b in content if b.get("type") == "text")
            m = {**m, "content": said or "[The candidate says nothing.]"}
        out.append(m)
    return out
