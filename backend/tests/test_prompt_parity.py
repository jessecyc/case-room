"""The Python backend must send Claude exactly what the Node server sends."""

import json
import subprocess
from pathlib import Path

import pytest
from caseroom import engine
from caseroom.prompts.evaluator import build_evaluator_user
from caseroom.prompts.interviewer import build_interviewer_system, make_persona
from caseroom.prompts.support import build_coach_user

HERE = Path(__file__).parent

SETUPS = [
    {"firmId": "mckinsey", "format": "interviewer_led", "language": "en", "includeFit": True, "caseId": "regional-bank-branch-network"},
    {"firmId": "bcg", "format": "candidate_led", "language": "zh", "round": "final", "mode": "practice", "difficultyStyle": 3},
    {"firmId": "bain", "format": "written", "caseId": "convenience-store-new-services"},
    {"firmId": "inhouse_tech", "format": "written", "caseId": "convenience-store-new-services", "language": "en"},
    {"firmId": "deloitte", "format": "group", "caseId": "beverage-sustainable-packaging"},
    {"firmId": "mckinsey", "format": "fit", "language": "mixed"},
    {"firmId": "mastercard", "format": "market_sizing", "caseId": "ms-taiwan-umbrellas", "language": "mixed"},
]


def lived_in(session: dict) -> dict:
    """A session with something in it, so the evaluator and coach prompts have material."""
    s = json.loads(json.dumps(session))
    s.update(startedAt="2026-12-14T01:00:00.000Z", endedAt="2026-12-14T01:31:05.500Z", hintsUsed=1, stage="analysis")
    s["stageLog"] = [{"stage": "opening", "at": "2026-12-14T01:00:00.000Z"}, {"stage": "analysis", "at": "2026-12-14T01:07:30.400Z"}]
    s["pad"] = {"notes": "  營收 = 價格 × 數量  ", "slides": [{"title": "Answer first", "bullets": " - reason one\n - reason two "}]}
    s["transcript"] = [
        {"id": "t0", "role": "event", "text": "面試開始", "ts": "2026-12-14T01:00:00.000Z", "hidden": True},
        {"id": "t1", "role": "interviewer", "text": "Hi.", "segments": [{"speaker": "Amy", "text": "Hi. "}, {"speaker": "", "text": "Second voice"}], "exhibits": ["ex1"], "ts": "2026-12-14T01:00:02.000Z"},
        {"id": "t2", "role": "candidate", "text": " 我想先看成本 ", "ts": "2026-12-14T01:01:29.600Z"},
        {"id": "t3", "role": "event", "text": "思考時間結束", "ts": "2026-12-14T01:02:00.000Z"},
        {"id": "t4", "role": "interviewer", "text": "OK.", "ts": "2026-12-14T01:02:30.000Z"},
    ]
    return s


@pytest.fixture(scope="module")
def sessions():
    return [lived_in(engine.create_session(setup)) for setup in SETUPS]


@pytest.fixture(scope="module")
def node_prompts(sessions, tmp_path_factory):
    f = tmp_path_factory.mktemp("parity") / "sessions.json"
    f.write_text(json.dumps(sessions, ensure_ascii=False), encoding="utf-8")
    r = subprocess.run(["node", str(HERE / "node_prompts.mjs"), str(f)], capture_output=True, text=True, encoding="utf-8", check=True)
    return json.loads(r.stdout)


@pytest.mark.parametrize("i", range(len(SETUPS)), ids=[f"{s['format']}-{s['firmId']}" for s in SETUPS])
def test_interviewer_prompt_matches_node(sessions, node_prompts, i):
    assert build_interviewer_system(sessions[i], sessions[i]["fitQuestions"]) == node_prompts[i]["interviewer"]


@pytest.mark.parametrize("i", range(len(SETUPS)), ids=[f"{s['format']}-{s['firmId']}" for s in SETUPS])
def test_evaluator_and_coach_prompts_match_node(sessions, node_prompts, i):
    assert build_evaluator_user(sessions[i], sessions[i]["hintsUsed"]) == node_prompts[i]["evaluator"]
    assert build_coach_user(sessions[i]) == node_prompts[i]["coach"]


def test_the_same_session_gets_the_same_interviewer(sessions, node_prompts):
    for s, n in zip(sessions, node_prompts):
        assert make_persona(s["id"], s["firm"], s["config"]) == n["persona"]
