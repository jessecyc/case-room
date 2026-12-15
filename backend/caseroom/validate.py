"""Checks a case file against docs/CASE_SCHEMA.md. Mirrors scripts/validate-cases.mjs."""

from __future__ import annotations

import re
from pathlib import Path

CASE_TYPES = [
    "profitability", "market_entry", "growth", "pricing", "mna", "new_product", "cost_reduction",
    "operations", "market_sizing", "competitive_response", "private_equity", "turnaround",
    "public_sector", "metrics_root_cause", "data_analysis", "digital_transformation", "sustainability",
]
FORMATS = ["interviewer_led", "candidate_led", "written", "group"]
FIRM_IDS = [
    "mckinsey", "bcg", "bain", "oliver_wyman", "kearney", "lek", "roland_berger", "strategyand",
    "ey_parthenon", "accenture", "deloitte", "pwc", "kpmg", "ey", "mastercard", "zs",
    "inhouse_tech", "inhouse_corporate", "simon_kucher", "adl",
]
KINDS = ["bar", "groupedBar", "stackedBar", "line", "pie", "waterfall", "table"]
Q_TYPES = ["structure", "exhibit", "math", "brainstorm", "judgment", "synthesis"]


def _is_str(v) -> bool:
    return isinstance(v, str) and len(v.strip()) > 0


def _is_num(v) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool)


