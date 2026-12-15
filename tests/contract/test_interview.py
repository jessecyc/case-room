"""The interview itself: every format, the control markers, failures, restarts, hints, reports and history."""

import json
import threading
import time

import pytest
from caseroom_evals.client import CaseRoomError
from fake_claude import ApiError, CutOff, Refusal

SECRET_KEYS = ("structureGuide", "commonMistakes", "interviewerNotes", "keyHypotheses")


def types(events):
    return [e["type"] for e in events]


def spoken(events):
    return "".join(e["text"] for e in events if e["type"] == "text")


# ------------------------------------------------------------------ setting up


@pytest.mark.parametrize("fmt", ["interviewer_led", "candidate_led", "written", "group", "fit", "async_video", "market_sizing"])
def test_every_format_can_be_set_up(app, fmt):
    s = app.create(firmId="bcg", format=fmt)
    assert s["status"] == "ready" and s["config"]["format"] == fmt
    assert (s["caseInfo"] is None) == (fmt in ("fit", "async_video"))


def test_setup_options_are_kept(app):
    c = app.create(firmId="mckinsey", format="interviewer_led", language="mixed", mode="practice", includeFit=True, fitMinutes=12, durationMin=40, round="final", difficultyStyle=3)["config"]
    assert (c["firmId"], c["language"], c["mode"], c["includeFit"], c["fitMinutes"], c["durationMin"], c["round"], c["difficultyStyle"]) == ("mckinsey", "mixed", "practice", True, 12, 40, "final", 3)


def test_a_random_case_keeps_its_title_hidden(app):
    assert app.create(firmId="bcg", format="candidate_led")["caseInfo"]["title"] is None
    assert app.create(firmId="bcg", format="candidate_led", caseId="coffee-chain-profitability")["caseInfo"]["title"]


def test_a_case_that_does_not_support_the_format_is_refused(app):
    with pytest.raises(CaseRoomError, match="400"):
        app.create(firmId="bcg", format="group", caseId="coffee-chain-profitability")


def test_the_interviewer_has_a_name_and_title(app):
    for _ in range(20):
        p = app.create(firmId="bcg", format="fit")["persona"]
        assert p["name"] and p["title"] and p["background"]


def test_answers_never_reach_the_browser_during_an_interview(app, interview):
    sid = interview()
    text = json.dumps(app.session(sid))
    assert not any(k in text for k in SECRET_KEYS)


# ------------------------------------------------------------------ a turn


def test_a_turn_streams_speech_and_saves_it(app, claude, interview):
    sid = interview()
    claude.queue("好，我們先看成本結構。")
    events = app.turn(sid, text="我想先看成本")
    assert types(events)[0] == "start" and types(events)[-1] == "done"
    assert spoken(events) == "好，我們先看成本結構。"
    last_two = app.session(sid)["transcript"][-2:]
    assert [(t["role"], t["text"]) for t in last_two] == [("candidate", "我想先看成本"), ("interviewer", "好，我們先看成本結構。")]


def test_markers_become_actions_and_are_never_spoken(app, claude, interview):
    sid = interview()
    claude.queue("[[STAGE:analysis]]\n給你看一張圖。\n[[EXHIBIT:ex1]]\n想一下。\n[[TIMER:90]]")
    events = app.turn(sid, text="有成本資料嗎")
    assert "[[" not in spoken(events)
    assert next(e for e in events if e["type"] == "stage")["stage"] == "analysis"
    assert next(e for e in events if e["type"] == "exhibit")["exhibit"]["id"] == "ex1"
    assert next(e for e in events if e["type"] == "timer")["seconds"] == 90
    s = app.session(sid)
    assert s["stage"] == "analysis" and [x["id"] for x in s["exhibits"]] == ["ex1"]


def test_an_exhibit_is_handed_over_only_once_and_must_exist(app, claude, interview):
    sid = interview()
    claude.queue("[[EXHIBIT:ex1]] a", "[[EXHIBIT:ex1]] b [[EXHIBIT:ex99]]")
    app.turn(sid, text="1")
    assert "exhibit" not in types(app.turn(sid, text="2"))


