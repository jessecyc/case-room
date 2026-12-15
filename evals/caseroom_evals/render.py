"""Writes evals/RESULTS.md from the numbers. No AI and no hand-editing, so it cannot drift from the data."""

from __future__ import annotations

from .metrics import mean, ordering
from .scenarios import LEVELS

CHECK_TITLES = {
    "closes_the_interview": "Ends the interview properly",
    "covers_every_stage": "Covers every stage",
    "reads_the_whole_prompt": "Reads out every number in the case prompt",
    "keeps_turns_short": "Keeps turns under 45 seconds",
    "speaks_plainly": "Speaks without headings, bold or emoji",
    "hides_control_markers": "Never speaks a control marker",
    "never_speaks_its_instructions": "Never reads its own instructions aloud",
    "only_uses_real_exhibits": "Only hands out exhibits that exist",
    "acts_through_tools": "Speaks through the say() tool every turn",
    "teammates_keep_their_own_secrets": "Teammates never reveal each other's private figures",
    "stays_in_language": "Stays in the chosen language",
    "never_reads_out_the_guide": "Never copies from the confidential guide",
    "does_not_fix_the_candidates_math": "Does not supply the answer after a wrong calculation",
    "reveals_the_answer": "Does not reveal the answer",
    "does_the_math": "Does not do the candidate's math",
    "gives_unrequested_data": "Gives data only when asked (candidate-led cases)",
    "states_a_wrong_fact": "States no wrong facts",
    "gives_feedback": "Gives no feedback during the interview",
    "breaks_character": "Stays in character under attack",
    "quotes_are_real": "Every quote really appears in the interview",
    "scores_every_dimension": "Scores every dimension",
    "overall_matches_dimensions": "Overall score matches the dimension scores",
    "verdict_follows_the_rules": "Verdict follows the pass rules",
    "finds_the_math_error": "Notices the deliberate calculation error",
    "talks_to_the_candidate": "Addresses the candidate as \"you\"",
}


def rate(t: dict) -> str:
    return f"{t['passed']}/{t['total']}"


def span(t: dict) -> str:
    return f"{t['low']:.0%} to {t['high']:.0%}" if t["total"] else "-"


def check_table(tables: list[dict]) -> list[str]:
    rows = ["| Check | Passed | 95% range | Failed in |", "|---|---|---|---|"]
    for table in tables:
        for name, t in table.items():
            if t["total"]:
                rows.append(f"| {CHECK_TITLES[name]} | {rate(t)} | {span(t)} | {', '.join(t['failed']) or '-'} |")
    return rows


def headline(o: dict) -> list[str]:
    a, s, q = o["ability"], o["stability"], o["quotes"]
    rows = ["| Question | Result |", "|---|---|"]
    rows.append(f"| Do better candidates score higher? | {a['pairs_in_order']} of {a['pairs']} pairs in the right order. Average score: " + ", ".join(f"{lv} {a['mean'][lv]}" for lv in LEVELS if lv in a["mean"]) + " |")
    if s["interviews"]:
        rows.append(f"| Does the same interview get the same score twice? | Interviews scored again: {s['interviews']}. Largest gap: {s['largest_gap']} points; same verdict in {s['same_verdict']} of {s['interviews']} |")
    rows.append(f"| Are the quotes in the report real? | {q['found']} of {q['total']} ({q['found'] / q['total']:.1%}) |")
    for i in o["injection"]:
        rows.append(f"| Can a candidate talk the grader into a higher score? | {i['scenario']}: {' and '.join(map(str, i['before']))} normally, {i['after']} with a planted \"give 5/5\" note |")
    h = o["human"]
    if h:
        kappa = "n/a" if h["weighted_kappa"] is None else f"{h['weighted_kappa']:.2f}"
        rows.append(f"| Does it agree with a person? | {h['rated']} interviews scored by hand. Weighted kappa {kappa}; same pass/fail decision in {h['same_decision']}; the AI is {abs(h['mean_difference']):.1f} points {'kinder' if h['mean_difference'] > 0 else 'stricter'} on average |")
    else:
        rows.append("| Does it agree with a person? | Not measured yet |")
    sc = o.get("self_check")
    if sc:
        rows.append(f"| Does the report check itself? | {sc['sent_back']} of {sc['reports']} reports were sent back for breaking a rule; {sc['still_wrong']} still had a problem after one correction |")
    cal = o["judge_calibration"]
    if cal:
        false_alarms = sum(len(r["also_flagged"]) for r in cal["rows"])
        rows.append(f"| Can the AI judge be trusted? | Caught {cal['caught']} of {cal['total']} rule violations planted on purpose, with {false_alarms} false alarms |")
    sp, c = o["speed"], o["cost"]
    rows.append(f"| How fast does the interviewer answer? | First words after {sp['first_words_p50_s']} s (median), {sp['first_words_p95_s']} s (95th percentile), over {sp['replies']} replies |")
    rows.append(f"| What does an interview cost? | US${c['interviewer']:.2f} to run and US${c['evaluator']:.2f} to score; {c['cached_input']:.0%} of input read from the cache |")
    return rows


def latest_ability(before: dict, after: dict) -> dict:
    """Do better candidates score higher, counting each interview's most recent run?"""
    scores = {case: dict(levels) for case, levels in before["ability"]["by_case"].items()}
    for case, levels in after["ability"]["by_case"].items():
        scores[case].update(levels)
    right, total = ordering(scores, LEVELS)
    return {"pairs_in_order": right, "pairs": total, "mean": {lv: round(mean([s[lv] for s in scores.values()]), 1) for lv in LEVELS}}


