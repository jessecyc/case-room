"""Everything outside the interview room: pages, safety guards, API key, settings, updates, library, drills."""

import json
import os

import pytest
from caseroom_evals.client import ROOT, CaseRoomError
from fake_claude import GOOD_KEY, OTHER_KEY, REFERRAL_CODE, REVOKED_KEY, ApiError

# ------------------------------------------------------------------ pages


@pytest.mark.parametrize("path", ["/", "/history", "/room/anything", "/js/main.js", "/css/app.css", "/vendor/marked.js", "/vendor/purify.js"])
def test_pages_and_scripts_are_served(app, path):
    assert app.request("GET", path).status_code == 200


def test_every_screen_exists():
    views = {p.stem for p in (ROOT / "public/js/views").glob("*.js")}
    assert views >= {"home", "setup", "room", "report", "library", "drills", "playbook", "history", "settings"}
    assert (ROOT / "public/js/onboarding.js").exists()
    assert (ROOT / "public/js/speech.js").exists()


@pytest.mark.parametrize("launcher", ["Case Room.bat", "Case Room.command", "case-room.sh", "scripts/launcher.mjs"])
def test_one_click_launchers_exist(launcher):
    assert (ROOT / launcher).exists()


def test_unknown_api_route_is_a_json_404(app):
    r = app.request("GET", "/api/nope")
    assert r.status_code == 404 and "error" in r.json()


# ------------------------------------------------------------------ safety guards


def test_foreign_host_header_is_blocked(app):
    assert app.request("GET", "/api/status", headers={"host": "evil.example"}).status_code == 403


@pytest.mark.parametrize("origin", ["https://evil.example", "null"])
def test_other_websites_cannot_write(app, origin):
    r = app.request("POST", "/api/sessions", {"format": "fit"}, headers={"origin": origin})
    assert r.status_code == 403


def test_writes_must_be_json(app):
    r = app.http.post("/api/sessions", content="format=fit", headers={"content-type": "application/x-www-form-urlencoded"})
    assert r.status_code == 415


# ------------------------------------------------------------------ API key


def test_status_shows_a_connected_key_without_revealing_it(app):
    s = app.get("/api/status")
    assert s["apiReady"] is True
    assert GOOD_KEY not in json.dumps(s)
    assert s["keyPreview"].endswith(GOOD_KEY[-4:])


def test_no_key_means_demo_mode(demo_app):
    s = demo_app.get("/api/status")
    assert s["apiReady"] is False and s["hasEnvKey"] is False


def test_a_badly_formatted_key_is_refused(private_app):
    with pytest.raises(CaseRoomError, match="400"):
        private_app.call("POST", "/api/settings/key", {"key": "hello"})


def test_a_key_claude_rejects_never_replaces_a_working_one(private_app):
    with pytest.raises(CaseRoomError, match="400"):
        private_app.call("POST", "/api/settings/key", {"key": REVOKED_KEY})
    assert private_app.get("/api/status")["apiReady"] is True
    assert not (private_app.user_dir / ".env").exists()


def test_a_new_key_is_saved_and_used(private_app):
    r = private_app.call("POST", "/api/settings/key", {"key": OTHER_KEY})
    assert r["apiReady"] is True
    assert f"ANTHROPIC_API_KEY={OTHER_KEY}" in (private_app.user_dir / ".env").read_text()


def test_saving_a_key_keeps_the_rest_of_the_env_file(private_app):
    env = private_app.user_dir / ".env"
    env.write_text("PORT=3300\nANTHROPIC_API_KEY=old\n")
    private_app.call("POST", "/api/settings/key", {"key": OTHER_KEY})
    assert env.read_text().splitlines() == ["PORT=3300", f"ANTHROPIC_API_KEY={OTHER_KEY}"]


def test_a_key_can_be_removed(private_app):
    r = private_app.call("POST", "/api/settings/key", {"key": ""})
    assert r["apiReady"] is False


def test_the_connection_can_be_tested(app):
    assert app.call("POST", "/api/settings/test")["apiReady"] is True


# ------------------------------------------------------------------ referral codes


@pytest.fixture
def no_key_app(claude, tmp_path):
    """Someone who has no key of their own."""
    from caseroom_evals.client import running_server
    from conftest import server_env

    with running_server(tmp_path, server_env(claude, key="")) as client:
        client.user_dir = tmp_path
        yield client