def test_square_brackets_in_speech_survive(app, claude, interview):
    sid = interview()
    claude.queue("範圍是 [1, 2] 和 [[not a marker]] 這樣")
    assert spoken(app.turn(sid, text="x")) == "範圍是 [1, 2] 和 [[not a marker]] 這樣"


def test_thinking_time_and_ready_signals(app, claude, interview):
    sid = interview()
    app.turn(sid, "ready")
    app.turn(sid, "timeup", text="好了")
    events = [t["text"] for t in app.session(sid)["transcript"] if t["role"] == "event"]
    assert "考生表示準備好了" in events and "思考時間結束" in events


def test_notes_can_be_shown_to_the_interviewer(app, claude, interview):
    sid = interview()
    app.turn(sid, "notes", text="這是我的架構", notes="1. 營收\n2. 成本")
    assert "1. 營收" in json.dumps(claude.last["messages"][-1], ensure_ascii=False)
    assert next(t for t in app.session(sid)["transcript"] if t["role"] == "candidate")["attachment"] == "1. 營收\n2. 成本"


def test_notepad_is_saved(app, interview):
    sid = interview()
    app.call("PUT", f"/api/sessions/{sid}/pad", {"notes": "我的筆記", "slides": [{"title": "T", "bullets": "B"}]})
    assert app.session(sid)["pad"] == {"notes": "我的筆記", "slides": [{"title": "T", "bullets": "B"}]}


def test_the_interviewer_can_end_the_interview(app, claude, interview):
    sid = interview()
    claude.queue("[[STAGE:closing]]\n謝謝你今天的時間。\n[[END]]")
    assert "end" in types(app.turn(sid, text="謝謝"))
    assert app.session(sid)["status"] == "completed"
    with pytest.raises(CaseRoomError, match="已經結束"):
        app.turn(sid, text="再一句")


def test_two_turns_at_once_are_refused(app, claude, interview):
    sid = interview()
    claude.gate = threading.Event()
    first = threading.Thread(target=app.turn, args=(sid,), kwargs={"text": "一"})
    first.start()
    try:
        deadline = time.monotonic() + 10
        while len(claude.requests) < 2 and time.monotonic() < deadline:
            time.sleep(0.02)
        with pytest.raises(CaseRoomError, match="還在回覆"):
            app.turn(sid, text="二")
    finally:
        claude.gate.set()
        first.join()


# ------------------------------------------------------------------ what is sent to Claude


def test_the_conversation_is_cached_and_only_ever_grows(app, claude, interview):
    sid = interview()
    app.turn(sid, text="第一句")
    first = claude.last
    app.turn(sid, text="第二句")
    second = claude.last

    def plain(messages):
        out = []
        for m in messages:
            blocks = [{"type": "text", "text": m["content"]}] if isinstance(m["content"], str) else m["content"]
            out.append((m["role"], [{k: v for k, v in b.items() if k != "cache_control"} for b in blocks]))
        return out

    assert second["system"] == first["system"]
    assert second["system"][0]["cache_control"] == {"type": "ephemeral"}
    assert plain(second["messages"])[: len(first["messages"])] == plain(first["messages"])
    assert second["messages"][-1]["content"][0]["cache_control"] == {"type": "ephemeral"}


def test_the_interviewer_gets_the_guide_and_the_rules(app, claude, interview):
    interview(firmId="bain", candidateName="x")
    system = claude.last["system"][0]["text"]
    assert "confidential_case_guide" in system and "Bain" in system and "Information discipline" in system


def test_refusal_fallback_is_on(app, claude, interview):
    interview()
    assert "server-side-fallback" in claude.requests[-1]["beta"] and claude.last["fallbacks"] == "default"
    # An interview that outlives its prompt (an update, another backend) goes on without its old thinking.
    assert "thinking-binding-controls" in claude.requests[-1]["beta"]
    assert claude.last["thinking"] == {"type": "adaptive", "block_binding": {"prefix_mismatch_behavior": "drop_block"}}


# ------------------------------------------------------------------ failures


