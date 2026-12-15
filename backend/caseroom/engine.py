"""Interview sessions: creation, restarts, the public view, hints, ending and evaluation. Mirrors server/engine.js.

A live turn is a LangGraph graph (graph.py); this module holds everything around it.
"""

from __future__ import annotations

import copy
import math
import random
from typing import TypedDict

from langgraph.graph import END, START, StateGraph

from . import demo
from .claude import add_usage, friendly_error, is_api_ready, structured_call, text_call
from .clock import now_iso, now_ms, parse_ms, real_iso, real_ms
from .config import get_settings
from .library import all_cases, drill_bank, get_case, get_firm, sizing_case
from .prompts.evaluator import EvaluationSchema, build_evaluator_system, build_evaluator_user
from .prompts.interviewer import fnv_hash, make_persona
from .prompts.support import build_coach_system, build_coach_user
from .report_checks import problems as report_problems
from .store import get_session, new_id, save_session


class InterviewError(Exception):
    """A problem the person should read (shown as the error message, HTTP 400)."""


FORMATS = ["interviewer_led", "candidate_led", "written", "group", "fit", "async_video", "market_sizing"]
NO_CASE_FORMATS = ["fit", "async_video"]
SIZING = "market_sizing"  # an estimation interview: one question from the market-sizing bank


def seeded_shuffle(items: list, seed: int) -> list:
    """The Node server's shuffle, step for step, so a session draws the same fit questions on either backend."""
    a = list(items)
    s = seed or 1
    for i in range(len(a) - 1, 0, -1):
        s = ((s ^ (s >> 15)) * 2246822507) & 0xFFFFFFFF
        j = s % (i + 1)
        a[i], a[j] = a[j], a[i]
    return a


FALLBACK_FIT = [
    {"id": "f1", "category": "why_consulting", "question": {"zh": "為什麼想做顧問？", "en": "Why consulting?"}, "probes": ["Why now?", "What else are you considering?"]},
    {"id": "f2", "category": "leadership", "question": {"zh": "談一個你帶領團隊克服困難的經驗。", "en": "Tell me about a time you led a team through a difficult situation."}, "probes": ["What exactly did you do?", "What did the others say?", "What would you do differently?"]},
    {"id": "f3", "category": "pei_personal_impact", "question": {"zh": "談一次你說服一個原本反對你的人的經驗。", "en": "Tell me about a time you convinced someone who initially disagreed with you."}, "probes": ["What did they say exactly?", "Why did you choose that approach?", "How did you feel?"]},
]


def pick_fit_questions(firm: dict, session_id: str) -> list[dict]:
    bank = drill_bank("fit_questions")
    pool_all = bank or FALLBACK_FIT
    if firm["id"] == "mckinsey":
        prefs = ["pei_"]
    elif firm.get("group") == "外商策略職":
        prefs = ["amazon_lp", "leadership", "teamwork", "motivation", "resume"]
    else:
        prefs = ["why_", "leadership", "teamwork", "failure", "strengths", "resume", "motivation", "pei_"]
    matched = [q for q in pool_all if any(str(q.get("category")).startswith(p) for p in prefs)]
    pool = matched if len(matched) >= 4 else pool_all
    return seeded_shuffle(pool, fnv_hash(session_id))[:6]


def pick_case(fmt: str, firm: dict, case_id, exclude_id=None) -> dict:
    if case_id and case_id != "random":
        c = get_case(case_id)
        if not c:
            raise InterviewError("找不到指定的案例。")
        if fmt not in c["formats"]:
            raise InterviewError("這個案例不支援所選的面試形式，請換一個案例或形式。")
        return c
    candidates = [c for c in all_cases() if fmt in c["formats"]]
    if not candidates:
        raise InterviewError("題庫裡沒有支援這個形式的案例，請先到「題庫」用 AI 產生一個。")
    fresh = [c for c in candidates if c["id"] != exclude_id] if len(candidates) > 1 else candidates
    preferred = [c for c in fresh if firm["id"] in c["firmFit"]]
    pool = preferred or fresh
    return random.choice(pool)