def validate_case(c, file_name: str = "") -> list[str]:
    errors: list[str] = []
    err = errors.append
    if not isinstance(c, dict):
        return ["not an object"]
    arr = lambda k: isinstance(c.get(k), list)  # noqa: E731
    if not _is_str(c.get("id")) or not re.fullmatch(r"[a-z0-9]+(-[a-z0-9]+)*", c.get("id", "")):
        err("id must be kebab-case")
    if file_name and c.get("id") and Path(file_name).stem != c["id"]:
        err(f'id "{c["id"]}" must equal file name')
    for k in ("title", "summary"):
        v = c.get(k)
        if not isinstance(v, dict) or not _is_str(v.get("zh")) or not _is_str(v.get("en")):
            err(f"{k} needs zh and en")
    if not _is_str(c.get("industry")):
        err("industry missing")
    if c.get("caseType") not in CASE_TYPES:
        err(f"caseType invalid: {c.get('caseType')}")
    if not arr("formats") or not c["formats"] or any(f not in FORMATS for f in c["formats"]):
        err("formats invalid")
    if c.get("difficulty") not in (1, 2, 3) or isinstance(c.get("difficulty"), bool):
        err("difficulty must be 1|2|3")
    if not _is_num(c.get("estimatedMinutes")):
        err("estimatedMinutes must be a number")
    if not arr("firmFit") or any(f not in FIRM_IDS for f in c["firmFit"]):
        err(f"firmFit invalid: {c.get('firmFit')}")
    if not _is_str(c.get("region")):
        err("region missing")
    if not isinstance(c.get("calculatorAllowed"), bool):
        err("calculatorAllowed must be boolean")
    for k in ("prompt", "promptZh", "objective"):
        if not _is_str(c.get(k)):
            err(f"{k} missing")

    def check_pairs(k, a, b, minimum):
        if not arr(k) or len(c[k]) < minimum:
            err(f"{k} needs at least {minimum} items")
            return
        for i, x in enumerate(c[k]):
            if not isinstance(x, dict) or not _is_str(x.get(a)) or not _is_str(x.get(b)):
                err(f"{k}[{i}] needs {a} and {b}")

    check_pairs("clarifications", "topic", "answer", 3)
    check_pairs("facts", "topic", "detail", 4)

    sg = c.get("structureGuide")
    if not isinstance(sg, dict) or not all(isinstance(sg.get(k), list) for k in ("goodStructure", "keyHypotheses", "redFlags")):
        err("structureGuide incomplete")

    ex_ids: set = set()
    if not arr("exhibits") or len(c["exhibits"]) < 1:
        err("exhibits needs at least 1")
    for i, e in enumerate(c["exhibits"] if arr("exhibits") else []):
        p = f"exhibits[{i}]"
        if not isinstance(e, dict):
            err(f"{p} must be an object")
            continue
        if not _is_str(e.get("id")):
            err(f"{p}.id missing")
        if e.get("id") in ex_ids:
            err(f"{p}.id duplicate {e.get('id')}")
        ex_ids.add(e.get("id"))
        if not _is_str(e.get("title")):
            err(f"{p}.title missing")
        kind = e.get("kind")
        if kind not in KINDS:
            err(f"{p}.kind invalid: {kind}")
        if kind == "table":
            t = e.get("table")
            if not isinstance(t, dict) or not isinstance(t.get("columns"), list) or not isinstance(t.get("rows"), list):
                err(f"{p} table needs table.columns and table.rows")
            else:
                for j, r in enumerate(t["rows"]):
                    if not isinstance(r, list) or len(r) != len(t["columns"]):
                        err(f"{p}.table.rows[{j}] length != columns")
        else:
            cats = e.get("categories")
            series = e.get("series") if isinstance(e.get("series"), list) else []
            if not isinstance(cats, list) or not cats:
                err(f"{p}.categories missing")
            if not isinstance(e.get("series"), list) or not e["series"]:
                err(f"{p}.series missing")
            for j, s in enumerate(series):
                if not _is_str(s.get("name")):
                    err(f"{p}.series[{j}].name missing")
                vals = s.get("values")
                if not isinstance(vals, list) or len(vals) != len(cats or []):
                    err(f"{p}.series[{j}].values length != categories")
                elif any(not _is_num(v) for v in vals):
                    err(f"{p}.series[{j}].values must be numbers")
            if kind in ("bar", "pie", "waterfall") and len(series) != 1:
                err(f"{p} {kind} needs exactly 1 series")
            if kind in ("groupedBar", "line") and len(series) > 4:
                err(f"{p} {kind} max 4 series")
            if kind == "stackedBar" and (len(series) < 2 or len(series) > 6):
                err(f"{p} stackedBar needs 2-6 series")
            if kind == "waterfall" and e.get("totals") and not isinstance(e["totals"], list):
                err(f"{p}.totals must be an array")

    if not arr("questions") or len(c["questions"]) < 3:
        err("questions needs at least 3")
    q_types = set()
    for i, q in enumerate(c["questions"] if arr("questions") else []):
        p = f"questions[{i}]"
        if not _is_str(q.get("id")):
            err(f"{p}.id missing")
        if q.get("type") not in Q_TYPES:
            err(f"{p}.type invalid: {q.get('type')}")
        q_types.add(q.get("type"))
        if not _is_str(q.get("ask")):
            err(f"{p}.ask missing")
        if q.get("exhibitId") is not None and q["exhibitId"] not in ex_ids:
            err(f"{p}.exhibitId {q['exhibitId']} not found")
        if not _is_str(q.get("expectedAnswer")):
            err(f"{p}.expectedAnswer missing")
        if not _is_str(q.get("insight")):
            err(f"{p}.insight missing")
        if not isinstance(q.get("goodAnswerSignals"), list):
            err(f"{p}.goodAnswerSignals must be array")
        if not isinstance(q.get("followUps"), list):
            err(f"{p}.followUps must be array")
    if c.get("caseType") != "market_sizing":
        for t in ("structure", "math", "synthesis"):
            if t not in q_types:
                err(f"questions should include a {t} question")

    r = c.get("recommendation")
    if not isinstance(r, dict) or not _is_str(r.get("answer")) or not all(isinstance(r.get(k), list) for k in ("reasons", "risks", "nextSteps")):
        err("recommendation incomplete")
    if not arr("commonMistakes") or len(c["commonMistakes"]) < 2:
        err("commonMistakes needs items")
    if not arr("interviewerNotes") or len(c["interviewerNotes"]) < 2:
        err("interviewerNotes needs items")

    fmts = c.get("formats") if arr("formats") else []
    if "written" in fmts:
        w = c.get("writtenCase")
        if not isinstance(w, dict) or not _is_num(w.get("prepMinutes")) or not _is_str(w.get("background")) or not _is_str(w.get("deliverable")) or not isinstance(w.get("exhibitIds"), list) or not isinstance(w.get("partnerQuestions"), list):
            err("writtenCase incomplete")
        else:
            for xid in w["exhibitIds"]:
                if xid not in ex_ids:
                    err(f"writtenCase.exhibitIds {xid} not found")
    if "group" in fmts:
        g = c.get("groupCase")
        if not isinstance(g, dict) or not _is_num(g.get("readMinutes")) or not _is_num(g.get("discussionMinutes")) or not _is_str(g.get("brief")) or not _is_str(g.get("task")) or not isinstance(g.get("teammates"), list) or len(g["teammates"]) < 2 or not isinstance(g.get("exhibitIds"), list):
            err("groupCase incomplete")
        else:
            for xid in g["exhibitIds"]:
                if xid not in ex_ids:
                    err(f"groupCase.exhibitIds {xid} not found")
    return errors