@pytest.mark.parametrize("failure", [ApiError(400), CutOff("[[STAGE:analysis]]\n[[EXHIBIT:ex1]]\n說到一半"), Refusal("不")])
def test_a_failed_turn_leaves_no_trace(app, claude, interview, failure):
    sid = interview()
    before = app.session(sid)
    claude.queue(failure)
    with pytest.raises(CaseRoomError):
        app.turn(sid, text="這句要能重送")
    after = app.session(sid)
    for key in ("transcript", "stage", "stageLog", "exhibits", "status"):
        assert after[key] == before[key]
    claude.queue("好的。")
    assert spoken(app.turn(sid, text="這句要能重送")) == "好的。"


def test_a_failed_opening_leaves_the_interview_not_started(app, claude):
    sid = app.create(firmId="bcg", format="candidate_led")["id"]
    claude.queue(ApiError(400))
    with pytest.raises(CaseRoomError):
        app.turn(sid, "start")
    s = app.session(sid)
    assert s["status"] == "ready" and s["startedAt"] is None and s["transcript"] == []


# ------------------------------------------------------------------ unfinished interviews start over


def test_an_unfinished_interview_is_marked_and_starts_from_zero(app, claude, interview):
    sid = interview()
    app.turn(sid, text="做到一半")
    assert next(s for s in app.get("/api/sessions") if s["id"] == sid)["unfinished"] is True
    s = app.call("POST", f"/api/sessions/{sid}/restart")
    assert s["status"] == "ready" and s["transcript"] == [] and s["startedAt"] is None and s["restarts"] == 1


def test_restarting_changes_a_random_case_but_keeps_a_chosen_one(app, claude, interview):
    chosen = interview()
    assert app.call("POST", f"/api/sessions/{chosen}/restart")["caseInfo"]["id"] == "coffee-chain-profitability"
    drawn = interview(caseId="random")
    old = app.session(drawn)["caseInfo"]["id"]
    assert app.call("POST", f"/api/sessions/{drawn}/restart")["caseInfo"]["id"] != old


def test_a_finished_interview_cannot_be_restarted(app, interview):
    sid = interview()
    app.call("POST", f"/api/sessions/{sid}/end", {})
    with pytest.raises(CaseRoomError, match="400"):
        app.call("POST", f"/api/sessions/{sid}/restart")


# ------------------------------------------------------------------ hints


def test_practice_mode_gives_hints(app, claude, interview):
    sid = interview(mode="practice")
    claude.queue("先確認客戶的目標。")
    r = app.call("POST", f"/api/sessions/{sid}/hint")
    assert r["hint"] == "先確認客戶的目標。" and r["session"]["hintsUsed"] == 1


def test_real_mode_gives_no_hints(app, interview):
    with pytest.raises(CaseRoomError, match="實戰模式"):
        app.call("POST", f"/api/sessions/{interview()}/hint")


# ------------------------------------------------------------------ written, group, fit and video formats


def test_written_case(app, claude):
    sid = app.create(firmId="bain", format="written", caseId="convenience-store-new-services")["id"]
    claude.queue("[[STAGE:opening]]\n你好。\n[[STAGE:prompt]]\n[[TIMER:1800]]")
    phase = next(e for e in app.turn(sid, "start") if e["type"] == "phase")
    assert phase["phase"] == "prep" and phase["pack"]["background"] and phase["pack"]["exhibits"] and phase["pack"]["prepMinutes"]
    claude.queue("[[STAGE:synthesis]]\n請說明。")
    app.turn(sid, "slides", text="我的簡報", slides=[{"title": "建議進入市場", "bullets": "理由"}])
    assert "建議進入市場" in json.dumps(claude.last["messages"][-1], ensure_ascii=False)
    s = app.session(sid)
    assert s["phase"] == "present" and s["pad"]["slides"][0]["title"] == "建議進入市場"


