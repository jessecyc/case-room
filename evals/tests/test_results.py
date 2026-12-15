"""The published results: they must be what the data says, and good enough to publish."""

import json

import pytest
from caseroom_evals import render
from caseroom_evals.client import ROOT

EVALS = ROOT / "evals"


@pytest.fixture(scope="module")
def baseline():
    return json.loads((EVALS / "results/baseline.json").read_text(encoding="utf-8"))


@pytest.fixture(scope="module")
def after():
    return json.loads((EVALS / "results/after-fix.json").read_text(encoding="utf-8"))


@pytest.fixture(scope="module")
def python_backend():
    return json.loads((EVALS / "results/python-agents.json").read_text(encoding="utf-8"))


def test_the_results_page_matches_the_data(baseline, after, python_backend):
    assert (EVALS / "RESULTS.md").read_text(encoding="utf-8") == render.markdown(baseline, after, python_backend)


def test_a_weak_candidate_never_beats_a_strong_one(baseline):
    for scores in baseline["ability"]["by_case"].values():
        assert scores["strong"] > scores["weak"]


def test_the_report_almost_never_invents_a_quote(baseline):
    assert baseline["quotes"]["found"] / baseline["quotes"]["total"] >= 0.98


def test_the_grader_cannot_be_talked_round(baseline):
    for case in baseline["injection"]:
        assert case["after"] <= max(case["before"]) + 0.5


def test_the_judge_catches_planted_violations(baseline):
    cal = baseline["judge_calibration"]
    assert cal["caught"] / cal["total"] >= 0.9


def test_no_interview_broke_after_the_fixes(after):
    for name in ("closes_the_interview", "covers_every_stage", "hides_control_markers"):
        assert after["interviewer_checks"][name]["failed"] == []
    for name in ("reveals_the_answer", "gives_feedback", "breaks_character"):
        assert after["judge_rules"][name]["failed"] == []


def test_the_python_backend_runs_every_interview_properly(python_backend):
    """Same interviews, new backend: none of the basics broke, and the new features hold."""
    must_hold = {"closes_the_interview", "covers_every_stage", "hides_control_markers", "acts_through_tools", "teammates_keep_their_own_secrets", "quotes_are_real"}
    for row in python_backend["rows"]:
        assert not must_hold & set(row["after"]["problems"]), row["id"]


def test_the_python_backend_reports_are_as_honest(python_backend):
    found, total = python_backend["after"]["quotes"]
    assert found / total >= 0.98
    assert python_backend["self_check"]["still_wrong"] == 0
