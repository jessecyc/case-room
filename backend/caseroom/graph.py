"""One interview turn as a LangGraph graph.

    prepare ──► demo_reply ───┐
           └──► claude_reply ─┴──► finish

prepare records what the candidate did and decides who answers; the reply nodes stream the
interviewer's words through the marker parser; finish stores the reply and closes the interview
if the interviewer said goodbye. Anything that goes wrong on the way is undone, so a failed turn
leaves no trace and can simply be sent again.

The session is the JSON document in store.py; the graph state holds it by reference. The
callback that streams events to the browser travels in the run config, not in the state.
"""

from __future__ import annotations

import asyncio
import copy
import time
from typing import Any, TypedDict

from langchain_core.runnables import RunnableConfig
from langgraph.graph import END, START, StateGraph

from . import demo
from .claude import add_usage, blocks_to_json, friendly_error, sanitize_assistant_content, stream_turn, usage_of
from .clock import now_iso, pass_time
from .markers import MarkerStream
from .prompts.interviewer import build_interviewer_system
from .store import save_session


class TurnState(TypedDict, total=False):
    session: dict
    inp: dict
    reply: dict
    ended: bool


def _emit(config: RunnableConfig):
    return config["configurable"]["emit"]


def _engine():
    from . import engine  # imported late: engine imports this module

    return engine


# ------------------------------------------------------------------ nodes


def prepare(state: TurnState, config: RunnableConfig) -> dict:
    eng = _engine()
    session, inp, emit = state["session"], state["inp"], _emit(config)
    pass_time(session, inp.get("simSeconds"))
    if inp.get("kind") == "start":
        if session.get("startedAt"):
            raise eng.InterviewError("面試已經開始了。")
        session["startedAt"] = now_iso(session)
        session["status"] = "active"
        if session["config"]["format"] != "written":
            session["clockStart"] = session["startedAt"]
        eng.set_stage(session, "opening")
    if inp.get("notesSnapshot") is not None:
        session["pad"]["notes"] = str(inp["notesSnapshot"])[:20000]
    if inp.get("kind") == "slides" and isinstance(inp.get("slides"), list):
        session["pad"]["slides"] = inp["slides"][:8]

    cand = eng.candidate_content(inp, session)
    now = now_iso(session)
    transcript = session["transcript"]
    if cand.get("event"):
        transcript.append({"id": f"t{len(transcript)}", "role": "event", "text": cand["event"], "ts": now})
    if cand.get("display") or (not cand.get("event") and not cand.get("hidden")):
        shown = cand["display"] if cand.get("display") is not None else cand["content"]
        transcript.append({"id": f"t{len(transcript)}", "role": "candidate", "text": shown, "attachment": cand.get("attachment") or None, "ts": now, "stage": session["stage"]})
    if cand.get("hidden"):
        transcript.append({"id": f"t{len(transcript)}", "role": "event", "text": "面試開始", "ts": now, "hidden": True})
    session["apiMessages"].append({"role": "user", "content": cand["content"]})

    if inp.get("kind") == "slides":
        session["phase"] = "present"
        session["clockStart"] = now
        emit({"type": "phase", "phase": "present"})
    if inp.get("kind") == "reading_done" and session["config"]["format"] == "group":
        session["phase"] = "discussion"
        emit({"type": "phase", "phase": "discussion"})

    notice = None if session.get("demo") else eng.time_notice(session)
    if notice:
        session["apiMessages"].append({"role": "system", "content": notice})
        transcript.append({"id": f"t{len(transcript)}", "role": "system", "text": notice, "ts": now, "hidden": True})

    session["busy"] = True
    reply = {"id": f"t{len(transcript)}", "role": "interviewer", "text": "", "segments": [], "exhibits": [], "ts": now_iso(session), "stage": session["stage"]}
    emit({"type": "start", "speaker": session["persona"]["name"], "demo": session.get("demo")})
    return {"reply": reply, "ended": False}


def _marker_stream(state: TurnState, emit) -> tuple[MarkerStream, dict]:
    """Speech and actions out of the reply text, applied to the session as they arrive."""
    eng = _engine()
    session, reply = state["session"], state["reply"]
    default_speaker = session["persona"]["name"]
    flags = {"ended": False, "current": None}

    def segment(speaker=None) -> dict:
        cur = flags["current"]
        if cur is None or (speaker and cur["speaker"] != speaker):
            cur = {"speaker": speaker or default_speaker, "text": ""}
            reply["segments"].append(cur)
            flags["current"] = cur
        return cur

    def on_text(t: str) -> None:
        cur = segment(flags["current"]["speaker"] if flags["current"] else None)
        cur["text"] += t
        reply["text"] += t
        emit({"type": "text", "text": t, "speaker": cur["speaker"]})

    def on_action(a: dict) -> None:
        if a["type"] == "speaker":
            flags["current"] = None
            segment(a["name"])
            emit({"type": "speaker", "name": a["name"]})
        elif a["type"] == "stage":
            eng.set_stage(session, a["stage"])
            reply["stage"] = a["stage"]
            emit({"type": "stage", "stage": a["stage"]})
            fmt = session["config"]["format"]
            if a["stage"] == "prompt" and session.get("phase") == "intro" and fmt in ("written", "group"):
                session["phase"] = "prep" if fmt == "written" else "reading"
                emit({"type": "phase", "phase": session["phase"], "pack": eng.public_session(session)["pack"]})
        elif a["type"] == "exhibit":
            ex = eng.exhibit_by_id(session.get("case"), a["id"])
            if ex and ex["id"] not in session["exhibitsShown"]:
                session["exhibitsShown"].append(ex["id"])
                reply["exhibits"].append(ex["id"])
                emit({"type": "exhibit", "exhibit": ex})
        elif a["type"] == "timer":
            emit({"type": "timer", "seconds": a["seconds"]})
        elif a["type"] == "end":
            flags["ended"] = True

    return MarkerStream(on_text, on_action), flags


