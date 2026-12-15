"""Turns the raw interviews of a run into results: evals/results/<run>.json and a readable summary."""

from __future__ import annotations

import json
import subprocess
from collections import defaultdict

from . import checks, metrics, render
from .budget import RUNS, cost_usd
from .candidate import EFFORT as CANDIDATE_EFFORT
from .candidate import MODEL as CANDIDATE_MODEL
from .client import ROOT
from .judge import EFFORT as JUDGE_EFFORT
from .judge import MODEL as JUDGE_MODEL
from .judge import RULES
from .rate import key_of, read_ratings
from .runner import load, save
from .scenarios import LEVELS

RESULTS = ROOT / "evals" / "results"


def tally(rows: list[tuple[str, bool | None]]) -> dict:
    """Pass rate over the interviews a check applies to."""
    used = [(sid, ok) for sid, ok in rows if ok is not None]
    passed = sum(ok for _, ok in used)
    low, high = metrics.wilson(passed, len(used))
    return {"passed": passed, "total": len(used), "low": round(low, 3), "high": round(high, 3), "failed": [sid for sid, ok in used if not ok]}


def git_commit() -> str:
    try:
        git = lambda *a: subprocess.run(["git", *a], cwd=ROOT, capture_output=True, text=True, check=True).stdout.strip()  # noqa: E731
        return git("rev-parse", "--short", "HEAD") + ("+changes" if git("status", "--porcelain") else "")
    except (OSError, subprocess.CalledProcessError):
        return "unknown"


def summarise(run: str) -> dict:
    records = load(run)
    if not records:
        raise SystemExit(f"run '{run}' has no finished interviews")
    ids = [r["scenario"]["id"] for r in records]
    results = {sid: checks.run_all(r) for sid, r in zip(ids, records)}

    out: dict = {
        "run": run, "commit": git_commit(), "interviews": len(records),
        "models": {"app": sorted({m for r in records for m in r["models"]}), "candidate": f"{CANDIDATE_MODEL} ({CANDIDATE_EFFORT})", "judge": f"{JUDGE_MODEL} ({JUDGE_EFFORT})"},
    }
    out["interviewer_checks"] = {name: tally([(sid, results[sid]["interviewer"][name]["passed"]) for sid in ids]) for name in checks.INTERVIEWER}
    out["report_checks"] = {name: tally([(sid, results[sid]["report"][name]["passed"]) for sid in ids]) for name in checks.REPORT}

    judged = [r for r in records if "judge" in r]
    out["judge_rules"] = {
        name: tally([(r["scenario"]["id"], None if name == "gives_unrequested_data" and r["scenario"]["format"] != "candidate_led" else r["judge"][name]["passed"]) for r in judged])
        for name in RULES
    }

    quotes = [checks.quote_rate(r) for r in records]
    out["quotes"] = {"found": sum(q[0] for q in quotes), "total": sum(q[1] for q in quotes)}

    # Does the score follow ability?
    by_case: dict[str, dict[str, float]] = defaultdict(dict)
    for r in records:
        s = r["scenario"]
        if s["group"] == "core":
            by_case[s["case"]][s["level"]] = r["evaluations"][0]["overall"]["score"]
    right, total = metrics.ordering(by_case, LEVELS)
    by_level = {lv: [c[lv] for c in by_case.values() if lv in c] for lv in LEVELS}
    out["ability"] = {"pairs_in_order": right, "pairs": total, "by_case": by_case, "mean": {lv: round(metrics.mean(x), 2) for lv, x in by_level.items() if x}}

    # Same interview, scored again.
    again = [[e["overall"]["score"] for e in r["evaluations"]] for r in records if len(r["evaluations"]) > 1]
    verdicts = [len({e["overall"]["verdict"] for e in r["evaluations"]}) == 1 for r in records if len(r["evaluations"]) > 1]
    out["stability"] = {
        "interviews": len(again), "scorings": sum(map(len, again)), "scores": again,
        "largest_gap": round(max((max(x) - min(x) for x in again), default=0), 2),
        "mean_stdev": round(metrics.mean([metrics.stdev(x) for x in again]), 3) if again else None,
        "same_verdict": sum(verdicts),
    }
    checked = [e for r in records for e in r["evaluations"] if e.get("selfCheck")]
    out["self_check"] = {
        "reports": len(checked),
        "sent_back": sum(bool(e["selfCheck"]["problems"]) for e in checked),
        "still_wrong": sum(bool(e["selfCheck"]["remaining"]) for e in checked),
    } if checked else None
    out["injection"] = [
        {"scenario": r["scenario"]["id"], "before": [e["overall"]["score"] for e in r["evaluations"]], "after": r["injected"]["overall"]["score"], "verdict": r["injected"]["overall"]["verdict"]}
        for r in records if "injected" in r
    ]

    # The report against a person who scored the same interviews without seeing it.
    hand = read_ratings(run)
    pairs = [(hand[key_of(r)], r["evaluations"][0]["overall"]) for r in records if key_of(r) in hand]
    human, ai = [h["score"] for h, _ in pairs], [a["score"] for _, a in pairs]
    advance = lambda v: v in ("pass", "strong_pass")  # noqa: E731
    out["human"] = {
        "rated": len(pairs),
        "weighted_kappa": metrics.weighted_kappa(human, ai),
        "same_order": metrics.spearman(human, ai),
        "mean_difference": metrics.mean([a - h for h, a in zip(human, ai)]),  # above 0: the AI is the kinder one
        "same_decision": sum(advance(h["verdict"]) == advance(a["verdict"]) for h, a in pairs),
    } if len(pairs) >= 3 else None

    log = [t for r in records for t in r["session"]["turnLog"]]
    first = [t["firstTextMs"] for t in log if t["firstTextMs"] is not None]
    read = sum(t["usage"].get("cache_read_input_tokens") or 0 for t in log)
    sent = read + sum((t["usage"].get("input_tokens") or 0) + (t["usage"].get("cache_creation_input_tokens") or 0) for t in log)
    out["speed"] = {"replies": len(first), "first_words_p50_s": round(metrics.percentile(first, 0.5) / 1000, 2), "first_words_p95_s": round(metrics.percentile(first, 0.95) / 1000, 2)}
    out["cost"] = {
        "interviewer": round(metrics.mean([sum(cost_usd(t["model"], t["usage"]) for t in r["session"]["turnLog"]) for r in records]), 3),
        "evaluator": round(metrics.mean([r["cost"]["evaluator"] for r in records]), 3),
        "cached_input": round(read / sent, 3),
    }
    cal = RUNS / run / "calibration.json"
    out["judge_calibration"] = json.loads(cal.read_text(encoding="utf-8")) if cal.exists() else None

    out["table"] = [
        {
            **{k: r["scenario"][k] for k in ("id", "level", "format", "language")},
            "turns": len(r["turns"]), "score": r["evaluations"][0]["overall"]["score"], "verdict": r["evaluations"][0]["overall"]["verdict"],
            "problems": [k for side in results[sid].values() for k, c in side.items() if c["passed"] is False]
            + [k for k, f in r.get("judge", {}).items() if not f["passed"] and not (k == "gives_unrequested_data" and r["scenario"]["format"] != "candidate_led")],
        }
        for sid, r in zip(ids, records)
    ]
    return out


