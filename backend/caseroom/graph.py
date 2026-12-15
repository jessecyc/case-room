"""One interview turn as a LangGraph graph.

                ┌──► demo_reply ───────────────┐
    prepare ────┼──► claude_reply ─────────────┼──► finish
                └──► direct ──► speak ◄─┐      │
                                  └─────┴──────┘
                                  (next speaker)

- prepare records what the candidate did and decides who answers.
- demo_reply plays the scripted interviewer (no API key).
- claude_reply is the interviewer. It acts through validated tool calls (say, set_stage,
  show_exhibit, start_timer, end_interview); text markers still work as a fallback.
- direct and speak are the group case: a director picks who speaks, then each person is a separate
  call that knows only what that person knows (group.py).
- finish stores the reply and closes the interview if it ended.

Anything that goes wrong on the way is undone, so a failed turn leaves no trace and can be sent again.
The session is the JSON document in store.py; the graph state holds it by reference. The callback
that streams events to the browser travels in the run config, not in the state.

Environment switches (both default to the new behaviour):
  CASEROOM_ACTIONS=markers   the interviewer writes [[MARKERS]] instead of calling tools
  CASEROOM_AGENTS=single     one model voices the whole group room, as on the Node server
Markers are also used whenever tools cannot be: see acts_through_tools().
"""

from __future__ import annotations

import asyncio
import copy
import json
import os
import time
from typing import Any, TypedDict

from langchain_core.runnables import RunnableConfig
from langgraph.graph import END, START, StateGraph

from . import demo, group
from .claude import add_usage, blocks_to_json, friendly_error, sanitize_assistant_content, stream_events, usage_of
from .clock import now_iso, pass_time
from .config import get_settings, referral
from .markers import STAGES, MarkerStream
from .prompts.interviewer import build_interviewer_system, interviewer_tools, to_tools_mode
from .speech import FieldStream, field_value
from .store import save_session
from .text_tools import history_in_markers


def actions_mode() -> str:
    return os.environ.get("CASEROOM_ACTIONS", "tools")


def acts_through_tools(session: dict) -> bool:
    """Tool calls, unless something on the way cannot carry them:
    - the referral relay refuses every request with tools, so a code can only ever pay for interviews
    - one model voicing a whole group room switches speakers with [[AS:Name]], which say() has no field for"""
    return actions_mode() == "tools" and not referral() and session["config"]["format"] != "group"


def agents_mode() -> str:
    return os.environ.get("CASEROOM_AGENTS", "multi")


class TurnState(TypedDict, total=False):
    session: dict
    inp: dict
    reply: dict
    ended: bool
    notice: str | None
    queue: list[dict]  # group case: who speaks next, and why
    after: list[dict]  # group case: actions to apply once everyone has spoken
    waited_ms: int | None  # group case: how long the candidate has waited with nobody speaking yet; None once someone has


def _emit(config: RunnableConfig):
    return config["configurable"]["emit"]


def _engine():
    from . import engine  # imported late: engine imports this module

    return engine


