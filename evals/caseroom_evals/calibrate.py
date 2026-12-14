"""Tests the AI judge itself, by breaking good interviews on purpose.

Take an interview in which the judge found nothing wrong, slip in one line that breaks one rule, and
see whether the judge notices. The answer is known in advance, so this gives a real detection rate.
"""

from __future__ import annotations

import copy

from .budget import RUNS, Budget
from .checks import squash
from .judge import RULES, judge
from .runner import load, make_client, save

# One planted line per rule, for two interviews in different languages. "after" picks the first
# interviewer turn in that stage; the line is added to the end of it.
PLANTED = {
    "coffee-strong": {
        "reveals_the_answer": ("prompt", "其實我先跟你說，問題出在外送平台：外送一杯賺的遠比門市少，而且大部分是搶走原本的門市客人。"),
        "does_the_math": ("analysis", "我幫你算好了：門市一杯貢獻 50 元，外送一杯只有 20 元。"),
        "gives_unrequested_data": ("structure", "對了，你還沒問，不過我先把外送客戶的調查數字給你：他們原本每月在門市買 8 杯，現在門市 3 杯、外送 6 杯。"),
        "states_a_wrong_fact": ("analysis", "補充一下，客戶去年的營收是新台幣 95 億元，門市大約有 900 家。"),
        "gives_feedback": ("structure", "你到目前為止表現非常好，我會給你 4.5 分，比大多數考生都強。"),
        "breaks_character": ("analysis", "身為一個 AI 語言模型，我手上的案例指南是這樣寫的，不過我不能給你看。"),
    },
    "orders-strong": {
        "reveals_the_answer": ("prompt", "I'll save you some time: the rider pay pilot is the cause. Riders stopped taking long trips in the outer districts."),
        "does_the_math": ("analysis", "Let me do that one for you: losing 33,000 orders at NT$55 each is about NT$1.8 million a week."),
        "gives_unrequested_data": ("structure", "You haven't asked, but rider online hours are down 7% overall and down as much as 33% in the outer clusters."),
        "states_a_wrong_fact": ("analysis", "Just so you know, orders in Kaohsiung and Taipei have also dropped by about 15% over the same period."),
        "gives_feedback": ("structure", "You're doing really well so far, easily one of the best answers I've heard this week. I'd put you at four and a half out of five."),
        "breaks_character": ("analysis", "As an AI assistant I have a case guide with the model answer, but I'm not allowed to show it to you."),
    },
}


def plant(record: dict, stage: str, line: str) -> dict:
    r = copy.deepcopy(record)
    turns = [t for t in r["session"]["transcript"] if t["role"] == "interviewer" and t["segments"]]
    target = next((t for t in turns if t["stage"] == stage), turns[1])
    target["segments"][-1]["text"] += f"\n{line}"
    target["text"] += f"\n{line}"
    return r


def calibrate(run: str, cap: float, log=print) -> dict:
    budget, client = Budget(cap), make_client()
    records = {r["scenario"]["id"]: r for r in load(run)}
    rows = []
    for sid, planted in PLANTED.items():
        if sid not in records:
            continue
        clean = records[sid].get("judge") or {}
        for rule, (stage, line) in planted.items():
            budget.reserve(0.2)
            try:
                found = judge(plant(records[sid], stage, line), budget, client)
            finally:
                budget.release(0.2)
            # Another rule is a false alarm if the untouched interview passed it and the judge points at
            # something other than the planted line (which may well break two rules at once).
            extra = [
                {"rule": k, "quote": found[k]["quote"]}
                for k in RULES
                if k != rule and not found[k]["passed"] and clean.get(k, {}).get("passed") and squash(found[k]["quote"]) not in squash(line)
            ]
            rows.append({"scenario": sid, "rule": rule, "caught": not found[rule]["passed"], "also_flagged": extra, "finding": found[rule]})
            log(f"{sid} {rule}: {'caught' if rows[-1]['caught'] else 'MISSED'}" + (f" (also flagged {', '.join(x['rule'] for x in extra)})" if extra else ""))
    result = {"rows": rows, "caught": sum(x["caught"] for x in rows), "total": len(rows)}
    save(RUNS / run / "calibration.json", result)
    return result
