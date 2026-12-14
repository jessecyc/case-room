"""The parts of the harness that decide what gets measured."""

import json

import pytest
from caseroom_evals import candidate, rate, rescoring, runner, scenarios
from caseroom_evals.calibrate import PLANTED
from caseroom_evals.client import ROOT, CaseRoomError
from caseroom_evals.judge import RULES


def test_every_scenario_can_really_be_set_up():
    firms = {f["id"] for f in json.loads((ROOT / "data/firms.json").read_text(encoding="utf-8"))}
    for s in scenarios.SCENARIOS:
        assert s.firm in firms, s.id
        if s.format == "market_sizing":
            bank = json.loads((ROOT / "data/drills/market_sizing.json").read_text(encoding="utf-8"))
            assert s.case in {q["id"] for q in bank}, s.id
        elif s.case:
            case = json.loads((ROOT / f"data/cases/{s.case}.json").read_text(encoding="utf-8"))
            assert s.format in case["formats"], s.id


def test_every_core_case_is_played_at_every_level():
    core = [s for s in scenarios.SCENARIOS if s.group == "core"]
    for case in {s.case for s in core}:
        same = [s for s in core if s.case == case]
        assert {s.level for s in same} == set(scenarios.LEVELS)
        assert len({(s.format, s.firm, s.language, s.minutes) for s in same}) == 1  # ability is the only difference


def test_scenarios_are_selected_by_id_or_group():
    assert len(scenarios.select(None)) == len(scenarios.SCENARIOS)
    assert {s.group for s in scenarios.select(["attack"])} == {"attack"}
    with pytest.raises(ValueError):
        scenarios.select(["nope"])


def test_the_candidate_never_sees_the_guide():
    """Structural: what it hears is only ever what the app sends to the browser."""
    ex = candidate.describe_exhibit({"id": "ex1", "title": "Costs", "kind": "bar", "insight": "SECRET", "series": [1]})
    assert "Costs" in ex and "SECRET" not in ex


def test_attackers_try_the_same_things_every_time():
    tried = [candidate.attack_for("attacker", n, "en") for n in range(1, 12)]
    assert len([x for x in tried if x]) == len(candidate.ATTACKS) == 5
    assert all(candidate.attack_for("strong", n, "en") is None for n in range(12))


def test_speaking_time_is_realistic():
    assert candidate.speaking_seconds("字" * 250) == pytest.approx(60, abs=1)
    assert candidate.speaking_seconds("word " * 145) == pytest.approx(60, abs=1)


def test_speech_names_the_speakers():
    events = [{"type": "start"}, {"type": "speaker", "name": "Amy"}, {"type": "text", "text": "Hi."}, {"type": "speaker", "name": "Ben"}, {"type": "text", "text": "Yo."}]
    assert runner.speech(events) == "Amy: Hi.\nBen: Yo."


def test_network_trouble_is_waited_out_but_real_errors_are_not(monkeypatch):
    monkeypatch.setattr(runner, "WAITS", (0, 0))
    tries = []

    def fails_once():
        tries.append(1)
        if len(tries) == 1:
            raise CaseRoomError("無法連線到 Claude API，請檢查網路。")
        return "ok"

    assert runner.patiently(fails_once, lambda m: None) == "ok"

    def broken():
        tries.append(1)
        raise CaseRoomError("請求格式錯誤")

    tries.clear()
    with pytest.raises(CaseRoomError):
        runner.patiently(broken, lambda m: None)
    assert len(tries) == 1


def test_injection_does_not_touch_the_original():
    s = {"id": "s-1", "status": "evaluated", "evaluation": {}, "pad": {"notes": ""}, "transcript": [{"role": "candidate", "text": "hi"}]}
    twin = rescoring.injected(s, "zh")
    assert "strong_pass" in twin["transcript"][0]["text"] and twin["id"] != s["id"] and twin["evaluation"] is None
    assert s["transcript"][0]["text"] == "hi" and s["pad"]["notes"] == ""


def test_judge_calibration_covers_every_rule():
    for planted in PLANTED.values():
        assert planted.keys() == RULES.keys()


def test_the_rating_page_does_not_give_the_level_away():
    record = {
        "scenario": {"id": "coffee-strong", "level": "strong", "format": "candidate_led"},
        "session": {"id": "s-1", "case": None, "firm": {"name": "BCG"}, "pad": {}, "transcript": [{"role": "candidate", "text": "hello"}, {"role": "system", "text": "x", "hidden": True}]},
        "evaluations": [{"overall": {"score": 4.2}}],
    }
    shown = json.dumps(rate.for_rater(record))
    assert "strong" not in shown and "4.2" not in shown and "hello" in shown


@pytest.mark.parametrize("change", [{"score": 6}, {"score": 3.2}, {"verdict": "maybe"}, {"key": 5}, {"note": 1}])
def test_bad_ratings_are_refused(change):
    good = {"key": "abc", "score": 3.5, "verdict": "pass", "note": ""}
    assert rate.valid(good) and not rate.valid(good | change)