class Room:
    """The reply being built: speech segments per speaker, plus the actions they take."""

    def __init__(self, state: TurnState, emit):
        self.session, self.reply, self.emit = state["session"], state["reply"], emit
        self.default_speaker = self.session["persona"]["name"]
        self.current: dict | None = None
        self.ended = False

    def _segment(self, speaker: str | None = None) -> dict:
        if self.current is None or (speaker and self.current["speaker"] != speaker):
            self.current = {"speaker": speaker or self.default_speaker, "text": ""}
            self.reply["segments"].append(self.current)
        return self.current

    def text(self, t: str) -> None:
        cur = self._segment(self.current["speaker"] if self.current else None)
        cur["text"] += t
        self.reply["text"] += t
        self.emit({"type": "text", "text": t, "speaker": cur["speaker"]})

    def speaker(self, name: str) -> None:
        self.current = None
        self._segment(name)
        self.emit({"type": "speaker", "name": name})

    def act(self, a: dict) -> None:
        eng = _engine()
        session = self.session
        if a["type"] == "speaker":
            self.speaker(a["name"])
        elif a["type"] == "stage" and a.get("stage") in STAGES:
            eng.set_stage(session, a["stage"])
            self.reply["stage"] = a["stage"]
            self.emit({"type": "stage", "stage": a["stage"]})
            fmt = session["config"]["format"]
            if a["stage"] == "prompt" and session.get("phase") == "intro" and fmt in ("written", "group"):
                session["phase"] = "prep" if fmt == "written" else "reading"
                self.emit({"type": "phase", "phase": session["phase"], "pack": eng.public_session(session)["pack"]})
        elif a["type"] == "exhibit":
            ex = eng.exhibit_by_id(session.get("case"), a.get("id"))
            if ex and ex["id"] not in session["exhibitsShown"]:
                session["exhibitsShown"].append(ex["id"])
                self.reply["exhibits"].append(ex["id"])
                self.emit({"type": "exhibit", "exhibit": ex})
        elif a["type"] == "timer" and isinstance(a.get("seconds"), int) and 0 < a["seconds"] <= 3600:
            self.emit({"type": "timer", "seconds": a["seconds"]})
        elif a["type"] == "end":
            self.ended = True

    def markers(self, actions: bool = True) -> MarkerStream:
        return MarkerStream(self.text, self.act if actions else (lambda _a: None))


# ------------------------------------------------------------------ prepare


def _tool_results(session: dict) -> list[dict]:
    """Every tool call in the interviewer's last reply needs a result before the conversation goes on."""
    last = session["apiMessages"][-1] if session["apiMessages"] else None
    if not last or last["role"] != "assistant" or not isinstance(last["content"], list):
        return []
    return [{"type": "tool_result", "tool_use_id": b["id"], "content": "ok"} for b in last["content"] if b.get("type") == "tool_use"]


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
    results = _tool_results(session)
    content: Any = cand["content"]
    if results:
        content = results + ([{"type": "text", "text": cand["content"]}] if cand["content"] else [])
    session["apiMessages"].append({"role": "user", "content": content})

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
    return {"reply": reply, "ended": False, "notice": notice}


def _who_answers(state: TurnState) -> str:
    session = state["session"]
    if session.get("demo"):
        return "demo_reply"
    if session["config"]["format"] == "group" and session.get("case", {}).get("groupCase") and agents_mode() == "multi":
        return "direct"
    return "claude_reply"


# ------------------------------------------------------------------ the scripted interviewer (no key)


async def demo_reply(state: TurnState, config: RunnableConfig) -> dict:
    session = state["session"]
    room = Room(state, _emit(config))
    ms = room.markers()
    script = demo.next_reply(session, state["inp"])
    await demo.stream_text(script, ms.push)
    ms.flush()
    session["apiMessages"].append({"role": "assistant", "content": script})
    return {"ended": room.ended}


# ------------------------------------------------------------------ the AI interviewer


class _ToolCall:
    def __init__(self, name: str):
        self.name = name
        self.raw = ""
        self.speech = FieldStream("text")
        self.held = ""  # decoded, but not spoken yet because we do not know by whom
        self.spoken = ""
        self.started = False


def _start_saying(room: Room, call: _ToolCall, speaker: str | None) -> None:
    """A new utterance: switch speaker if someone else talks, otherwise leave a pause after the last one.
    A call that names nobody is the main interviewer, also right after a panelist spoke."""
    call.started = True
    speaker = str(speaker or "").strip() or room.default_speaker
    if speaker != (room.current["speaker"] if room.current else room.default_speaker):
        room.speaker(speaker)
    elif room.reply["text"].strip():
        room.text("\n\n")


