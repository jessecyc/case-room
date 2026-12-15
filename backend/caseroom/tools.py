"""AI case generation and drill grading. Mirrors server/tools.js."""

from __future__ import annotations

import re

from .claude import friendly_error, is_api_ready, json_call, structured_call
from .clock import real_iso
from .config import ROOT, get_settings
from .engine import InterviewError
from .library import all_cases, drill_bank, get_case, save_generated_case
from .prompts.support import (
    DrillGradeSchema,
    build_drill_system,
    build_drill_user,
    build_generator_system,
    build_generator_user,
    normalize_generated_case,
)
from .prompts.interviewer import js_json
from .validate import validate_case


def _repair_prompt(req: dict, errors: list[str], previous) -> str:
    listed = "\n- ".join(errors)
    return f"{build_generator_user(req)}\n\nYour previous attempt had these schema problems; write the whole case again and fix them:\n- {listed}\n\nPrevious attempt:\n{js_json(previous)}"


async def generate_case(req: dict, on_progress) -> dict:
    if not is_api_ready():
        raise InterviewError("AI 產生案例需要 Claude API。請先到「設定」貼上 API 金鑰並測試連線。")
    schema_doc = (ROOT / "docs" / "CASE_SCHEMA.md").read_text(encoding="utf-8")
    example = get_case("regional-bank-branch-network") or get_case("coffee-chain-profitability") or (all_cases() or [None])[0]
    if not example:
        raise InterviewError("題庫中沒有範例案例可供參考。")
    example_clean = {k: v for k, v in example.items() if k != "_source"}
    system = build_generator_system(schema_doc, example_clean)
    effort = get_settings()["generatorEffort"]
    user = build_generator_user(req)
    last_errors: list[str] = []
    for attempt in range(2):
        stage = "writing" if attempt == 0 else "repairing"
        on_progress({"stage": stage, "chars": 0})
        try:
            # A strict schema for a whole case compiles to a grammar the API rejects as too large,
            # so the case is requested as plain JSON and checked with the case validator instead.
            r = await json_call(system, user, effort=effort, max_tokens=64000, on_progress=lambda p, s=stage: on_progress({"stage": s, **p}))
        except Exception as e:  # noqa: BLE001
            if attempt == 0 and "JSON" in str(e):
                last_errors = [str(e)]
                continue
            raise InterviewError(friendly_error(e)) from e
        try:
            c = normalize_generated_case(r["data"])
        except (TypeError, KeyError, AttributeError, ValueError) as e:
            # a field of the wrong type (e.g. text where a list belongs): ask for a repair like any other problem
            last_errors = [str(e)]
            user = _repair_prompt(req, last_errors, r["data"])
            continue
        existing = {x["id"] for x in all_cases()}
        base = re.sub(r"^-|-$", "", re.sub(r"-+", "-", re.sub(r"[^a-z0-9-]", "-", str(c.get("id") or "generated-case").lower()))) or "generated-case"
        cid, n = base, 2
        while cid in existing:
            cid = f"{base}-{n}"
            n += 1
        c["id"] = cid
        c["createdAt"] = real_iso()
        errors = validate_case(c)
        if not errors:
            save_generated_case(c)
            return c
        last_errors = errors
        user = _repair_prompt(req, errors, r["data"])
    raise InterviewError(f"AI 產生的案例未通過格式檢查：{'；'.join(last_errors[:3])}")


def drill_reference(kind: str, item_id) -> dict | None:
    """Reference material for each drill item (what the grader sees)."""
    if kind == "charts":
        case_id, _, ex_id = str(item_id or "").partition("::")
        c = get_case(case_id)
        if not c:
            return None
        ex = next((e for e in c["exhibits"] if e["id"] == ex_id), None)
        if not ex:
            return None
        q = next((x for x in c["questions"] if x.get("exhibitId") == ex_id), None) or {}
        return {"caseContext": c["prompt"], "exhibit": ex, "question": q.get("ask"), "expectedAnswer": q.get("expectedAnswer"), "insight": q.get("insight"), "calculation": q.get("calculation")}
    return next((x for x in drill_bank(kind) if x.get("id") == item_id), None)


async def grade_drill(body: dict) -> dict:
    answer = body.get("answer")
    if not answer or not str(answer).strip():
        raise InterviewError("請先寫下你的答案。")
    kind = body.get("kind")
    reference = drill_reference(kind, body.get("itemId"))
    if not is_api_ready():
        return {"demo": True, "reference": reference}
    try:
        r = await structured_call(
            build_drill_system(kind), build_drill_user(kind, body.get("prompt"), reference, str(answer)[:12000]), DrillGradeSchema,
            effort=get_settings()["drillEffort"], max_tokens=16000,
        )
    except Exception as e:  # noqa: BLE001
        raise InterviewError(friendly_error(e)) from e
    return {"demo": False, "grade": r["data"], "reference": reference}


def chart_drills() -> list[dict]:
    """Exhibit-reading drills built from the case library."""
    out = []
    for c in all_cases():
        for ex in c["exhibits"]:
            q = next((x for x in c["questions"] if x.get("exhibitId") == ex["id"]), None)
            out.append({
                "id": f"{c['id']}::{ex['id']}",
                "caseTitle": c["title"],
                "context": {"zh": c["summary"]["zh"], "en": c["summary"]["en"]},
                "question": q["ask"] if q else "What are the key takeaways from this exhibit for the client?",
                "exhibit": ex,
            })
    return out