def test_a_referral_code_replaces_the_need_for_a_key(no_key_app, claude):
    assert no_key_app.get("/api/status")["apiReady"] is False
    r = no_key_app.call("POST", "/api/settings/referral", {"code": REFERRAL_CODE})
    assert (r["apiReady"], r["credMode"]) == (True, "referral")
    assert REFERRAL_CODE not in json.dumps(no_key_app.get("/api/status"))
    assert f"CASEROOM_REFERRAL_CODE={REFERRAL_CODE}" in (no_key_app.user_dir / ".env").read_text()
    sid = no_key_app.create(firmId="bcg", format="candidate_led")["id"]
    claude.queue("[[STAGE:opening]]\n你好。")
    no_key_app.turn(sid, "start")
    assert claude.requests[-1]["key"] == REFERRAL_CODE  # the relay gets the code, never a key


def test_a_wrong_referral_code_is_refused(no_key_app):
    with pytest.raises(CaseRoomError, match="推薦碼不正確"):
        no_key_app.call("POST", "/api/settings/referral", {"code": "wrong-code"})
    with pytest.raises(CaseRoomError, match="格式"):
        no_key_app.call("POST", "/api/settings/referral", {"code": "has spaces!"})
    assert not (no_key_app.user_dir / ".env").exists()


def test_stopping_a_referral_code_goes_back_to_your_own_key(private_app, claude):
    private_app.call("POST", "/api/settings/referral", {"code": REFERRAL_CODE})
    r = private_app.call("POST", "/api/settings/referral", {"code": ""})
    assert (r["apiReady"], r["credMode"]) == (True, "key")
    assert "CASEROOM_REFERRAL_CODE" not in (private_app.user_dir / ".env").read_text()


def test_the_relays_own_refusals_are_shown(no_key_app, claude):
    no_key_app.call("POST", "/api/settings/referral", {"code": REFERRAL_CODE})
    claude.queue(ApiError(429, "rate_limit_error", "這個推薦碼今天的額度用完了，明天再試。", retry=False))
    with pytest.raises(CaseRoomError, match="今天的額度用完了"):
        no_key_app.call("POST", "/api/drills/grade", {"kind": "frameworks", "answer": "x"})


def test_referral_codes_are_off_until_there_is_a_relay(claude, tmp_path):
    from caseroom_evals.client import running_server
    from conftest import server_env

    with running_server(tmp_path, server_env(claude) | {"CASEROOM_RELAY_URL": ""}) as client:
        assert client.get("/api/status")["referralAvailable"] is False
        with pytest.raises(CaseRoomError, match="還沒有開放"):
            client.call("POST", "/api/settings/referral", {"code": REFERRAL_CODE})


# ------------------------------------------------------------------ settings and updates


def test_settings_are_saved(private_app):
    private_app.call("PUT", "/api/settings", {"model": "claude-sonnet-5-5", "interviewerEffort": "medium", "candidateName": "Amy", "speechRate": 1.2, "autoUpdate": False})
    s = private_app.get("/api/settings")["settings"]
    assert (s["model"], s["interviewerEffort"], s["candidateName"], s["speechRate"], s["autoUpdate"]) == ("claude-sonnet-5-5", "medium", "Amy", 1.2, False)


def test_invalid_settings_are_ignored(private_app):
    before = private_app.get("/api/settings")["settings"]
    private_app.call("PUT", "/api/settings", {"model": "gpt-1", "evaluatorEffort": "extreme", "speechRate": 99})
    assert private_app.get("/api/settings")["settings"] == before


def test_four_models_are_offered(app):
    assert len(app.get("/api/settings")["models"]) == 4


def test_version_names_the_author(app):
    v = app.get("/api/version")
    assert v["version"] and "Jesse" in v["author"]


def test_a_newer_release_is_announced(app, claude):
    claude.release = {"tag_name": "v99.0.0", "name": "v99.0.0", "body": "", "html_url": "https://example.test", "tarball_url": "https://example.test/x"}
    u = app.get("/api/update?force=1")
    assert u["available"] is True and u["latest"] == "99.0.0"


def test_no_release_means_up_to_date(app):
    assert app.get("/api/update?force=1")["available"] is False


# ------------------------------------------------------------------ firms, cases, playbook


def test_the_firms_that_were_asked_for_are_all_there(app):
    ids = {f["id"] for f in app.get("/api/firms")}
    assert len(ids) == 20
    assert ids >= {"mckinsey", "bcg", "bain", "mastercard", "accenture", "deloitte", "pwc", "kpmg", "ey", "lek", "oliver_wyman", "inhouse_tech", "inhouse_corporate"}


def test_library_covers_every_case_format(app):
    cases = app.get("/api/cases")
    assert len(cases) >= 14
    assert {f for c in cases for f in c["formats"]} >= {"interviewer_led", "candidate_led", "written", "group"}