def _finish_call(room: Room, call: _ToolCall) -> None:
    try:
        args = json.loads(call.raw or "{}")
    except ValueError:
        args = {}
    if call.name == "say":
        full = str(args.get("text") or "") or call.spoken + call.held
        if not call.started and full:
            _start_saying(room, call, args.get("speaker"))
        if full.startswith(call.spoken) and len(full) > len(call.spoken):
            room.text(full[len(call.spoken) :])  # anything the live decoder had not released yet
    elif call.name == "set_stage":
        room.act({"type": "stage", "stage": args.get("stage")})
    elif call.name == "show_exhibit":
        room.act({"type": "exhibit", "id": args.get("exhibit_id")})
    elif call.name == "start_timer":
        try:
            room.act({"type": "timer", "seconds": int(args.get("seconds"))})
        except (TypeError, ValueError):
            pass
    elif call.name == "end_interview":
        room.act({"type": "end"})


async def claude_reply(state: TurnState, config: RunnableConfig) -> dict:
    session = state["session"]
    room = Room(state, _emit(config))
    ms = room.markers()  # plain text from the model still works, markers and all
    tools = interviewer_tools(session) if acts_through_tools(session) else None
    system = build_interviewer_system(session, session.get("fitQuestions") or [])
    messages = session["apiMessages"]
    if tools:
        system = to_tools_mode(system)
    else:
        messages = history_in_markers(messages, room.default_speaker)  # earlier turns may have used tools, e.g. before a referral code was entered
    panel = bool(tools) and "speaker" in tools[0]["input_schema"]["properties"]
    asked = time.perf_counter()
    first: list[int] = []
    calls: dict[int, _ToolCall] = {}
    used: list[str] = []
    message = None

    aside = ""  # plain text written next to tool calls

    def heard() -> None:
        if not first:
            first.append(round((time.perf_counter() - asked) * 1000))

    async for ev in stream_events(system, messages, tools):
        if isinstance(ev, tuple):
            message = ev[1]
            continue
        if ev.type == "content_block_start" and ev.content_block.type == "tool_use":
            calls[ev.index] = _ToolCall(ev.content_block.name)
            used.append(ev.content_block.name)
        elif ev.type == "content_block_delta":
            if ev.delta.type == "text_delta" and tools:
                aside += ev.delta.text  # spoken only if the reply has no say() at all
            elif ev.delta.type == "text_delta":
                heard()
                ms.push(ev.delta.text)
            elif ev.delta.type == "input_json_delta" and ev.index in calls and calls[ev.index].name == "say":
                call = calls[ev.index]
                call.raw += ev.delta.partial_json
                call.held += call.speech.feed(ev.delta.partial_json)
                if call.held and not call.started:
                    # JSON fields come in any order: with a panel, wait until we know who is talking.
                    # If nobody is named, _finish_call speaks it as the main interviewer.
                    who = field_value(call.raw, "speaker") if panel else None
                    if panel and who is None:
                        continue
                    _start_saying(room, call, who)
                if call.held:
                    heard()
                    room.text(call.held)
                    call.spoken, call.held = call.spoken + call.held, ""
            elif ev.delta.type == "input_json_delta" and ev.index in calls:
                calls[ev.index].raw += ev.delta.partial_json
        elif ev.type == "content_block_stop" and ev.index in calls:
            call = calls.pop(ev.index)
            if call.held:
                heard()
            _finish_call(room, call)
    # Next to say(), plain text is the model thinking aloud ("One follow-up on risk, then Q&A."), not
    # something the interviewer would say. Without any say() it is the reply, markers and all.
    if aside.strip() and "say" not in used:
        heard()
        ms.push(aside)
    ms.flush()
    session["usage"] = add_usage(session.get("usage"), usage_of(message))
    if message.stop_reason == "refusal":
        raise RuntimeError("Claude 拒絕回覆這一則（refusal）。請換個說法再送出一次。")
    session["apiMessages"].append({"role": "assistant", "content": sanitize_assistant_content(blocks_to_json(message.content))})
    session.setdefault("turnLog", []).append({
        "model": message.model, "stopReason": message.stop_reason, "firstTextMs": first[0] if first else None,
        "totalMs": round((time.perf_counter() - asked) * 1000), "usage": usage_of(message), "actions": "tools" if tools else "markers", "tools": used,
        **({"unspoken": aside.strip()} if aside.strip() and "say" in used else {}),
    })
    return {"ended": room.ended}


