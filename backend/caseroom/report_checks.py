"""Rules a finished report must follow. Checked by code, after every evaluation.

They come from the evals (evals/caseroom_evals/checks.py uses these functions too): the first run
found reports that quoted things nobody said and verdicts that broke the stated pass rules. Now the
app checks its own report and sends it back once with the problems listed (see engine.py).
"""

from __future__ import annotations

import re

from .prompts.evaluator import dimensions_for


def squash(text: str) -> str:
    """Text reduced to letters and digits, so quotes match despite punctuation and spacing."""
    return re.sub(r"[\W_]+", "", text.lower())


def everything_said(session: dict) -> str:
    pad = session.get("pad") or {}
    parts = [t["text"] + "\n" + (t.get("attachment") or "") for t in session["transcript"] if not t.get("hidden")]
    for slide in pad.get("slides") or []:
        parts += [slide.get("title") or "", slide.get("bullets") or ""]
    return "\n".join([*parts, pad.get("notes") or ""])


def report_quotes(ev: dict) -> list[str]:
    return [e["quote"] for d in ev.get("dimensions", []) for e in d.get("evidence", [])] + [m["quote"] for m in ev.get("keyMoments", [])]


def missing_quotes(session: dict, ev: dict) -> tuple[int, list[str]]:
    """How many quotes were checked, and which of them appear nowhere in the interview.
    "..." inside a quote marks a cut; each piece has to be real on its own, however short:
    in Chinese, three characters such as 四億元 are already a claim."""
    source = squash(everything_said(session))
    missing, total = [], 0
    for q in report_quotes(ev):
        pieces = [p for p in (squash(x) for x in re.split(r"\.{3,}|…+|⋯+", q)) if p]
        if not pieces:
            continue
        total += 1
        if not all(p in source for p in pieces):
            missing.append(q)
    return total, missing


def overall_gap(ev: dict) -> float | None:
    """How far the overall score is from the average of the dimensions (more than 0.5 is a contradiction)."""
    scores = [d["score"] for d in ev.get("dimensions", [])]
    return abs(sum(scores) / len(scores) - ev["overall"]["score"]) if scores else None


def verdict_problems(ev: dict) -> list[str]:
    scores = [d["score"] for d in ev.get("dimensions", [])]
    if not scores:
        return []
    mean, verdict = sum(scores) / len(scores), ev["overall"]["verdict"]
    broken = []
    if verdict in ("pass", "strong_pass"):
        if mean < 3.5:
            broken.append(f"the dimension average is {mean:.1f}, below 3.5")
        if min(scores) <= 2:
            broken.append(f"a dimension scored {min(scores)}")
        if max(scores) < 4.5:
            broken.append("no dimension reaches 4.5")
        fit = next((d["score"] for d in ev["dimensions"] if d["key"] == "fit"), None)
        if fit is not None and fit < 3:
            broken.append(f"fit scored {fit}, below 3")
    if verdict == "strong_pass" and mean < 4.3:
        broken.append(f"strong_pass needs an average of 4.3, this is {mean:.1f}")
    return broken


def problems(session: dict, ev: dict) -> list[str]:
    """Everything wrong with a report, in words the evaluator can act on."""
    out = []
    _, missing = missing_quotes(session, ev)
    for q in missing:
        out.append(f'This quote is not in the transcript, notes or slides: "{q}". Quote word for word, or drop it.')
    want = [d["key"] for d in dimensions_for(session["config"])]
    got = [d["key"] for d in ev.get("dimensions", [])]
    if got != want:
        out.append(f"The dimensions must be exactly these keys, in this order: {', '.join(want)}. You gave: {', '.join(got)}.")
    gap = overall_gap(ev)
    if gap is not None and gap > 0.5:
        # Red flags cap the verdict, not the score: the score still has to match the dimensions.
        mean = sum(d["score"] for d in ev["dimensions"]) / len(ev["dimensions"])
        out.append(f"The overall score {ev['overall']['score']} is more than 0.5 away from the dimension average {mean:.1f}. Red flags cap the verdict, not the score: make the score match the dimensions.")
    broken = verdict_problems(ev)
    if broken:
        out.append(f"The verdict {ev['overall']['verdict']} breaks the pass rules: {'; '.join(broken)}.")
    return out
