"""Cases, firm profiles, drill banks and playbook articles from data/. Mirrors server/library.js."""

from __future__ import annotations

import json
import re

from .config import CASES_DIR, DATA_DIR, DRILLS_DIR, GENERATED_DIR, PLAYBOOK_DIR
from .validate import validate_case


def _read_json_dir(folder, source: str) -> list[dict]:
    out = []
    if not folder.exists():
        return out
    for f in sorted(folder.glob("*.json")):
        try:
            c = json.loads(f.read_text(encoding="utf-8"))
        except (OSError, ValueError) as e:
            print(f"[library] unreadable {f.name}: {e}")
            continue
        errors = validate_case(c, str(f))
        if errors:
            print(f"[library] skipped {f.name}: {'; '.join(errors[:3])}")
            continue
        c["_source"] = source
        out.append(c)
    return out


def all_cases() -> list[dict]:
    return _read_json_dir(CASES_DIR, "library") + _read_json_dir(GENERATED_DIR, "generated")


def get_case(cid: str) -> dict | None:
    return next((c for c in all_cases() if c["id"] == cid), None)


def case_summary(c: dict) -> dict:
    return {
        "id": c["id"], "title": c["title"], "summary": c["summary"], "industry": c["industry"],
        "caseType": c["caseType"], "formats": c["formats"], "difficulty": c["difficulty"],
        "estimatedMinutes": c["estimatedMinutes"], "firmFit": c["firmFit"], "region": c["region"],
        "calculatorAllowed": c["calculatorAllowed"], "exhibitCount": len(c["exhibits"]),
        "source": c.get("_source"), "createdAt": c.get("createdAt"),
    }


def save_generated_case(c: dict) -> None:
    (GENERATED_DIR / f"{c['id']}.json").write_text(json.dumps(c, ensure_ascii=False, indent=2), encoding="utf-8")


def delete_generated_case(cid: str) -> None:
    f = GENERATED_DIR / f"{re.sub(r'[^a-z0-9-]', '', cid)}.json"
    if f.exists():
        f.unlink()


_firms: list[dict] | None = None


def firms() -> list[dict]:
    global _firms
    if _firms is None:
        _firms = json.loads((DATA_DIR / "firms.json").read_text(encoding="utf-8"))
    return _firms


def get_firm(fid) -> dict:
    return next((f for f in firms() if f["id"] == fid), firms()[0])


def drill_bank(name: str) -> list[dict]:
    f = DRILLS_DIR / f"{name}.json"
    if not f.exists():
        return []
    try:
        return json.loads(f.read_text(encoding="utf-8"))
    except ValueError:
        return []


def sizing_case(item: dict) -> dict:
    """A market-sizing question from the drill bank, in the shape the interview engine expects of a
    case: the question is the prompt, and the reference approach is the interviewer's private guide."""
    return {
        "id": item["id"],
        "kind": "sizing",
        "title": {"zh": item["question"]["zh"], "en": item["question"]["en"]},
        "caseType": "market_sizing",
        "difficulty": item["difficulty"],
        "prompt": item["question"]["en"],
        "promptZh": item["question"]["zh"],
        "approach": item["approach"],
        "keyAssumptions": item["keyAssumptions"],
        "referenceEstimate": item["referenceEstimate"],
        "sanityCheck": item["sanityCheck"],
        "exhibits": [],
        "calculatorAllowed": False,
    }


def playbook_index() -> list[dict]:
    f = PLAYBOOK_DIR / "index.json"
    return json.loads(f.read_text(encoding="utf-8")) if f.exists() else []


def playbook_article(slug: str) -> str | None:
    f = PLAYBOOK_DIR / f"{re.sub(r'[^a-z0-9-]', '', str(slug))}.md"
    return f.read_text(encoding="utf-8") if f.exists() else None