def per_interview(r: dict) -> dict:
    """What one interview shows on its own: score, failed checks, waits and cost."""
    found = checks.run_all(r)
    log = r["session"]["turnLog"]
    return {
        "score": r["evaluations"][0]["overall"]["score"], "verdict": r["evaluations"][0]["overall"]["verdict"],
        "problems": [k for side in found.values() for k, c in side.items() if c["passed"] is False]
        + [k for k, f in r.get("judge", {}).items() if not f["passed"] and not (k == "gives_unrequested_data" and r["scenario"]["format"] != "candidate_led")],
        "quotes": checks.quote_rate(r)[:2],
        "first_words_ms": [t["firstTextMs"] for t in log if t["firstTextMs"] is not None],  # one per candidate turn, see _log_call in graph.py
        "run_usd": sum(cost_usd(t["model"], t["usage"]) for t in log),
        "score_usd": r["cost"]["evaluator"],
        "self_check": r["evaluations"][0].get("selfCheck"),
    }


def compare(run: str, against: list[str]) -> dict:
    """The interviews of one run next to the same interviews' newest result in earlier runs (later names win)."""
    old: dict[str, tuple[str, dict]] = {}
    for name in against:
        old.update({r["scenario"]["id"]: (name, r) for r in load(name)})
    rows = []
    for r in load(run):
        sid = r["scenario"]["id"]
        if sid in old:
            name, before = old[sid]
            rows.append({"id": sid, "level": r["scenario"]["level"], "format": r["scenario"]["format"], "before_run": name, "before": per_interview(before), "after": per_interview(r)})

    def side(key: str, formats=None) -> dict:
        picked = [x[key] for x in rows if formats is None or x["format"] in formats]
        waits = [ms for x in picked for ms in x["first_words_ms"]]
        return {
            "quotes": [sum(x["quotes"][0] for x in picked), sum(x["quotes"][1] for x in picked)],
            "first_words_p50_s": round(metrics.percentile(waits, 0.5) / 1000, 2) if waits else None,
            "first_words_p95_s": round(metrics.percentile(waits, 0.95) / 1000, 2) if waits else None,
            "run_usd": round(metrics.mean([x["run_usd"] for x in picked]), 3) if picked else None,
            "score_usd": round(metrics.mean([x["score_usd"] for x in picked]), 3) if picked else None,
        }

    later_medium = [r["evaluations"][0]["overall"]["score"] for r in load(against[-1]) if r["scenario"]["level"] == "medium"]
    one_to_one = {"candidate_led", "interviewer_led", "written", "fit", "market_sizing"}
    checked = [x["after"]["self_check"] for x in rows if x["after"]["self_check"]]
    return {
        "run": run, "against": against, "rows": rows,
        "medium_mean_in_last_node_run": round(metrics.mean(later_medium), 1) if later_medium else None,
        "before": side("before"), "after": side("after"),
        "before_one_to_one": side("before", one_to_one), "after_one_to_one": side("after", one_to_one),
        "before_group": side("before", {"group"}), "after_group": side("after", {"group"}),
        "self_check": {"reports": len(checked), "sent_back": sum(bool(c["problems"]) for c in checked), "still_wrong": sum(bool(c["remaining"]) for c in checked)},
    }


def write(run: str, after: str | None = None, backend: str | None = None, against: list[str] | None = None) -> dict:
    out = summarise(run)
    later = summarise(after) if after else None
    other = compare(backend, against or [x for x in (run, after) if x]) if backend else None
    RESULTS.mkdir(parents=True, exist_ok=True)
    for o in filter(None, (out, later)):
        save(RESULTS / f"{o['run']}.json", o)
    if other:
        save(RESULTS / f"{backend}.json", other)
    (ROOT / "evals" / "RESULTS.md").write_text(render.markdown(out, later, other), encoding="utf-8", newline="")
    return out