def pick_sizing(question_id, exclude_id=None) -> dict:
    bank = drill_bank("market_sizing")
    if question_id and question_id != "random":
        item = next((x for x in bank if x["id"] == question_id), None)
        if not item:
            raise InterviewError("找不到指定的估算題目。")
        return sizing_case(item)
    if not bank:
        raise InterviewError("估算題庫是空的。")
    pool = [x for x in bank if x["id"] != exclude_id] if len(bank) > 1 else bank
    return sizing_case(random.choice(pool))


def pick_for(fmt: str, firm: dict, case_id, exclude_id=None) -> dict | None:
    if fmt == SIZING:
        return pick_sizing(case_id, exclude_id)
    return None if fmt in NO_CASE_FORMATS else pick_case(fmt, firm, case_id, exclude_id)


def _number(v, default):
    try:
        n = float(v)
        return n if n == n and n not in (math.inf, -math.inf) and n != 0 else default
    except (TypeError, ValueError):
        return default


def _clean_case(c: dict | None) -> dict | None:
    if not c:
        return None
    out = copy.deepcopy(c)
    out.pop("_source", None)
    return out


def create_session(inp: dict) -> dict:
    settings = get_settings()
    firm = get_firm(inp.get("firmId"))
    fmt = inp.get("format") if inp.get("format") in FORMATS else firm["defaultFormat"]
    sid = new_id("s")
    c = pick_for(fmt, firm, inp.get("caseId"))
    allows_fit = fmt in ("interviewer_led", "candidate_led")
    try:
        difficulty = int(inp.get("difficultyStyle"))
    except (TypeError, ValueError):
        difficulty = 0
    config = {
        "format": fmt,
        "firmId": firm["id"],
        "caseId": c["id"] if c else None,
        "caseChosen": bool(inp.get("caseId") and inp.get("caseId") != "random"),
        "language": inp.get("language") if inp.get("language") in ("zh", "en", "mixed") else "zh",
        "mode": "practice" if inp.get("mode") == "practice" else "real",
        "includeFit": bool(inp.get("includeFit")) if allows_fit else False,
        "fitMinutes": min(25, max(5, _number(inp.get("fitMinutes"), firm.get("fitMinutesDefault") or 10))),
        "durationMin": min(90, max(15, _number(inp.get("durationMin"), 15 if fmt == SIZING else firm.get("defaultDuration") or 45))),
        "round": "final" if inp.get("round") == "final" else "first",
        "difficultyStyle": difficulty if difficulty in (1, 2, 3) else 2,
        "candidateName": settings.get("candidateName") or "",
        "voice": bool(inp.get("voice")),
    }
    for k in ("fitMinutes", "durationMin"):
        if isinstance(config[k], float) and config[k].is_integer():
            config[k] = int(config[k])
    session = {
        "id": sid,
        "createdAt": real_iso(),
        "status": "ready",
        "demo": not is_api_ready(),
        "config": config,
        "firm": firm,
        "persona": make_persona(sid, firm, config),
        "case": _clean_case(c),
        "fitQuestions": pick_fit_questions(firm, sid),
        "restarts": 0,
    }
    reset_progress(session)
    if fmt == "async_video":
        session["asyncQuestions"] = build_async_questions(session)
    return save_session(session)


def reset_progress(session: dict) -> None:
    """Everything that a run of the interview produces; cleared when a session (re)starts from zero."""
    fmt = session["config"]["format"]
    session.update({
        "status": "ready",
        "apiMessages": [],
        "transcript": [],
        "stage": "opening",
        "stageLog": [],
        "exhibitsShown": [],
        "phase": "intro" if fmt in ("written", "group") else "recording" if fmt == "async_video" else None,
        "pad": {"notes": "", "slides": []},
        "usage": {},
        "hintsUsed": 0,
        "timeNotices": [],
        "startedAt": None,
        "endedAt": None,
        "clockStart": None,
        "evaluation": None,
        "busy": False,
        "demoState": {"step": "start", "q": 0, "probe": 0, "round": 0},
        "simOffsetMs": 0,
        "turnLog": [],  # one row per AI reply: which model answered, how fast, how many tokens
    })


def is_unfinished(s: dict) -> bool:
    return s["status"] == "active"