def test_group_case_has_teammates_who_speak(app, claude):
    sid = app.create(firmId="deloitte", format="group", caseId="beverage-sustainable-packaging")["id"]
    claude.queue("[[STAGE:opening]]\n歡迎。\n[[STAGE:prompt]]\n[[TIMER:600]]")
    phase = next(e for e in app.turn(sid, "start") if e["type"] == "phase")
    names = phase["pack"]["teammates"]
    assert phase["phase"] == "reading" and len(names) >= 2
    s = app.session(sid)
    people = {s["persona"]["name"], *names}

    def room(body):
        # One model for the whole room (the Node server) answers with speaker markers. Separate
        # agents (the Python backend) are asked one at a time, after a director picks who speaks.
        system = body["system"][0]["text"]
        if "voice EVERY other person" in system:
            return f"[[STAGE:analysis]]\n[[AS:{names[0]}]]\n我先說。\n[[AS:{names[1]}]]\n我不同意。"
        if body.get("output_config", {}).get("format"):
            return json.dumps({"speakers": names[:2]})
        return "我說一句。"

    claude.responder = room
    events = app.turn(sid, "reading_done")
    assert app.session(sid)["phase"] == "discussion"
    assert {e["name"] for e in events if e["type"] == "speaker"} & set(names)
    events = app.turn(sid, text="我建議先訂評估標準，Amy 妳怎麼看？")
    spoke = [e["name"] for e in events if e["type"] == "speaker"]
    assert [n for n in spoke if n in names][:2] == names[:2] and set(spoke) <= people
    assert [x["speaker"] for x in app.session(sid)["transcript"][-1]["segments"] if x["speaker"] in names][:2] == names[:2]
    app.turn(sid, "silence")


def test_teammates_secrets_stay_secret(app, claude):
    sid = app.create(firmId="deloitte", format="group", caseId="beverage-sustainable-packaging")["id"]
    claude.queue("[[STAGE:prompt]]\n請閱讀。")
    app.turn(sid, "start")
    assert "privateInfo" not in json.dumps(app.session(sid))


def test_fit_interview(app, claude):
    sid = app.create(firmId="mckinsey", format="fit")["id"]
    claude.queue("[[STAGE:fit]]\n說一個你的故事。")
    app.turn(sid, "start")
    assert app.session(sid)["stage"] == "fit"


def test_recorded_video_interview(app):
    s = app.create(firmId="bcg", format="async_video")
    assert len(s["asyncQuestions"]) == 5 and all(q["prepSec"] and q["answerSec"] for q in s["asyncQuestions"])
    answers = [{"id": q["id"], "text": f"回答 {q['id']}", "durationSec": 60} for q in s["asyncQuestions"][:-1]]
    done = app.call("POST", f"/api/sessions/{s['id']}/async", {"answers": answers})
    assert done["status"] == "completed"
    said = [t["text"] for t in done["transcript"] if t["role"] == "candidate"]
    assert said[0] == "回答 v1" and said[-1] == "（未作答）"


def test_estimation_interview(app, claude):
    s = app.create(firmId="mastercard", format="market_sizing", caseId="ms-taiwan-umbrellas")
    assert s["caseInfo"]["id"] == "ms-taiwan-umbrellas" and s["config"]["durationMin"] == 15
    assert not any(k in json.dumps(s) for k in ("referenceEstimate", "keyAssumptions", "sanityCheck"))
    claude.queue("[[STAGE:opening]]\n你好。\n[[STAGE:prompt]]\n台灣一年賣出多少把雨傘？")
    app.turn(s["id"], "start")
    system = claude.last["system"][0]["text"]
    assert "MARKET-SIZING" in system and "referenceEstimate" in system
    app.call("POST", f"/api/sessions/{s['id']}/end", {})
    done = app.evaluate(s["id"])
    # the evaluator's request (a backend may follow it with a request to correct the report)
    asked = next(r["body"]["messages"][0]["content"] for r in claude.requests if "Write the evaluation now." in str(r["body"]["messages"][0]["content"]))
    assert all(f'key "{k}"' in asked for k in ("scoping", "structure", "assumptions", "quantitative", "sanity_check", "communication"))
    assert done["review"]["referenceEstimate"]  # the reference answer opens up once the interview is over


def test_estimation_questions_come_from_the_sizing_bank(app):
    bank = {q["id"] for q in app.get("/api/drills/market_sizing")}
    drawn = app.create(firmId="mastercard", format="market_sizing")
    assert drawn["caseInfo"]["id"] in bank and drawn["caseInfo"]["title"] is None
    restarted = app.call("POST", f"/api/sessions/{drawn['id']}/restart")
    assert restarted["caseInfo"]["id"] in bank - {drawn["caseInfo"]["id"]}
    with pytest.raises(CaseRoomError, match="400"):
        app.create(firmId="mastercard", format="market_sizing", caseId="coffee-chain-profitability")


