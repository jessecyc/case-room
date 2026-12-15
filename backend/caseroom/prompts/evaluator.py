"""Post-interview evaluation: rubric, schema and transcript formatting. Mirrors server/prompts/evaluator.js."""

from __future__ import annotations

import math
from typing import Literal

from pydantic import BaseModel, Field

from ..clock import parse_ms, real_ms
from .interviewer import js_json
from .text import DIMENSIONS, EVALUATOR_SYSTEM

DRILL_KEYS = ("mental_math", "market_sizing", "frameworks", "charts", "synthesis", "fit_stories", "full_case")
Drill = Literal["mental_math", "market_sizing", "frameworks", "charts", "synthesis", "fit_stories", "full_case"]


def dimensions_for(config: dict) -> list[dict]:
    fmt = config["format"]
    if fmt in ("fit", "async_video"):
        return DIMENSIONS["fit"]
    if fmt in ("written", "group", "market_sizing"):
        return DIMENSIONS[fmt]
    dims = list(DIMENSIONS["case"])
    if config.get("includeFit"):
        dims.append({"key": "fit", "name": "個人經歷 Fit / PEI", "desc": "Quality of the behavioural story: personal impact, specificity, results, reflection."})
    return dims


class Overall(BaseModel):
    score: float = Field(description="Overall score 1.0–5.0 with one decimal, consistent with the dimension scores and the firm's bar")
    verdict: Literal["strong_pass", "pass", "borderline", "fail"] = Field(description="Would this performance advance to the next round at this firm?")
    headline: str = Field(description="One sentence verdict in Traditional Chinese, like the top line of an interviewer's feedback form")
    summary: str = Field(description="3–5 sentences in Traditional Chinese: the overall picture, the deciding factors")


class Evidence(BaseModel):
    quote: str = Field(description="Verbatim short quote from the candidate (original language)")
    comment: str


class Dimension(BaseModel):
    key: str
    name: str
    score: float = Field(description="1–5, may use .5")
    rationale: str = Field(description="Why this score, in Traditional Chinese, 2–4 sentences, specific to this interview")
    evidence: list[Evidence]
    improvement: str = Field(description="The single most valuable concrete improvement for this dimension, in Traditional Chinese")


class StageReview(BaseModel):
    stage: str = Field(description="Stage name in Traditional Chinese, e.g. 開場/個案說明與釐清/架構/分析/數學/腦力激盪/總結/提問")
    assessment: str
    tip: str


class KeyMoment(BaseModel):
    type: Literal["strength", "mistake", "missed_opportunity"]
    quote: str = Field(description="Verbatim quote from the transcript (candidate or interviewer)")
    whatHappened: str
    betterVersion: str = Field(description="What a top-1% candidate would have said instead (in the interview language); for a strength, why it worked")


class MathCheck(BaseModel):
    question: str
    candidateAnswer: str
    correctAnswer: str
    correct: bool
    note: str


class ModelAnswer(BaseModel):
    structure: str = Field(description="A strong tailored structure/issue tree for this case as an indented plain-text outline (use two spaces per level, '- ' bullets); for fit/group interviews, an ideal approach outline")
    keyInsights: list[str]
    synthesis: str = Field(description="A model final recommendation, answer-first, 60–90 seconds spoken, in the interview language")


class PracticeItem(BaseModel):
    focus: str
    drill: Drill
    why: str


class EvaluationSchema(BaseModel):
    overall: Overall
    dimensions: list[Dimension]
    stageReview: list[StageReview]
    keyMoments: list[KeyMoment]
    mathCheck: list[MathCheck]
    modelAnswer: ModelAnswer
    practicePlan: list[PracticeItem]
    interviewerNote: str = Field(description="What the interviewer would write in the internal feedback form, 3–5 sentences, in the style of that firm (English)")


def build_evaluator_system() -> str:
    return EVALUATOR_SYSTEM


def js_round(x: float) -> int:
    return math.floor(x + 0.5)


def fmt_time(sec: float) -> str:
    s = max(0, js_round(sec))
    return f"{s // 60}:{s % 60:02d}"


def stage_timings(session: dict) -> list[dict]:
    log = session.get("stageLog") or []
    end = parse_ms(session["endedAt"]) if session.get("endedAt") else real_ms()
    rows = []
    for i, entry in enumerate(log):
        start = parse_ms(entry["at"])
        to = parse_ms(log[i + 1]["at"]) if i + 1 < len(log) else end
        rows.append({"stage": entry["stage"], "seconds": max(0.0, (to - start) / 1000)})
    return rows


def transcript_text(session: dict) -> str:
    start = parse_ms(session["startedAt"]) if session.get("startedAt") else None
    lines = []
    for t in session["transcript"]:
        if t.get("hidden"):
            continue
        at = f"[{fmt_time((parse_ms(t['ts']) - start) / 1000)}] " if start is not None else ""
        if t["role"] == "interviewer":
            for seg in t.get("segments") or [{"speaker": session["persona"]["name"], "text": t["text"]}]:
                if seg["text"].strip():
                    lines.append(f"{at}{seg.get('speaker') or 'Interviewer'}: {seg['text'].strip()}")
            if t.get("exhibits"):
                lines.append(f"{at}(Exhibit shown: {', '.join(t['exhibits'])})")
        elif t["role"] == "candidate":
            lines.append(f"{at}CANDIDATE: {t['text'].strip()}")
        elif t["role"] == "event":
            lines.append(f"{at}({t['text']})")
    return "\n".join(lines)


def build_evaluator_user(session: dict, hints_used: int) -> str:
    config, firm, persona = session["config"], session["firm"], session["persona"]
    dims = dimensions_for(config)
    timing = ", ".join(f"{r['stage']}: {fmt_time(r['seconds'])}" for r in stage_timings(session))
    total = fmt_time((parse_ms(session["endedAt"]) - parse_ms(session["startedAt"])) / 1000) if session.get("startedAt") and session.get("endedAt") else "unknown"
    pad = session.get("pad") or {}
    slides = "\n\n".join(f"Slide {i + 1}: {s.get('title')}\n{(s.get('bullets') or '').strip()}" for i, s in enumerate(pad.get("slides") or [])) or None
    dim_lines = "\n".join(f'- key "{d["key"]}", name "{d["name"]}": {d["desc"]}' for d in dims)
    guide = js_json(session["case"], 1) if session.get("case") else "(fit interview — no case)"
    slide_block = f"# Candidate's written-case slides\n{slides}\n" if slides else ""
    notes = (pad.get("notes") or "").strip() or "(empty)"
    language = "English" if config["language"] == "en" else "Traditional Chinese"
    return f"""# Interview context
- Firm style: {firm['name']} ({firm['group']}). What this firm emphasises: {firm['evaluationFocus']}
- Format: {config['format']}; round: {config['round']}; mode: {config['mode']}; planned length: {config['durationMin']} min; actual length: {total}
- Interview language: {language}
- Interviewer persona: {persona['name']}, {persona['title']}
- Hints requested by the candidate (practice mode): {hints_used}
- Stage timing (from the interviewer's stage markers): {timing or "not available"}

# Dimensions to score (use exactly these keys and names, in this order)
{dim_lines}

# Confidential case guide
{guide}

{slide_block}
# Candidate's own notepad at the end of the interview
{notes}

# Transcript
{transcript_text(session)}

Write the evaluation now."""