def restart_session(session_id: str) -> dict:
    """Unfinished interviews are treated as never started: opening one again resets it to the very
    beginning. A randomly drawn case is replaced by a different one (the candidate has already
    heard the old prompt); a case the candidate picked is kept."""
    session = get_session(session_id)
    if not session:
        raise InterviewError("找不到這場面試。")
    if session["status"] in ("completed", "evaluated"):
        raise InterviewError("這場面試已經結束，不能重新開始。")
    if session.get("case") and not session["config"].get("caseChosen"):
        try:
            c = pick_for(session["config"]["format"], session["firm"], None, session["case"]["id"])
            session["case"] = _clean_case(c)
            session["config"]["caseId"] = c["id"]
        except InterviewError:
            pass  # keep the current case if no other case supports this format
    reset_progress(session)
    session["persona"] = make_persona(session["id"], session["firm"], session["config"])
    session["demo"] = not is_api_ready()  # a demo-mode session becomes an AI interview once the API is connected
    session["restarts"] = (session.get("restarts") or 0) + 1
    session["lastRestartAt"] = real_iso()
    return public_session(save_session(session))


def build_async_questions(session: dict) -> list[dict]:
    lang = "en" if session["config"]["language"] == "en" else "zh"
    qs = [
        {"id": f"v{i + 1}", "text": q["question"].get(lang) or q["question"]["en"], "category": q["category"], "prepSec": 30, "answerSec": 120}
        for i, q in enumerate(session["fitQuestions"][:4])
    ]
    sizing = drill_bank("market_sizing")
    if sizing:
        s = sizing[fnv_hash(session["id"]) % len(sizing)]
        qs.append({"id": f"v{len(qs) + 1}", "text": s["question"].get(lang) or s["question"]["en"], "category": "mini_case", "prepSec": 60, "answerSec": 180})
    return qs


# ------------------------------------------------------------------ public view


def exhibit_by_id(c: dict | None, xid) -> dict | None:
    return next((e for e in (c or {}).get("exhibits", []) if e["id"] == xid), None)


def public_session(s: dict) -> dict:
    done = s["status"] in ("completed", "evaluated")
    c = s.get("case")
    persona = s.get("persona") or {}
    firm = s["firm"]
    view = {
        "id": s["id"],
        "status": s["status"],
        "unfinished": is_unfinished(s),
        "restarts": s.get("restarts") or 0,
        "demo": s.get("demo"),
        "createdAt": s.get("createdAt"),
        "startedAt": s.get("startedAt"),
        "endedAt": s.get("endedAt"),
        "clockStart": s.get("clockStart"),
        "config": s["config"],
        "firm": {k: firm.get(k) for k in ("id", "name", "nameZh", "group", "calculatorAllowed")},
        "persona": {**persona, "title": persona.get("title") or "Interviewer", "office": persona.get("office") or "", "background": persona.get("background") or ""},
        "stage": s.get("stage"),
        "stageLog": s.get("stageLog"),
        "phase": s.get("phase"),
        "hintsUsed": s.get("hintsUsed"),
        "transcript": [t for t in s["transcript"] if not t.get("hidden")],
        "exhibits": [e for e in (exhibit_by_id(c, x) for x in s.get("exhibitsShown") or []) if e],
        "pad": s.get("pad"),
        "usage": s.get("usage"),
        "evaluation": s.get("evaluation"),
        "caseInfo": {
            "id": c["id"],
            "title": c["title"] if s["config"].get("caseChosen") or done else None,
            "caseType": c["caseType"] if s["config"].get("caseChosen") or done else None,
            "calculatorAllowed": bool(c.get("calculatorAllowed") or firm.get("calculatorAllowed")),
        } if c else None,
        "asyncQuestions": s.get("asyncQuestions"),
        "pack": None,
        "review": c if done and c else None,
    }
    fmt, phase = s["config"]["format"], s.get("phase")
    if c and c.get("writtenCase") and fmt == "written" and phase and phase != "intro":
        w = c["writtenCase"]
        view["pack"] = {
            "kind": "written", "background": w["background"], "deliverable": w["deliverable"], "prepMinutes": w["prepMinutes"],
            "exhibits": [e for e in (exhibit_by_id(c, x) for x in w["exhibitIds"]) if e],
        }
    if c and c.get("groupCase") and fmt == "group" and phase and phase != "intro":
        g = c["groupCase"]
        view["pack"] = {
            "kind": "group", "background": g["brief"], "deliverable": g["task"], "readMinutes": g["readMinutes"],
            "discussionMinutes": g["discussionMinutes"], "teammates": [t["name"] for t in g["teammates"]],
            "exhibits": [e for e in (exhibit_by_id(c, x) for x in g["exhibitIds"]) if e],
        }
    return view