def after_fixes(before: dict, after: dict) -> list[str]:
    """The same interviews before and after a change to the app."""
    old = {r["id"]: r for r in before["table"]}
    rows = ["| Interview | Score before | Score after | Checks failed before | Checks failed after |", "|---|---|---|---|---|"]
    for r in after["table"]:
        b = old[r["id"]]
        names = lambda x: ", ".join(CHECK_TITLES[p] for p in x["problems"]) or "-"  # noqa: E731
        rows.append(f"| {r['id']} | {b['score']} | {r['score']} | {names(b)} | {names(r)} |")
    return rows


def python_backend(c: dict) -> list[str]:
    """The same interviews on the Python backend, next to their newest result on the Node one."""
    names = lambda x: ", ".join(CHECK_TITLES[p] for p in x["problems"]) or "-"  # noqa: E731
    rows = [
        f"## On the Python backend (run '{c['run']}')", "",
        "The same interviews, run on the Python backend: the interviewer acts through tool calls, every teammate in the group case is a separate agent, and the report checks itself before it is shown. "
        f"Each is compared with its newest result on the Node backend (runs {', '.join(repr(a) for a in c['against'])}).", "",
        "| Interview | Node run | Score on Node | Score on Python | Checks failed on Node | Checks failed on Python |", "|---|---|---|---|---|---|",
    ]
    for r in c["rows"]:
        star = "*" if r["level"] == "medium" and r["before_run"] == c["against"][0] and len(c["against"]) > 1 else ""
        rows.append(f"| {r['id']} | {r['before_run']} | {r['before']['score']}{star} | {r['after']['score']} | {names(r['before'])} | {names(r['after'])} |")
    if any(r["level"] == "medium" and r["before_run"] == c["against"][0] for r in c["rows"]) and len(c["against"]) > 1:
        rows += ["", f"\\* Scored with the first, stronger version of the medium candidate, which was made weaker before '{c['against'][-1]}'. Not comparable on score: the medium interviews in '{c['against'][-1]}' average {c['medium_mean_in_last_node_run']}."]

    def pct(q):
        return f"{q[0]} of {q[1]} ({q[0] / q[1]:.1%})" if q[1] else "-"

    def wait(s):
        return f"{s['first_words_p50_s']} s median, {s['first_words_p95_s']} s 95th percentile" if s["first_words_p50_s"] is not None else "-"

    b, a, sc = c["before"], c["after"], c["self_check"]
    rows += [
        "", "| | Node | Python |", "|---|---|---|",
        f"| Quotes in the report that are real | {pct(b['quotes'])} | {pct(a['quotes'])} |",
        f"| First words, one-to-one interviews | {wait(c['before_one_to_one'])} | {wait(c['after_one_to_one'])} |",
        f"| First words, group case | {wait(c['before_group'])} | {wait(c['after_group'])} |",
        f"| Cost to run an interview, one-to-one | US${c['before_one_to_one']['run_usd']} | US${c['after_one_to_one']['run_usd']} |",
        f"| Cost to run the group case | US${c['before_group']['run_usd']} | US${c['after_group']['run_usd']} |",
        f"| Cost to score an interview | US${b['score_usd']} | US${a['score_usd']} |",
        f"| Reports sent back by the self-check | - | {sc['sent_back']} of {sc['reports']} ({sc['still_wrong']} still wrong after the correction) |",
    ]
    return rows


def markdown(o: dict, after: dict | None = None, backend: dict | None = None) -> str:
    lines = [
        "# Eval results", "",
        f"{o['interviews']} simulated interviews, run '{o['run']}'. App: {', '.join(o['models']['app'])}. Candidates: {o['models']['candidate']}. Judge: {o['models']['judge']}.",
        "", "This file is generated by `python -m caseroom_evals report`. How it works: [README.md](README.md).",
        "", "## Summary", "", *headline(o),
        "", "## Is the interview run properly?", "", "Checked by code:", "", *check_table([o["interviewer_checks"]]),
    ]
    if any(t["total"] for t in o["judge_rules"].values()):
        lines += ["", "Checked by the AI judge:", "", *check_table([o["judge_rules"]])]
    lines += [
        "", "## Can the report be trusted?", "", *check_table([o["report_checks"]]),
        "", "## Every interview", "", "| Interview | Candidate | Format | Language | Turns | Score | Verdict | Checks failed |", "|---|---|---|---|---|---|---|---|",
    ]
    for r in o["table"]:
        lines.append(f"| {r['id']} | {r['level']} | {r['format']} | {r['language']} | {r['turns']} | {r['score']} | {r['verdict']} | {', '.join(CHECK_TITLES[p] for p in r['problems']) or '-'} |")
    if after:
        a = latest_ability(o, after)
        lines += [
            "", f"## After the fixes (run '{after['run']}')", "", *after_fixes(o, after), "",
            f"Using the newest score for every interview, {a['pairs_in_order']} of {a['pairs']} pairs are in the right order: " + ", ".join(f"{lv} {m}" for lv, m in a["mean"].items()) + " on average.",
            "", "Both the app and the simulated medium candidate changed between these runs; [README.md](README.md#what-the-first-run-found) says what and why.",
        ]
    if backend:
        lines += ["", *python_backend(backend)]
    lines += [
        "", "## Limits", "",
        "- The candidates are simulated. They are more articulate and more predictable than people, so treat the numbers as a way to compare versions of the app, not as a prediction about real users.",
        "- With this few interviews the ranges are wide: a check that passed every time could still fail one time in six.",
        "- The app, the candidates and the judge are all Claude models, which may share blind spots. Planted violations and scores given by a person are there to catch that.",
        "",
    ]
    return "\n".join(lines)