def test_the_sizing_bank_is_not_part_of_the_case_library(app):
    assert not any(c["id"].startswith("ms-") for c in app.get("/api/cases"))


def test_the_case_list_contains_no_answers(app):
    text = json.dumps(app.get("/api/cases"))
    assert not any(k in text for k in ("structureGuide", "recommendation", "commonMistakes", "interviewerNotes"))


def test_full_guide_is_available_on_request(app):
    assert app.get("/api/cases/coffee-chain-profitability/guide")["structureGuide"]


def test_built_in_cases_cannot_be_deleted(app):
    with pytest.raises(CaseRoomError, match="400"):
        app.call("DELETE", "/api/cases/coffee-chain-profitability")


def a_generated_case(**changes):
    case = json.loads((ROOT / "data/cases/coffee-chain-profitability.json").read_text(encoding="utf-8"))
    return json.dumps(case | {"id": "my-new-case"} | changes, ensure_ascii=False)


def test_ai_can_write_a_case_that_can_be_played_and_deleted(private_app, claude):
    claude.queue(a_generated_case())
    events = private_app.stream("/api/cases/generate", {"industry": "retail"})
    assert events[-1]["type"] == "done", events[-1]
    cid = events[-1]["case"]["id"]
    assert next(c for c in private_app.get("/api/cases") if c["id"] == cid)["source"] == "generated"
    assert private_app.create(firmId="bcg", format="candidate_led", caseId=cid)["caseInfo"]["id"] == cid
    private_app.call("DELETE", f"/api/cases/{cid}")
    assert cid not in {c["id"] for c in private_app.get("/api/cases")}


def test_a_broken_generated_case_is_repaired_once(private_app, claude):
    claude.queue(a_generated_case(exhibits="oops"), a_generated_case())
    events = private_app.stream("/api/cases/generate", {"industry": "retail"})
    assert events[-1]["type"] == "done", events[-1]
    assert any(e.get("stage") == "repairing" for e in events)


def test_case_generation_failure_is_reported(private_app, claude):
    claude.queue("no json here", "still no json")
    assert private_app.stream("/api/cases/generate", {})[-1]["type"] == "error"


def test_playbook_articles_open(app):
    index = app.get("/api/playbook")
    assert len(index) == 10
    for a in index:
        assert len(app.request("GET", f"/api/playbook/{a['slug']}").text) > 200


# ------------------------------------------------------------------ drills


@pytest.mark.parametrize("bank", ["market_sizing", "frameworks", "synthesis", "fit_questions"])
def test_drill_banks_have_questions(app, bank):
    assert len(app.get(f"/api/drills/{bank}")) >= 5


def test_chart_drills_come_from_the_cases(app):
    drills = app.get("/api/drills/charts")
    assert len(drills) >= 40 and all(d["exhibit"] for d in drills)


def test_drill_answers_are_graded_by_ai_and_logged(private_app):
    item = private_app.get("/api/drills/frameworks")[0]
    r = private_app.call("POST", "/api/drills/grade", {"kind": "frameworks", "itemId": item["id"], "prompt": "q", "answer": "Revenue and cost"})
    assert r["demo"] is False and {"score", "strengths", "improvements", "modelAnswer"} <= r["grade"].keys()
    assert private_app.get("/api/drills/log")[0]["itemId"] == item["id"]


def test_an_empty_drill_answer_is_refused(app):
    with pytest.raises(CaseRoomError, match="400"):
        app.call("POST", "/api/drills/grade", {"kind": "frameworks", "answer": " "})


def test_self_scored_drills_are_logged(private_app):
    private_app.call("POST", "/api/drills/log", {"kind": "mental_math", "score": 8, "detail": {"total": 10}})
    assert private_app.get("/api/drills/log")[0]["score"] == 8


def test_demo_mode_drills_show_the_reference_answer(demo_app):
    item = demo_app.get("/api/drills/frameworks")[0]
    r = demo_app.call("POST", "/api/drills/grade", {"kind": "frameworks", "itemId": item["id"], "answer": "x"})
    assert r["demo"] is True and r["reference"]["id"] == item["id"]


def test_grading_errors_are_readable(app, claude):
    claude.queue(ApiError(400, "invalid_request_error", "Your credit balance is too low"))
    with pytest.raises(CaseRoomError, match="額度不足"):
        app.call("POST", "/api/drills/grade", {"kind": "frameworks", "answer": "x"})


def test_this_run_is_isolated_from_real_files():
    # A safety net for the test-suite itself: the fixtures must never inherit the real key.
    assert GOOD_KEY != os.environ.get("ANTHROPIC_API_KEY")