# ------------------------------------------------------------------ report and history


def test_the_report_has_every_section(app, claude, interview):
    sid = interview()
    app.turn(sid, text="我建議降低成本")
    app.call("POST", f"/api/sessions/{sid}/end", {"notes": "最後的筆記"})
    s = app.evaluate(sid)
    assert s["status"] == "evaluated"
    assert s["evaluation"].keys() >= {"overall", "dimensions", "stageReview", "keyMoments", "mathCheck", "modelAnswer", "practicePlan", "interviewerNote"}
    assert s["review"]["structureGuide"]  # the answer key opens up once the interview is over
    sent = json.dumps(claude.last["messages"], ensure_ascii=False)
    assert "我建議降低成本" in sent and "最後的筆記" in sent


def test_a_failed_report_can_be_retried(app, claude, interview):
    sid = interview()
    app.call("POST", f"/api/sessions/{sid}/end", {})
    claude.queue(ApiError(400))
    with pytest.raises(CaseRoomError):
        app.evaluate(sid)
    assert app.evaluate(sid)["status"] == "evaluated"


def test_history_lists_past_interviews_with_scores(app, interview):
    sid = interview()
    app.call("POST", f"/api/sessions/{sid}/end", {})
    app.evaluate(sid)
    row = next(s for s in app.get("/api/sessions") if s["id"] == sid)
    assert row["overall"] == 3.5 and row["verdict"] and row["dimensions"] and row["caseTitle"] and row["unfinished"] is False
    assert app.session(sid)["transcript"]


def test_an_interview_can_be_deleted(app, interview):
    sid = interview()
    app.call("DELETE", f"/api/sessions/{sid}")
    with pytest.raises(CaseRoomError, match="404"):
        app.session(sid)


# ------------------------------------------------------------------ demo mode (no API key)


@pytest.mark.parametrize("fmt", ["interviewer_led", "candidate_led", "written", "group", "fit", "market_sizing"])
def test_demo_mode_plays_a_whole_interview(demo_app, fmt):
    s = demo_app.create(firmId="bcg", format=fmt, language="en", includeFit=True)
    assert s["demo"] is True
    sid = s["id"]
    demo_app.turn(sid, "start")
    for i in range(40):
        kind = {"prep": "slides", "reading": "reading_done"}.get(demo_app.session(sid)["phase"], "message")
        if kind == "message" and i == 4:
            kind = "ready"
        demo_app.turn(sid, kind, text="I would split profit into revenue and cost, then look at each driver. " * 2)
        if demo_app.session(sid)["status"] == "completed":
            break
    assert demo_app.session(sid)["status"] == "completed"
    assert demo_app.evaluate(sid)["evaluation"]["demo"] is True


# ------------------------------------------------------------------ the clock


def system_notes(claude):
    return [m["content"] for m in claude.last["messages"] if m["role"] == "system"]


def test_the_interviewer_is_told_when_time_is_running_out(claude, tmp_path):
    from caseroom_evals.client import running_server
    from servers import server_env

    with running_server(tmp_path, server_env(claude) | {"CASEROOM_SIM_CLOCK": "1"}) as app:
        sid = app.create(firmId="bcg", format="candidate_led", durationMin=30)["id"]
        app.turn(sid, "start")
        app.turn(sid, text="早", simSeconds=10 * 60)
        assert system_notes(claude) == []
        app.turn(sid, text="快到了", simSeconds=13 * 60)
        assert len(system_notes(claude)) == 1 and "23:0" in system_notes(claude)[0]
        app.turn(sid, text="時間到", simSeconds=8 * 60)
        assert len(system_notes(claude)) == 2 and "Time is up" in system_notes(claude)[1]
        app.turn(sid, text="同一段不重複提醒")
        assert len(system_notes(claude)) == 2


def test_nobody_can_skip_time_in_a_real_interview(app, claude, interview):
    sid = interview()
    app.turn(sid, text="x", simSeconds=3000)
    assert system_notes(claude) == []