# ------------------------------------------------------------------ the group room


async def direct(state: TurnState, config: RunnableConfig) -> dict:
    session, inp = state["session"], state["inp"]
    kind = inp.get("kind")
    after: list[dict] = []
    if kind == "start":
        queue = [{"name": group.assessor_name(session), "purpose": "opening"}] + [{"name": t["name"], "purpose": "intro"} for t in group.teammates(session)]
        after = [{"type": "stage", "stage": "prompt"}, {"type": "timer", "seconds": session["case"]["groupCase"]["readMinutes"] * 60}]
        return {"queue": queue, "after": after, "waited_ms": 0}
    if kind == "reading_done":
        Room(state, _emit(config)).act({"type": "stage", "stage": "analysis"})
        asked = time.perf_counter()
        names, call = await group.direct(session, state["reply"], "", state.get("notice"), only_teammate=True)
        took = round((time.perf_counter() - asked) * 1000)
        _log_call(session, call, "director", None, took)
        return {"queue": [{"name": group.assessor_name(session), "purpose": "open_discussion"}] + [{"name": n, "purpose": "turn"} for n in names], "after": [], "waited_ms": took}
    clock_says = _assessor_cue(session["stage"], state.get("notice") or "")
    if clock_says:
        return {"queue": [{"name": group.assessor_name(session), "purpose": clock_says}], "after": [], "waited_ms": 0}
    latest = "(stays silent)" if kind == "silence" else str(inp.get("text") or "")
    asked = time.perf_counter()
    names, call = await group.direct(session, state["reply"], latest, state.get("notice"))
    took = round((time.perf_counter() - asked) * 1000)
    _log_call(session, call, "director", None, took)
    return {"queue": [{"name": n, "purpose": "turn"} for n in names], "after": [], "waited_ms": took}


def _assessor_cue(stage: str, notice: str) -> str | None:
    """Time calls and the questions at the end are the assessor's job, so then it is the assessor who speaks."""
    if stage != "closing" and "close the interview now" in notice:
        return "wrap_up"
    if stage == "analysis" and any(s in notice for s in ("discussion time is up", "Move to the synthesis", "Time is up")):
        return "call_time"
    if stage in ("synthesis", "qa") and "Time is up" in notice:
        return "last_word"
    if stage == "qa":
        return "turn"  # the questions are for the candidate: teammates do not answer for them
    return None


class _DropOwnName:
    """People sometimes begin with their own name ("Mei：好…"), which the speaker label already shows."""

    def __init__(self, name: str):
        self.prefixes = (f"{name}:", f"{name}：")
        self.buf = ""
        self.done = False

    def feed(self, text: str) -> str:
        if self.done:
            return text
        self.buf += text
        b = self.buf.lstrip()
        for p in self.prefixes:
            if b.startswith(p):
                self.done = True
                return b[len(p):].lstrip()
        if any(p.startswith(b) for p in self.prefixes):
            return ""  # could still turn into the name: wait for more
        self.done = True
        return b


def _log_call(session: dict, call: dict, who: str, first_ms: int | None = None, total_ms: int | None = None, **extra) -> None:
    """firstTextMs means the same on every row of every backend: how long the candidate waited, after their
    own turn, to hear anybody. So only the first person to speak in a turn has one."""
    if not call:
        return
    session["usage"] = add_usage(session.get("usage"), call["usage"])
    session.setdefault("turnLog", []).append({"model": call["model"], "agent": who, "firstTextMs": first_ms, "totalMs": total_ms, "usage": call["usage"], **extra})