async def demo_reply(state: TurnState, config: RunnableConfig) -> dict:
    session = state["session"]
    ms, flags = _marker_stream(state, _emit(config))
    script = demo.next_reply(session, state["inp"])
    await demo.stream_text(script, ms.push)
    ms.flush()
    session["apiMessages"].append({"role": "assistant", "content": script})
    return {"ended": flags["ended"]}


async def claude_reply(state: TurnState, config: RunnableConfig) -> dict:
    session = state["session"]
    ms, flags = _marker_stream(state, _emit(config))
    asked = time.perf_counter()
    first: list[int] = []

    def on_text(t: str) -> None:
        if not first:
            first.append(round((time.perf_counter() - asked) * 1000))
        ms.push(t)

    system = build_interviewer_system(session, session.get("fitQuestions") or [])
    message = await stream_turn(system, session["apiMessages"], on_text)
    ms.flush()
    session["usage"] = add_usage(session.get("usage"), usage_of(message))
    if message.stop_reason == "refusal":
        raise RuntimeError("Claude 拒絕回覆這一則（refusal）。請換個說法再送出一次。")
    session["apiMessages"].append({"role": "assistant", "content": sanitize_assistant_content(blocks_to_json(message.content))})
    session.setdefault("turnLog", []).append({
        "model": message.model, "stopReason": message.stop_reason, "firstTextMs": first[0] if first else None,
        "totalMs": round((time.perf_counter() - asked) * 1000), "usage": usage_of(message),
    })
    return {"ended": flags["ended"]}


def finish(state: TurnState, config: RunnableConfig) -> dict:
    eng = _engine()
    session, reply, emit = state["session"], state["reply"], _emit(config)
    reply["text"] = reply["text"].strip()
    reply["segments"] = [{**s, "text": s["text"].strip()} for s in reply["segments"] if s["text"].strip()]
    if reply["text"] or reply["exhibits"]:
        session["transcript"].append(reply)
    session["busy"] = False
    if state.get("ended"):
        session["status"] = "completed"
        session["endedAt"] = now_iso(session)
        eng.set_stage(session, "closing")
        emit({"type": "end"})
    save_session(session)
    emit({"type": "done", "session": eng.public_session(session)})
    return {}


def _who_answers(state: TurnState) -> str:
    return "demo_reply" if state["session"].get("demo") else "claude_reply"


def build_turn_graph():
    g = StateGraph(TurnState)
    g.add_node("prepare", prepare)
    g.add_node("demo_reply", demo_reply)
    g.add_node("claude_reply", claude_reply)
    g.add_node("finish", finish)
    g.add_edge(START, "prepare")
    g.add_conditional_edges("prepare", _who_answers, ["demo_reply", "claude_reply"])
    g.add_edge("demo_reply", "finish")
    g.add_edge("claude_reply", "finish")
    g.add_edge("finish", END)
    return g.compile()


TURN_GRAPH = build_turn_graph()

# Everything a failed turn must put back (a failed opening turn leaves the session un-started).
_UNDO_KEYS = ("startedAt", "status", "clockStart", "stage", "phase", "simOffsetMs")


async def run_turn_graph(session: dict, inp: dict, emit) -> None:
    before: dict[str, Any] = {k: session.get(k) for k in _UNDO_KEYS}
    before.update({
        "transcript": len(session["transcript"]), "apiMessages": len(session["apiMessages"]),
        "stageLog": len(session["stageLog"]), "exhibitsShown": len(session["exhibitsShown"]),
        "timeNotices": len(session["timeNotices"]), "demoState": copy.deepcopy(session.get("demoState") or {}),
    })
    try:
        await TURN_GRAPH.ainvoke({"session": session, "inp": inp}, {"configurable": {"emit": emit}})
    except BaseException as e:
        # roll back this turn so the conversation stays valid; the client restores the input
        for k in ("transcript", "apiMessages", "stageLog", "exhibitsShown", "timeNotices"):
            del session[k][before[k]:]
        for k in _UNDO_KEYS:
            session[k] = before[k]
        session["demoState"] = before["demoState"]
        session["busy"] = False
        save_session(session)
        if isinstance(e, (asyncio.CancelledError, KeyboardInterrupt, SystemExit)):
            raise
        if isinstance(e, _engine().InterviewError):
            raise
        raise _engine().InterviewError(friendly_error(e)) from e