# ------------------------------------------------------------------ turns (used by graph.py)


def candidate_content(inp: dict, session: dict) -> dict:
    text = str(inp.get("text") or "").strip()
    kind = inp.get("kind")
    if kind == "start":
        return {"content": "[The candidate has joined the video call and is ready to begin.]", "event": None, "hidden": True}
    if kind == "notes":
        notes = str(inp.get("notes") or session["pad"].get("notes") or "").strip()[:6000]
        return {
            "content": f"[The candidate turns their notepad toward you so you can see what they wrote:]\n{notes}\n\n{text}".strip(),
            "display": text or "（展示了筆記）",
            "attachment": notes,
        }
    if kind == "timeup":
        return {"content": f"[The candidate's thinking time is over.]{chr(10) + text if text else ''}", "event": "思考時間結束", "display": text}
    if kind == "ready":
        return {"content": f"[The candidate signals they have finished thinking and are ready.]{chr(10) + text if text else ''}", "event": "考生表示準備好了", "display": text}
    if kind == "silence":
        return {"content": "[The candidate stays silent this turn and lets the others talk.]", "event": "你選擇先聆聽", "display": ""}
    if kind == "reading_done":
        return {"content": "[reading time is over]", "event": "閱讀時間結束，開始討論", "display": text}
    if kind == "slides":
        slides = (inp.get("slides") or session["pad"].get("slides") or [])[:8]
        deck = "\n\n".join(f"Slide {i + 1} — {sl.get('title') or '(untitled)'}\n{(sl.get('bullets') or '').strip()}" for i, sl in enumerate(slides))
        spoken = text or "(none yet — ask them to walk you through it)"
        return {
            "content": f"[The candidate's preparation time is over. They hand in their slides:]\n{deck}\n\n[The candidate's spoken presentation:]\n{spoken}",
            "event": "繳交投影片，進入簡報",
            "display": text,
        }
    return {"content": text, "display": text}


def elapsed_sec(session: dict) -> float:
    start = session.get("clockStart") or session.get("startedAt")
    return (now_ms(session) - parse_ms(start)) / 1000 if start else 0


def time_notice(session: dict) -> str | None:
    config = session["config"]
    if not session.get("clockStart"):
        return None
    el = elapsed_sec(session)
    planned = config["durationMin"] * 60
    mmss = f"{math.floor(el / 60)}:{math.floor(el % 60):02d}"
    notes: list[str] = []

    def once(key: str, text: str) -> None:
        if key not in session["timeNotices"]:
            session["timeNotices"].append(key)
            notes.append(text)

    if config.get("includeFit") and session["stage"] in ("opening", "fit") and el > (config["fitMinutes"] + 2) * 60:
        once("fit_over", f"[Clock] {mmss} elapsed. The fit portion has run about {math.floor(el / 60 + 0.5)} minutes; wrap it up and move to the case now.")
    c = session.get("case") or {}
    if config["format"] == "group" and c.get("groupCase") and session["stage"] == "analysis":
        start_disc = next((entry for entry in reversed(session["stageLog"]) if entry["stage"] == "analysis"), None)
        minutes = c["groupCase"]["discussionMinutes"]
        if start_disc and (now_ms(session) - parse_ms(start_disc["at"])) / 1000 > minutes * 60:
            once("group_disc_over", f"[Clock] The {minutes}-minute discussion time is up. The assessor should call time and ask the group to present.")
    ratio = el / planned
    d = config["durationMin"]
    if ratio >= 1.15:
        once("t115", f"[Clock] {mmss} elapsed of {d} planned minutes. Over time — close the interview now.")
    elif ratio >= 1.0:
        once("t100", f"[Clock] {mmss} elapsed of {d} planned minutes. Time is up: get the recommendation if not done, allow at most one candidate question, then close.")
    elif ratio >= 0.9:
        once("t90", f"[Clock] {mmss} elapsed of {d} planned minutes. Move to the synthesis now if not already there.")
    elif ratio >= 0.75:
        once("t75", f"[Clock] {mmss} elapsed of {d} planned minutes (current segment: {session['stage']}). Start steering toward the synthesis.")
    return "\n".join(notes) if notes else None


