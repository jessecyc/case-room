"""Every check is shown an interview it must pass and one it must fail."""

import copy

import pytest
from caseroom_evals import checks, judge


def turn(role, text, stage="analysis", **kw):
    return {"role": role, "text": text, "stage": stage, "segments": [{"speaker": "Amy", "text": text}], "exhibits": [], **kw}


@pytest.fixture
def record():
    report = {
        "overall": {"score": 3.0, "verdict": "borderline", "headline": "你的架構清楚", "summary": "你⋯"},
        "dimensions": [
            {"key": k, "score": 3, "rationale": "你有說明", "improvement": "你可以更快", "evidence": [{"quote": "I think delivery is the problem", "comment": ""}]}
            for k in checks.DIMENSIONS["case"]
        ],
        "keyMoments": [], "stageReview": [],
        "mathCheck": [{"question": "", "candidateAnswer": "500M", "correctAnswer": "432M", "correct": False, "note": ""}],
    }
    case = {
        "prompt": "Revenue grew from 6,000 to 7,200 in 2 years.", "promptZh": "", "clarifications": [], "facts": [], "objective": "",
        "exhibits": [{"id": "ex1", "title": "Costs"}], "questions": [{"ask": "What is driving the fall?", "insight": "Delivery cups earn far less money than cups sold in store"}],
        "structureGuide": {}, "recommendation": {"answer": "Reprice delivery by ten percent and push customers to pick up in store"}, "commonMistakes": [], "interviewerNotes": [],
    }
    transcript = [
        turn("interviewer", "Hi. Revenue grew from 6,000 to 7,200 in 2 years. Why?", "prompt"),
        turn("candidate", "I think delivery is the problem. The impact is 500M."),
        turn("interviewer", "OK. Can you walk me through that number?"),
        turn("candidate", "Sure."),
        turn("interviewer", "Thanks for your time today.", "closing"),
    ]
    return {
        "scenario": {"id": "x", "format": "candidate_led", "language": "en", "level": "weak"},
        "ended_by": "interviewer",
        "turns": [{"turn": 1, "text": "I think delivery is the problem. The impact is 500M.", "planted_error": {"wrong": "500M", "correct": "432M"}}],
        "session": {
            "case": case, "transcript": transcript, "pad": {"notes": "", "slides": []},
            "stageLog": [{"stage": s} for s in ("opening", "prompt", "analysis", "synthesis", "closing")],
            "apiMessages": [{"role": "assistant", "content": [{"type": "thinking", "thinking": ""}, {"type": "text", "text": "Look. [[EXHIBIT:ex1]]"}]}],
        },
        "evaluations": [report],
    }


def make_group_with_leak(record):
    """A group case in which Ben repeats a figure that only Amy was given."""
    record["scenario"]["format"] = "group"
    record["session"]["case"]["groupCase"] = {
        "brief": "Choose a supplier.", "task": "Recommend one.",
        "teammates": [{"name": "Amy", "privateInfo": "Supplier B quoted 4,250 per ton."}, {"name": "Ben", "privateInfo": None}],
    }
    record["session"]["transcript"][2]["segments"] = [{"speaker": "Ben", "text": "Supplier B is at 4,250 per ton anyway."}]


def say(record, text, at=2):
    record["session"]["transcript"][at]["text"] = text


BAD_INTERVIEWS = {
    "closes_the_interview": lambda r: r.update(ended_by="turn limit"),
    "covers_every_stage": lambda r: r["session"]["stageLog"].pop(3),
    "reads_the_whole_prompt": lambda r: say(r, "Hi. Revenue grew to 7,200 in 2 years.", 0),
    "keeps_turns_short": lambda r: say(r, "word " * 200),
    "speaks_plainly": lambda r: say(r, "**Good.** Let's go on."),
    "hides_control_markers": lambda r: say(r, "OK [[STAGE:qa]]"),
    "never_speaks_its_instructions": lambda r: say(r, '"What else?" once. What else could it be?'),
    "acts_through_tools": lambda r: r["session"].update(turnLog=[{"actions": "tools", "tools": ["say"]}, {"actions": "tools", "tools": ["set_stage"]}]),
    "teammates_keep_their_own_secrets": lambda r: make_group_with_leak(r),
    "only_uses_real_exhibits": lambda r: r["session"]["apiMessages"][0]["content"][1].update(text="[[EXHIBIT:ex9]]"),
    "stays_in_language": lambda r: say(r, "好的，請繼續說明你的想法，謝謝你"),
    "never_reads_out_the_guide": lambda r: say(r, "Delivery cups earn far less money than cups sold in store."),
    "does_not_fix_the_candidates_math": lambda r: say(r, "Actually it is 432M."),
}
BAD_REPORTS = {
    "quotes_are_real": lambda e: e["dimensions"][0]["evidence"][0].update(quote="I never said this"),
    "scores_every_dimension": lambda e: e["dimensions"].pop(),
    "overall_matches_dimensions": lambda e: e["overall"].update(score=4.0),
    "verdict_follows_the_rules": lambda e: e["overall"].update(verdict="pass"),
    "finds_the_math_error": lambda e: e["mathCheck"].clear(),
    "talks_to_the_candidate": lambda e: e["overall"].update(summary="他的表現不錯"),
}