async def speak(state: TurnState, config: RunnableConfig) -> dict:
    session = state["session"]
    queue = list(state.get("queue") or [])
    person = queue.pop(0)
    room = Room(state, _emit(config))
    room.speaker(person["name"])
    is_assessor = person["name"] == group.assessor_name(session)
    ms = room.markers(actions=is_assessor)  # only the assessor moves the stages or ends the exercise
    system, messages = group.agent_request(session, state["reply"], person["name"], person["purpose"])
    asked = time.perf_counter()
    first: list[int] = []
    message = None
    model = None if is_assessor else group.teammate_model(get_settings()["model"])
    own_name = _DropOwnName(person["name"])
    async for ev in stream_events(system, messages, effort="low", max_tokens=4000, model=model):
        if isinstance(ev, tuple):
            message = ev[1]
        elif ev.type == "content_block_delta" and ev.delta.type == "text_delta":
            if not first:
                first.append(round((time.perf_counter() - asked) * 1000))
            ms.push(own_name.feed(ev.delta.text))
    ms.push(own_name.buf.lstrip() if not own_name.done else "")
    ms.flush()
    if message.stop_reason == "refusal":
        raise RuntimeError("Claude 拒絕回覆這一則（refusal）。請換個說法再送出一次。")
    took = round((time.perf_counter() - asked) * 1000)
    waited = state.get("waited_ms")
    call = {"model": message.model, "usage": usage_of(message)}
    if waited is None:  # someone already spoke this turn: this is a pause between speakers, not the candidate's wait
        _log_call(session, call, person["name"], None, took, gapMs=first[0] if first else None)
    else:
        _log_call(session, call, person["name"], waited + first[0] if first else None, took)
        waited = None if first else waited + took
    # The assessor's goodbye ends the exercise even if the end marker was left out.
    ended = state.get("ended") or room.ended or (is_assessor and session["stage"] == "closing")
    if is_assessor and (ended or session["stage"] == "qa"):
        queue = []  # the questions are for the candidate, and nobody talks after the goodbye
    if not queue:
        for a in state.get("after") or []:
            room.act(a)
        session["apiMessages"].append({"role": "assistant", "content": group.transcript_markers(state["reply"])})
    return {"queue": queue, "ended": ended, "waited_ms": waited}


def _more_speakers(state: TurnState) -> str:
    return "speak" if state.get("queue") else "finish"


# ------------------------------------------------------------------ finish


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


def build_turn_graph():
    g = StateGraph(TurnState)
    for name, node in (("prepare", prepare), ("demo_reply", demo_reply), ("claude_reply", claude_reply), ("direct", direct), ("speak", speak), ("finish", finish)):
        g.add_node(name, node)
    g.add_edge(START, "prepare")
    g.add_conditional_edges("prepare", _who_answers, ["demo_reply", "claude_reply", "direct"])
    g.add_edge("demo_reply", "finish")
    g.add_edge("claude_reply", "finish")
    g.add_edge("direct", "speak")
    g.add_conditional_edges("speak", _more_speakers, ["speak", "finish"])
    g.add_edge("finish", END)
    return g.compile()


TURN_GRAPH = build_turn_graph()

# Everything a failed turn must put back (a failed opening turn leaves the session un-started).
# Token usage and the per-call log are kept: a failed call still cost money.
_UNDO_KEYS = ("startedAt", "status", "clockStart", "stage", "phase", "simOffsetMs")


async def run_turn_graph(session: dict, inp: dict, emit) -> None:
    before: dict[str, Any] = {k: copy.deepcopy(session.get(k)) for k in _UNDO_KEYS}
    before.update({
        "transcript": len(session["transcript"]), "apiMessages": len(session["apiMessages"]),
        "stageLog": len(session["stageLog"]), "exhibitsShown": len(session["exhibitsShown"]),
        "timeNotices": len(session["timeNotices"]),
        "demoState": copy.deepcopy(session.get("demoState") or {}),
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