def set_stage(session: dict, stage: str) -> None:
    if session["stage"] == stage and session["stageLog"]:
        return
    session["stage"] = stage
    session["stageLog"].append({"stage": stage, "at": now_iso(session)})


async def run_turn(session_id: str, inp: dict, emit) -> None:
    """Run one turn, streaming events through emit(evt). The work is the LangGraph graph in graph.py."""
    from .graph import run_turn_graph

    session = get_session(session_id)
    if not session:
        raise InterviewError("找不到這場面試。")
    if session["status"] in ("completed", "evaluated"):
        raise InterviewError("這場面試已經結束。")
    if session.get("busy"):
        raise InterviewError("面試官還在回覆上一則訊息。")
    await run_turn_graph(session, inp, emit)


def end_session(session_id: str, notes=None) -> dict:
    session = get_session(session_id)
    if not session:
        raise InterviewError("找不到這場面試。")
    if notes is not None:
        session["pad"]["notes"] = str(notes)[:20000]
    if session["status"] not in ("completed", "evaluated"):
        session["status"] = "completed"
        session["endedAt"] = now_iso(session)
        session["transcript"].append({"id": f"t{len(session['transcript'])}", "role": "event", "text": "考生結束了面試", "ts": session["endedAt"]})
    session["busy"] = False
    return public_session(save_session(session))


def save_notes(session_id: str, body: dict) -> dict:
    session = get_session(session_id)
    if not session:
        raise InterviewError("找不到這場面試。")
    if isinstance(body.get("notes"), str):
        session["pad"]["notes"] = body["notes"][:20000]
    if isinstance(body.get("slides"), list):
        session["pad"]["slides"] = [{"title": str(s.get("title") or "")[:300], "bullets": str(s.get("bullets") or "")[:3000]} for s in body["slides"][:8]]
    save_session(session)
    return {"ok": True}


def submit_async_answers(session_id: str, answers: list) -> dict:
    session = get_session(session_id)
    if not session:
        raise InterviewError("找不到這場面試。")
    qs = session.get("asyncQuestions") or []
    from .clock import iso

    session["startedAt"] = session.get("startedAt") or iso(real_ms() - 1000 * 60 * len(qs) * 3)
    t = parse_ms(session["startedAt"])
    session["transcript"] = []
    for q in qs:
        a = next((x for x in (answers or []) if isinstance(x, dict) and x.get("id") == q["id"]), None)
        session["transcript"].append({"id": f"t{len(session['transcript'])}", "role": "interviewer", "text": q["text"], "segments": [{"speaker": "Video prompt", "text": q["text"]}], "ts": iso(t), "exhibits": []})
        t += (q.get("prepSec") or 30) * 1000
        session["transcript"].append({"id": f"t{len(session['transcript'])}", "role": "candidate", "text": str((a or {}).get("text") or "（未作答）")[:8000], "ts": iso(t), "durationSec": (a or {}).get("durationSec")})
        t += ((a or {}).get("durationSec") or 60) * 1000
    session["status"] = "completed"
    session["endedAt"] = iso(t)
    return public_session(save_session(session))


# ------------------------------------------------------------------ hint & evaluation