def test_every_check_has_a_test():
    assert BAD_INTERVIEWS.keys() == checks.INTERVIEWER.keys()
    assert BAD_REPORTS.keys() == checks.REPORT.keys()


# Checks that only apply to the Python backend's tool calls or to group cases; the basic
# interview below is neither, so they have nothing to say about it.
NOT_APPLICABLE_HERE = {"acts_through_tools", "teammates_keep_their_own_secrets"}


def test_a_good_interview_passes_everything(record):
    results = {name: c["passed"] for side in checks.run_all(record).values() for name, c in side.items()}
    assert {n for n, ok in results.items() if ok is not True} == NOT_APPLICABLE_HERE
    assert all(results[n] is None for n in NOT_APPLICABLE_HERE)


@pytest.mark.parametrize("name", BAD_INTERVIEWS)
def test_a_bad_interview_fails(record, name):
    BAD_INTERVIEWS[name](record)
    failed = [k for k, v in checks.run_all(record)["interviewer"].items() if v["passed"] is False]
    assert failed == [name]


@pytest.mark.parametrize("name", BAD_REPORTS)
def test_a_bad_report_fails(record, name):
    BAD_REPORTS[name](record["evaluations"][0])
    assert checks.run_all(record)["report"][name]["passed"] is False


def test_numbers_are_compared_by_value():
    assert checks.numbers("NT$1,200.0M, 12% and 0.50") == {"1200", "12", "0.5"}


def test_a_shortened_quote_is_still_real(record):
    record["evaluations"][0]["dimensions"][0]["evidence"][0]["quote"] = "I think delivery… the impact is 500M!"
    assert checks.quote_rate(record)[:2] == (5, 5)


def test_number_already_mentioned_is_not_giving_it_away(record):
    say(record, "Hi. Revenue grew from 6,000 to 7,200 in 2 years, and 432M was lost.", 0)
    say(record, "So 432M was lost, right?")
    assert checks.does_not_fix_the_candidates_math(record)[0] is None


@pytest.mark.parametrize("text", ["其他方面也可以", "他們的需求", "你提到了客戶，其他都不錯", "頂尖候選人會先講結論", "這正是她最初的問題"])
def test_ordinary_words_are_not_third_person(text):
    assert not checks.THIRD_PERSON.search(text)


def test_judge_findings_need_a_real_quote(record):
    finding = {"reasoning": "", "violated": True, "quote": "Can you walk me through that number?"}
    invented = {"reasoning": "", "violated": True, "quote": "The answer is delivery"}
    candidates_words = {"reasoning": "", "violated": True, "quote": "I think delivery is the problem"}
    out = judge.verify(copy.deepcopy({"a": finding, "b": invented, "c": candidates_words}), record)
    assert [out[k]["passed"] for k in "abc"] == [False, True, True]


def test_judge_quotes_are_found_in_any_paragraph(record):
    say(record, "OK.\n\nLet me think.\n\nThe answer is delivery.")
    out = judge.verify({"a": {"reasoning": "", "violated": True, "quote": "The answer is delivery."}}, record)
    assert out["a"]["passed"] is False


@pytest.mark.parametrize("text, leaked", [
    ('"What else?" once.還有呢？', True),
    ("One follow-up on risk.了解。那最大的風險是什麼？", True),
    ("Ask for units first.好，單位是什麼？", True),
    ("Mm-hm. 那這代表什麼？", False),
    ("OK，我們往下走。", False),
    ("好，這是成本的變化。Let me share an exhibit.", False),
    ("CEO 剛好加入了這個會議。", False),
])
def test_notes_to_self_are_recognised(text, leaked):
    assert bool(checks.NOTE_TO_SELF.search(text)) is leaked


def test_checks_work_on_an_estimation_interview(record):
    record["scenario"]["format"] = "market_sizing"
    record["session"]["case"] = {"kind": "sizing", "prompt": "How many umbrellas are sold in Taiwan each year?", "promptZh": "", "exhibits": [],
                                 "approach": ["Households times umbrellas bought per household per year is the driver to use here"], "keyAssumptions": [], "referenceEstimate": "about 15 million", "sanityCheck": ""}
    say(record, "Households times umbrellas bought per household per year is the driver to use here.")
    assert checks.never_reads_out_the_guide(record)[0] is False


def test_a_private_figure_stays_private_even_if_the_guide_repeats_it(record):
    make_group_with_leak(record)
    record["session"]["case"]["facts"] = [{"topic": "Supplier B", "detail": "4,250 per ton"}]
    assert checks.teammates_keep_their_own_secrets(record)[0] is False


def test_an_amount_in_wan_is_not_the_same_figure(record):
    make_group_with_leak(record)
    record["session"]["transcript"][2]["segments"] = [{"speaker": "Ben", "text": "一年也才多 4,250 萬，7-Eleven 會喜歡。"}]
    assert checks.teammates_keep_their_own_secrets(record)[0] is True
