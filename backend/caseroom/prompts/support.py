"""Prompts for the coach (hints), drill grader and AI case generator. Mirrors server/prompts/support.js."""

from __future__ import annotations

import copy
import re

from pydantic import BaseModel, Field

from .evaluator import transcript_text
from .interviewer import js_json
from .text import COACH_SYSTEM, DRILL_RUBRICS


# ---------------------------------------------------------------- coach (practice-mode hint)
def build_coach_system() -> str:
    return COACH_SYSTEM


def build_coach_user(session: dict) -> str:
    guide = js_json(session["case"]) if session.get("case") else "(fit interview)"
    notes = ((session.get("pad") or {}).get("notes") or "")[:3000] or "(empty)"
    return f"""Case guide (confidential, for your judgment only):
{guide}

Interview format: {session['config']['format']}; current stage: {session['stage']}

Transcript so far:
{transcript_text(session)[-12000:]}

Candidate's notepad:
{notes}

Give the hint now."""


# ---------------------------------------------------------------- drill grader
class DrillGradeSchema(BaseModel):
    score: float = Field(description="1–5, may use .5")
    verdict: str = Field(description="One-line verdict in Traditional Chinese")
    strengths: list[str]
    improvements: list[str] = Field(description="Specific, actionable, most important first")
    modelAnswer: str = Field(description="A model answer for this drill, written as the candidate should have said/written it (in the answer language). Plain text; use line breaks and '- ' bullets where useful.")
    nextTip: str = Field(description="One habit to practise next time, in Traditional Chinese")


def build_drill_system(kind: str) -> str:
    rubric = DRILL_RUBRICS.get(kind) or DRILL_RUBRICS["frameworks"]
    return f"""You are a demanding but constructive case-interview coach grading one practice drill for a Taiwanese candidate preparing for consulting / strategy interviews.
{rubric}
Score anchors: 1 clearly below bar, 2 below bar, 3 borderline, 4 at MBB bar, 5 outstanding. Do not inflate.
Write feedback in Traditional Chinese (Taiwan), concise and specific, keeping consulting terms in English where natural. Address the candidate directly as 你; never assume gender. Quote the candidate's own words when pointing out issues. The modelAnswer uses the language the candidate answered in."""


def build_drill_user(kind: str, prompt: str, reference, answer: str) -> str:
    if reference:
        ref = reference if isinstance(reference, str) else js_json(reference, 1)
    else:
        ref = "(none)"
    return f"""# Drill type
{kind}

# The question / prompt given to the candidate
{prompt}

# Reference material for the grader (the candidate did not see this)
{ref}

# Candidate's answer
{answer}"""


# ---------------------------------------------------------------- case generator
def build_generator_system(schema_doc: str, example_case: dict) -> str:
    return f"""You are a senior consultant who writes case-interview casebooks (like the Wharton, Kellogg and Tuck consulting club casebooks) and trains interviewers. You write complete interviewer guides that an AI interviewer will use to run a realistic live case.

Follow this schema documentation exactly:
<schema_doc>
{schema_doc}
</schema_doc>

Here is an example of a complete, high-quality case file in this format:
<example_case>
{js_json(example_case, 1)}
</example_case>

Quality bar:
- The prompt sounds like a real interviewer reading a case aloud (client, situation, complication, question). promptZh is natural Traditional Chinese (Taiwan), keeping English business terms Taiwanese consultants use.
- A genuine, non-obvious insight that the candidate can only reach through the exhibits and math. Avoid generic answers.
- All numbers are realistic and mutually consistent across facts, exhibits, calculations and the recommendation. Double-check every calculation. Use mental-math-friendly numbers unless calculatorAllowed is true.
- Exhibit titles are neutral (describe the data, not the insight). Use the exhibit kinds and value rules exactly as documented; for tables, put every cell as a string.
- Questions follow the casebook flow: structure → exhibit/data → math → brainstorm → (judgment) → synthesis, each with concrete followUps for pushback.
- Fictional client companies only.
- writtenCase must be non-null if and only if formats includes "written"; groupCase must be non-null if and only if formats includes "group".

Output format: reply with ONE JSON object only — the complete case file, same keys and types as the example (plus "version": 1). No prose before or after it, no markdown code fences. Use null (not an empty string) for absent optional values such as exhibitId, dataToGive, calculation, unit, source, note, privateInfo, table, writtenCase and groupCase."""


def build_generator_user(req: dict) -> str:
    parts = [
        "Write one new case.",
        f"Case type: {req['caseType']}" if req.get("caseType") else "Case type: your choice",
        f"Industry / topic: {req['industry']}" if req.get("industry") else None,
        f"Region: {req['region']}" if req.get("region") else "Region: Taiwan or Asia preferred",
        f"Difficulty: {req.get('difficulty') or 2}",
        f"Formats to support: {', '.join(req.get('formats') or ['candidate_led', 'interviewer_led'])}",
        f"Make it typical of this firm style: {req['firmId']}" if req.get("firmId") else None,
        "Data-heavy case: calculatorAllowed = true, include at least one table exhibit." if req.get("calculatorAllowed") else None,
        f"Extra requests from the candidate: {req['notes']}" if req.get("notes") else None,
    ]
    return "\n".join(p for p in parts if p)


def _blank(v):
    return None if v is None or str(v).strip() == "" else v


def _cell(cell):
    s = str(cell).strip()
    if cell != "" and re.fullmatch(r"[\d,.\-]+", s):
        try:
            n = float(s.replace(",", ""))
            return int(n) if n.is_integer() else n
        except ValueError:
            return cell
    return cell


def normalize_generated_case(g: dict) -> dict:
    """Convert generated output (table cells may be strings, blanks may be "") to the library format.
    Raises on a field of the wrong type, which the caller turns into a repair request."""
    if not isinstance(g, dict):
        raise TypeError("the case is not a JSON object")
    c = {**copy.deepcopy(g), "version": 1}
    try:
        d = round(float(c.get("difficulty")))
    except (TypeError, ValueError):
        d = 2
    c["difficulty"] = d if d in (1, 2, 3) else 2
    c["questions"] = [{**q, "exhibitId": _blank(q.get("exhibitId")), "dataToGive": _blank(q.get("dataToGive")), "calculation": _blank(q.get("calculation"))} for q in (c.get("questions") or [])]
    group = c.get("groupCase")
    if isinstance(group, dict) and group.get("teammates"):
        group["teammates"] = [{**t, "privateInfo": _blank(t.get("privateInfo"))} for t in group["teammates"]]
    exhibits = c.get("exhibits") or []
    if not isinstance(exhibits, list):
        raise TypeError("(c.exhibits || []).map is not a function")
    out_exhibits = []
    for e in exhibits:
        out = {**e, "unit": _blank(e.get("unit")), "source": _blank(e.get("source")), "note": _blank(e.get("note"))}
        if not isinstance(out.get("totals"), list) or not out.get("totals") or out.get("kind") != "waterfall":
            out.pop("totals", None)
        if out.get("kind") == "table" and out.get("table"):
            out["table"] = {"columns": out["table"]["columns"], "rows": [[_cell(cell) for cell in r] for r in out["table"]["rows"]]}
        out_exhibits.append(out)
    c["exhibits"] = out_exhibits
    if not isinstance(c.get("formats"), list):
        c["formats"] = ["candidate_led", "interviewer_led"]
    if "written" not in c["formats"]:
        c["writtenCase"] = None
    if "group" not in c["formats"]:
        c["groupCase"] = None
    return c