async def get_hint(session_id: str) -> dict:
    session = get_session(session_id)
    if not session:
        raise InterviewError("找不到這場面試。")
    if session["config"]["mode"] != "practice":
        raise InterviewError("實戰模式不提供提示。")
    if session.get("demo"):
        hint = demo.hint(session)
    else:
        try:
            r = await text_call(build_coach_system(), build_coach_user(session), effort=get_settings()["coachEffort"], max_tokens=4000)
        except Exception as e:  # noqa: BLE001
            raise InterviewError(friendly_error(e)) from e
        hint = r["text"]
        session["usage"] = add_usage(session.get("usage"), r["usage"])
    session["hintsUsed"] = (session.get("hintsUsed") or 0) + 1
    session["transcript"].append({"id": f"t{len(session['transcript'])}", "role": "hint", "text": hint, "ts": now_iso(session)})
    save_session(session)
    return {"hint": hint, "session": public_session(session)}


# ------------------------------------------------------------------ the report, with a self-check
# write → check → (revise → check) as a small LangGraph graph. The checks are code
# (report_checks.py), so a report that quotes words nobody said, or gives a pass that the pass
# rules forbid, goes back to the evaluator once with the problems listed.


class ReportState(TypedDict, total=False):
    session: dict
    request: str
    draft: dict
    raw: str
    problems: list[str]
    first: list[str] | None
    writes: int
    usage: dict
    model: str


async def _write_report(state: ReportState, config) -> dict:
    progress = config["configurable"]["progress"]
    r = await structured_call(build_evaluator_system(), state["request"], EvaluationSchema, effort=get_settings()["evaluatorEffort"], max_tokens=32000, on_progress=progress)
    return {"draft": r["data"], "raw": r["raw"], "writes": 1, "usage": r["usage"], "model": r["model"]}


def _check_report(state: ReportState) -> dict:
    found = report_problems(state["session"], state["draft"])
    return {"problems": found, "first": state["first"] if state.get("first") is not None else found}


async def _revise_report(state: ReportState, config) -> dict:
    progress = config["configurable"]["progress"]
    progress({"stage": "revising", "chars": 0})
    listed = "\n".join(f"- {p}" for p in state["problems"])
    conversation = [
        {"role": "user", "content": state["request"]},
        {"role": "assistant", "content": state["raw"]},
        {"role": "user", "content": f"Your evaluation breaks these rules:\n{listed}\n\nFix them and return the complete corrected evaluation."},
    ]
    r = await structured_call(build_evaluator_system(), conversation, EvaluationSchema, effort=get_settings()["evaluatorEffort"], max_tokens=32000, on_progress=progress)
    return {"draft": r["data"], "raw": r["raw"], "writes": state["writes"] + 1, "usage": add_usage(state["usage"], r["usage"]), "model": r["model"]}


def _revise_or_stop(state: ReportState) -> str:
    return "revise" if state["problems"] and state["writes"] < 2 else END


def _build_report_graph():
    g = StateGraph(ReportState)
    g.add_node("write", _write_report)
    g.add_node("check", _check_report)
    g.add_node("revise", _revise_report)
    g.add_edge(START, "write")
    g.add_edge("write", "check")
    g.add_conditional_edges("check", _revise_or_stop, ["revise", END])
    g.add_edge("revise", "check")
    return g.compile()


REPORT_GRAPH = _build_report_graph()


async def evaluate_session(session_id: str, on_progress=None) -> dict:
    session = get_session(session_id)
    if not session:
        raise InterviewError("找不到這場面試。")
    if not session.get("endedAt"):
        session["status"] = "completed"
        session["endedAt"] = now_iso(session)
    if session.get("demo"):
        evaluation = demo.evaluate(session)
    else:
        try:
            r = await REPORT_GRAPH.ainvoke(
                {"session": session, "request": build_evaluator_user(session, session.get("hintsUsed") or 0), "first": None},
                {"configurable": {"progress": on_progress or (lambda _p: None)}},
            )
        except Exception as e:  # noqa: BLE001
            raise InterviewError(friendly_error(e)) from e
        evaluation = {
            **r["draft"], "model": r["model"], "generatedAt": real_iso(),
            "selfCheck": {"problems": r["first"], "remaining": r["problems"], "revised": r["writes"] > 1},
        }
        session["usage"] = add_usage(session.get("usage"), r["usage"])
    session["evaluation"] = evaluation
    session["status"] = "evaluated"
    save_session(session)
    return public_session(session)
