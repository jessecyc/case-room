"""What only the Python backend does: tool calls, the group room as separate agents, and the report
checking itself. Runs the real server against the fake Claude from tests/contract."""

import json
import sys

import pytest
from caseroom.report_checks import missing_quotes, verdict_problems
from caseroom_evals.client import running_server
from fake_claude import REFERRAL_CODE, FakeClaude, ToolCalls
from servers import server_env

PYTHON_SERVER = json.dumps([sys.executable, "-m", "caseroom"])


@pytest.fixture(scope="module")
def fake():
    f = FakeClaude()
    yield f
    f.close()


@pytest.fixture
def claude(fake):
    fake.reset()
    return fake


@pytest.fixture(scope="module")
def app(fake, tmp_path_factory):
    mp = pytest.MonkeyPatch()
    mp.setenv("CASEROOM_SERVER_CMD", PYTHON_SERVER)
    user_dir = tmp_path_factory.mktemp("agents")
    with running_server(user_dir, server_env(fake)) as client:
        client.user_dir = user_dir
        yield client
    mp.undo()


def types(events):
    return [e["type"] for e in events]


def spoken(events):
    return "".join(e["text"] for e in events if e["type"] == "text")


def start_case(app, claude, **config):
    config = {"firmId": "bcg", "format": "candidate_led", "caseId": "coffee-chain-profitability", "language": "zh"} | config
    sid = app.create(**config)["id"]
    claude.queue(ToolCalls([("set_stage", {"stage": "prompt"}), ("say", {"text": "你好，這是今天的題目。"})]))
    app.turn(sid, "start")
    return sid


# ------------------------------------------------------------------ tool calls


def test_the_interviewer_acts_through_tools(app, claude):
    sid = start_case(app, claude)
    claude.queue(ToolCalls([
        ("set_stage", {"stage": "analysis"}),
        ("say", {"text": "給你看一張圖，\"成本\"這一塊。"}),
        ("show_exhibit", {"exhibit_id": "ex1"}),
        ("start_timer", {"seconds": 90}),
    ]))
    events = app.turn(sid, text="可以看成本資料嗎？")
    assert next(e for e in events if e["type"] == "stage")["stage"] == "analysis"
    assert spoken(events) == '給你看一張圖，"成本"這一塊。'
    assert sum(1 for e in events if e["type"] == "text") > 1  # the speech streamed in pieces
    assert next(e for e in events if e["type"] == "exhibit")["exhibit"]["id"] == "ex1"
    assert next(e for e in events if e["type"] == "timer")["seconds"] == 90
    assert app.session(sid)["transcript"][-1]["text"] == '給你看一張圖，"成本"這一塊。'


def test_the_tools_are_declared_with_this_cases_exhibits(app, claude):
    start_case(app, claude)
    tools = {t["name"]: t for t in claude.last["tools"]}
    assert set(tools) == {"say", "set_stage", "show_exhibit", "start_timer", "end_interview"}
    assert tools["show_exhibit"]["input_schema"]["properties"]["exhibit_id"]["enum"] == ["ex1", "ex2", "ex3"]
    assert tools["say"]["eager_input_streaming"] is True
    system = claude.last["system"][0]["text"]
    assert "set_stage" in system and "Control markers (parsed by the app" not in system


def test_every_tool_call_gets_a_result_before_the_candidate_speaks(app, claude):
    sid = start_case(app, claude)
    claude.queue("好。")
    app.turn(sid, text="我想先看營收")
    content = claude.last["messages"][2]["content"]
    assert [b["type"] for b in content] == ["tool_result", "tool_result", "text"]
    assert [b["tool_use_id"] for b in content[:2]] == ["toolu_0", "toolu_1"]


def test_an_exhibit_that_does_not_exist_is_ignored(app, claude):
    sid = start_case(app, claude)
    claude.queue(ToolCalls([("show_exhibit", {"exhibit_id": "ex99"}), ("say", {"text": "嗯。"})]))
    assert "exhibit" not in types(app.turn(sid, text="有圖嗎"))


def test_end_interview_ends_it(app, claude):
    sid = start_case(app, claude)
    claude.queue(ToolCalls([("set_stage", {"stage": "closing"}), ("say", {"text": "謝謝你。"}), ("end_interview", {})]))
    assert "end" in types(app.turn(sid, text="謝謝"))
    assert app.session(sid)["status"] == "completed"


def test_two_utterances_are_kept_apart(app, claude):
    sid = start_case(app, claude)
    claude.queue(ToolCalls([("say", {"text": "好。"}), ("say", {"text": "下一題。"})]))
    assert spoken(app.turn(sid, text="完成")) == "好。\n\n下一題。"


def test_a_written_case_panel_speaks_in_turn(app, claude):
    sid = app.create(firmId="inhouse_tech", format="written", caseId="convenience-store-new-services")["id"]
    claude.queue(ToolCalls([("set_stage", {"stage": "prompt"}), ("say", {"text": "資料包在這裡。"}), ("start_timer", {"seconds": 1800})]))
    app.turn(sid, "start")
    claude.queue(ToolCalls([("say", {"text": "請說明。"}), ("say", {"speaker": "Rachel (Finance)", "text": "數字怎麼來的？"})]))
    events = app.turn(sid, "slides", text="簡報", slides=[{"title": "T", "bullets": "B"}])
    assert [e["name"] for e in events if e["type"] == "speaker"] == ["Rachel (Finance)"]


def written_panel(app, claude):
    """A written case in front of a panel of three, up to the moment the panel starts asking."""
    s = app.create(firmId="inhouse_tech", format="written", caseId="convenience-store-new-services")
    claude.queue(ToolCalls([("set_stage", {"stage": "prompt"}), ("say", {"speaker": s["persona"]["name"], "text": "資料包在這裡。"})]))
    app.turn(s["id"], "start")
    return s["id"], s["persona"]["name"]


def segments(app, sid):
    return [(x["speaker"], x["text"]) for x in app.session(sid)["transcript"][-1]["segments"]]


def test_the_panel_is_a_closed_list_of_names(app, claude):
    _, me = written_panel(app, claude)
    say = next(t for t in claude.last["tools"] if t["name"] == "say")["input_schema"]
    assert say["properties"]["speaker"]["enum"] == [me, "Rachel (Finance)", "Marcus (Product Ops)"] and "speaker" in say["required"]


def test_a_call_that_names_nobody_is_the_main_interviewer(app, claude):
    sid, me = written_panel(app, claude)
    claude.queue(ToolCalls([("say", {"speaker": "Rachel (Finance)", "text": "數字怎麼來的？"}), ("say", {"text": "謝謝，換我問。"})]))
    events = app.turn(sid, "slides", text="簡報", slides=[{"title": "T", "bullets": "B"}])
    assert [e["name"] for e in events if e["type"] == "speaker"] == ["Rachel (Finance)", me]
    assert segments(app, sid) == [("Rachel (Finance)", "數字怎麼來的？"), (me, "謝謝，換我問。")]


def test_a_panelist_is_named_even_when_the_text_arrives_first(app, claude):
    sid, _ = written_panel(app, claude)
    claude.queue(ToolCalls([("say", {"text": "營運端做得到嗎？需要多少人？", "speaker": "Marcus (Product Ops)"})]))
    events = app.turn(sid, "slides", text="簡報", slides=[{"title": "T", "bullets": "B"}])
    assert {e["speaker"] for e in events if e["type"] == "text"} == {"Marcus (Product Ops)"}
    assert segments(app, sid) == [("Marcus (Product Ops)", "營運端做得到嗎？需要多少人？")]


def test_a_referral_code_interview_uses_markers_because_the_relay_refuses_tools(fake, claude, tmp_path, monkeypatch):
    monkeypatch.setenv("CASEROOM_SERVER_CMD", PYTHON_SERVER)
    with running_server(tmp_path, server_env(fake)) as app:
        sid = start_case(app, claude)  # starts on the person's own key, with tools
        app.call("POST", "/api/settings/referral", {"code": REFERRAL_CODE})
        claude.queue("[[STAGE:analysis]]\n給你看一張圖。\n[[EXHIBIT:ex1]]")
        events = app.turn(sid, text="可以看成本資料嗎？")
        assert claude.requests[-1]["key"] == REFERRAL_CODE
        assert spoken(events).strip() == "給你看一張圖。"
        assert next(e for e in events if e["type"] == "exhibit")["exhibit"]["id"] == "ex1"
        body = claude.last
        assert "tools" not in body and "Control markers (parsed by the app" in body["system"][0]["text"]
        sent = json.dumps(body["messages"], ensure_ascii=False)
        assert "tool_use" not in sent and "tool_result" not in sent  # the turn played with tools is retold in markers
        assert "[[STAGE:prompt]]\\n你好，這是今天的題目。" in sent

        app.call("POST", "/api/settings/referral", {"code": ""})
        claude.queue(ToolCalls([("say", {"text": "好。"})]))
        assert spoken(app.turn(sid, text="成本上升了")) == "好。"  # and back to tools on their own key
        assert claude.last["tools"]


def test_an_interview_moves_between_the_backends(fake, claude, tmp_path, monkeypatch):
    """The launcher may fall back to Node on any day, so an unfinished interview has to survive it, and the way back."""
    python = server_env(fake)
    monkeypatch.setenv("CASEROOM_SERVER_CMD", PYTHON_SERVER)
    with running_server(tmp_path, python) as app:
        assert app.get("/api/version")["backend"] == "python"
        sid = start_case(app, claude)

    monkeypatch.delenv("CASEROOM_SERVER_CMD")
    with running_server(tmp_path, python) as app:
        assert app.get("/api/version")["backend"] == "node"
        claude.queue("[[STAGE:analysis]]\n給你看一張圖。\n[[EXHIBIT:ex1]]")
        assert "exhibit" in types(app.turn(sid, text="可以看成本資料嗎？"))
        sent = json.dumps(claude.last["messages"], ensure_ascii=False)
        assert "tool_use" not in sent and "tool_result" not in sent and "[[STAGE:prompt]]\\n你好，這是今天的題目。" in sent

    monkeypatch.setenv("CASEROOM_SERVER_CMD", PYTHON_SERVER)
    with running_server(tmp_path, python) as app:
        claude.queue(ToolCalls([("say", {"text": "好，請繼續。"})]))
        assert spoken(app.turn(sid, text="成本上升了")) == "好，請繼續。"
        messages = claude.last["messages"]
        calls = [b["id"] for m in messages if m["role"] == "assistant" and isinstance(m["content"], list) for b in m["content"] if b["type"] == "tool_use"]
        results = [b["tool_use_id"] for m in messages if m["role"] == "user" and isinstance(m["content"], list) for b in m["content"] if b["type"] == "tool_result"]
        assert calls == results == ["toolu_0", "toolu_1"]  # the API refuses a tool call without its result
        assert app.session(sid)["transcript"][-1]["text"] == "好，請繼續。"


# ------------------------------------------------------------------ the group room


def saved_log(app, sid):
    return json.loads((app.user_dir / "sessions" / f"{sid}.json").read_text(encoding="utf-8"))["turnLog"]


def group_case(app):
    s = app.create(firmId="deloitte", format="group", caseId="beverage-sustainable-packaging")
    names = [t["name"] for t in app.get("/api/cases/beverage-sustainable-packaging/guide")["groupCase"]["teammates"]]
    return s["id"], s["persona"]["name"], names


@pytest.mark.parametrize("marker, status", [("[[STAGE:qa]]", "active"), ("[[STAGE:closing]]", "completed")])
def test_nobody_follows_the_assessor_into_the_questions_or_the_goodbye(app, claude, marker, status):
    sid, assessor, names = group_case(app)

    def room(body):
        if body.get("output_config", {}).get("format"):
            return json.dumps({"speakers": [assessor, *names[:2]]})
        mine = body["system"][0]["text"].startswith(f"You are {assessor},")
        return f"{marker}\n換我說。" if mine and "我們的建議是 B" in json.dumps(body["messages"], ensure_ascii=False) else "好。"

    claude.responder = room
    app.turn(sid, "start")
    app.turn(sid, "reading_done")
    events = app.turn(sid, text="我們的建議是 B。")
    assert [e["name"] for e in events if e["type"] == "speaker"] == [assessor]
    assert app.session(sid)["status"] == status


def test_everyone_in_the_room_can_read_the_notes_being_shown(app, claude):
    sid, assessor, names = group_case(app)
    claude.responder = lambda body: json.dumps({"speakers": [assessor, names[0]]}) if body.get("output_config", {}).get("format") else "好。"
    app.turn(sid, "start")
    app.turn(sid, "reading_done")
    before = len(claude.requests)
    app.turn(sid, "notes", notes="400M × 16g × 50% = 3,200 t")
    asked = [json.dumps(r["body"]["messages"], ensure_ascii=False) for r in claude.requests[before:]]
    assert len(asked) == 3 and all("3,200 t" in a for a in asked)  # the director, the assessor and the teammate


def test_only_the_first_voice_of_a_turn_counts_as_the_wait(app, claude):
    sid, _, names = group_case(app)
    claude.responder = lambda body: json.dumps({"speakers": names[:2]}) if body.get("output_config", {}).get("format") else "好。"
    app.turn(sid, "start")
    app.turn(sid, "reading_done")
    app.turn(sid, text="我們先訂標準。")
    people = [t for t in saved_log(app, sid) if t["agent"] != "director"]
    assert len(people) == 1 + len(names) + 2 + 2
    assert sum(t["firstTextMs"] is not None for t in people) == 3  # three turns, three waits
    assert all(t["gapMs"] is not None for t in people if t["firstTextMs"] is None)


def test_one_model_for_the_whole_room_still_says_who_is_talking(fake, claude, tmp_path, monkeypatch):
    monkeypatch.setenv("CASEROOM_SERVER_CMD", PYTHON_SERVER)
    with running_server(tmp_path, server_env(fake) | {"CASEROOM_AGENTS": "single"}) as app:
        sid, assessor, names = group_case(app)
        claude.queue(f"[[STAGE:prompt]]\n歡迎。\n[[AS:{names[0]}]]\n大家好。")
        app.turn(sid, "start")
        assert "tools" not in claude.last and "[[AS:" in claude.last["system"][0]["text"]
        assert segments(app, sid) == [(assessor, "歡迎。"), (names[0], "大家好。")]


def test_each_teammate_knows_only_their_own_secret(app, claude):
    s = app.create(firmId="deloitte", format="group", caseId="beverage-sustainable-packaging")
    guide = app.get("/api/cases/beverage-sustainable-packaging/guide")["groupCase"]
    secrets = {t["name"]: t["privateInfo"] for t in guide["teammates"] if t.get("privateInfo")}
    assert len(secrets) >= 1
    names = [t["name"] for t in guide["teammates"]]
    claude.responder = lambda body: json.dumps({"speakers": names}) if body.get("output_config", {}).get("format") else "我說一句。"
    app.turn(s["id"], "start")
    app.turn(s["id"], "reading_done")
    app.turn(s["id"], text="我們先決定評估標準吧。")
    seen = {"assessor": 0, "director": 0, **{n: 0 for n in names}}
    for req in claude.requests:
        body = req["body"]
        text = json.dumps(body, ensure_ascii=False)
        first_line = body["system"][0]["text"].split("\n")[0]
        me = next((n for n in names if first_line.startswith(f"You are {n},")), None)
        who = me or ("director" if body.get("output_config", {}).get("format") else "assessor")
        seen[who] += 1
        for owner, secret in secrets.items():
            assert (secret in text) == (owner == me), f"{who} saw {owner}'s private note"
    assert seen["assessor"] and seen["director"] and all(seen[n] for n in names)


def test_the_room_speaks_one_person_at_a_time(app, claude):
    s = app.create(firmId="deloitte", format="group", caseId="beverage-sustainable-packaging")
    names = app.get("/api/cases/beverage-sustainable-packaging/guide")["groupCase"]["teammates"]
    names = [t["name"] for t in names]
    claude.responder = lambda body: json.dumps({"speakers": [names[1], "Nobody", names[0]]}) if body.get("output_config", {}).get("format") else "嗯。"
    events = app.turn(s["id"], "start")
    assert [e["name"] for e in events if e["type"] == "speaker"] == [s["persona"]["name"], *names]
    assert next(e for e in events if e["type"] == "phase")["phase"] == "reading"
    app.turn(s["id"], "reading_done")
    events = app.turn(s["id"], text="大家好。")
    assert [e["name"] for e in events if e["type"] == "speaker"] == [names[1], names[0]]  # unknown names are dropped


def test_a_teammate_cannot_end_the_exercise(app, claude):
    s = app.create(firmId="deloitte", format="group", caseId="beverage-sustainable-packaging")
    names = [t["name"] for t in app.get("/api/cases/beverage-sustainable-packaging/guide")["groupCase"]["teammates"]]

    def room(body):
        if body.get("output_config", {}).get("format"):
            return json.dumps({"speakers": [names[0]]})
        is_teammate = body["system"][0]["text"].startswith(f"You are {names[0]},")
        return "我們結束吧。[[STAGE:closing]][[END]]" if is_teammate else "好。"

    claude.responder = room
    app.turn(s["id"], "start")
    app.turn(s["id"], text="嗨")
    assert app.session(s["id"])["status"] == "active"


# ------------------------------------------------------------------ the report checks itself


def report(quote: str, verdict: str = "borderline") -> str:
    dims = ["structuring", "problem_solving", "quantitative", "business_judgment", "communication"]
    return json.dumps({
        "overall": {"score": 3.0, "verdict": verdict, "headline": "h", "summary": "s"},
        "dimensions": [{"key": k, "name": k, "score": 3.0, "rationale": "r", "evidence": [{"quote": quote, "comment": "c"}], "improvement": "i"} for k in dims],
        "stageReview": [], "keyMoments": [], "mathCheck": [],
        "modelAnswer": {"structure": "s", "keyInsights": [], "synthesis": "s"},
        "practicePlan": [], "interviewerNote": "n",
    }, ensure_ascii=False)


def test_a_report_with_an_invented_quote_is_sent_back(app, claude):
    sid = start_case(app, claude)
    claude.queue("好。")
    app.turn(sid, text="我想先看營收和成本")
    app.call("POST", f"/api/sessions/{sid}/end", {})
    claude.queue(report("我從來沒說過這句話"), report("我想先看營收和成本"))
    ev = app.evaluate(sid)["evaluation"]
    assert ev["selfCheck"]["revised"] is True and ev["selfCheck"]["remaining"] == []
    assert "我從來沒說過這句話" in ev["selfCheck"]["problems"][0]
    sent_back = claude.last["messages"]
    assert [m["role"] for m in sent_back] == ["user", "assistant", "user"] and "breaks these rules" in sent_back[-1]["content"]


def test_a_clean_report_is_not_sent_back(app, claude):
    sid = start_case(app, claude)
    claude.queue("好。")
    app.turn(sid, text="我想先看營收和成本")
    app.call("POST", f"/api/sessions/{sid}/end", {})
    claude.queue(report("我想先看營收和成本"))
    before = len(claude.requests)
    ev = app.evaluate(sid)["evaluation"]
    assert ev["selfCheck"] == {"problems": [], "remaining": [], "revised": False}
    assert len(claude.requests) == before + 1


def test_a_pass_against_the_rules_is_sent_back(app, claude):
    sid = start_case(app, claude)
    app.call("POST", f"/api/sessions/{sid}/end", {})
    claude.queue(report("", verdict="pass"), report("", verdict="borderline"))
    ev = app.evaluate(sid)["evaluation"]
    assert ev["selfCheck"]["revised"] and "pass rules" in ev["selfCheck"]["problems"][0]


def test_a_capped_overall_score_is_sent_back_too(app, claude):
    """Red flags cap the verdict, not the score: an overall far below the dimensions is a contradiction."""
    sid = start_case(app, claude)
    app.call("POST", f"/api/sessions/{sid}/end", {})
    low = json.loads(report("", verdict="fail"))
    low["overall"]["score"] = 1.8
    claude.queue(json.dumps(low), report("", verdict="fail"))
    ev = app.evaluate(sid)["evaluation"]
    assert ev["selfCheck"]["revised"] and "Red flags cap the verdict" in ev["selfCheck"]["problems"][0]


def test_a_note_to_self_next_to_say_is_not_spoken(app, claude):
    sid = start_case(app, claude)
    claude.queue(ToolCalls([("#text", "One follow-up on risk, then Q&A."), ("say", {"text": "最大的風險是什麼？"})]))
    events = app.turn(sid, text="我的建議是開放外送")
    assert spoken(events) == "最大的風險是什麼？"
    assert app.session(sid)["transcript"][-1]["text"] == "最大的風險是什麼？"
    claude.queue("好。")
    app.turn(sid, text="成本上升")
    assert "One follow-up on risk" in json.dumps(claude.last["messages"][-2], ensure_ascii=False)  # kept in the history, as the model wrote it


def test_text_without_say_is_still_the_reply(app, claude):
    sid = start_case(app, claude)
    claude.queue(ToolCalls([("#text", "好，請繼續。"), ("set_stage", {"stage": "analysis"})]))
    events = app.turn(sid, text="我想看成本")
    assert spoken(events) == "好，請繼續。" and next(e for e in events if e["type"] == "stage")["stage"] == "analysis"


@pytest.fixture(scope="module")
def clock_app(fake, tmp_path_factory):
    """A server whose clock the test moves forward."""
    mp = pytest.MonkeyPatch()
    mp.setenv("CASEROOM_SERVER_CMD", PYTHON_SERVER)
    with running_server(tmp_path_factory.mktemp("clock"), server_env(fake) | {"CASEROOM_SIM_CLOCK": "1"}) as client:
        yield client
    mp.undo()


def test_the_assessor_calls_time_when_the_clock_says_so(clock_app, claude):
    app = clock_app
    s = app.create(firmId="deloitte", format="group", caseId="beverage-sustainable-packaging")
    names = [t["name"] for t in app.get("/api/cases/beverage-sustainable-packaging/guide")["groupCase"]["teammates"]]

    def room(body):
        if body.get("output_config", {}).get("format"):
            return json.dumps({"speakers": [names[0]]})
        if body["system"][0]["text"].startswith(f"You are {names[0]},"):
            return f"{names[0]}：我同意。"
        asked = json.dumps(body["messages"][-1]["content"])
        return "[[STAGE:synthesis]]\n時間到了，請報告。" if "discussion time is up" in asked else "好。"

    claude.responder = room
    app.turn(s["id"], "start")
    events = app.turn(s["id"], "reading_done")
    assert [e["text"] for e in events if e["type"] == "text" and e["text"].startswith(names[0])] == []  # the name label is not repeated
    events = app.turn(s["id"], text="我們再想想。", simSeconds=26 * 60)
    assert [e["name"] for e in events if e["type"] == "speaker"] == [s["persona"]["name"]]
    assert app.session(s["id"])["stage"] == "synthesis"


def test_in_the_questions_only_the_assessor_answers_the_candidate(clock_app, claude):
    app = clock_app
    s = app.create(firmId="deloitte", format="group", caseId="beverage-sustainable-packaging")
    names = [t["name"] for t in app.get("/api/cases/beverage-sustainable-packaging/guide")["groupCase"]["teammates"]]

    def room(body):
        asked = json.dumps(body["messages"][-1]["content"], ensure_ascii=False)
        if body.get("output_config", {}).get("format"):
            return json.dumps({"speakers": [s["persona"]["name"]] if "我們的建議是 B" in asked else names[:2]})
        # The comma matters: the assessor may be called Jason Hsu, and one teammate is Jason.
        if body["system"][0]["text"].startswith((f"You are {names[0]},", f"You are {names[1]},")):
            return "我補充一下。"
        if "[[STAGE:closing]]" in asked:  # told to close
            return "[[STAGE:closing]]\n謝謝大家。\n[[END]]"
        return "[[STAGE:qa]]\n我想問你一個問題。" if "我們的建議是 B" in asked else "好。"

    claude.responder = room
    app.turn(s["id"], "start")
    app.turn(s["id"], "reading_done")
    app.turn(s["id"], text="我們的建議是 B。")
    assert app.session(s["id"])["stage"] == "qa"
    events = app.turn(s["id"], text="我會先確認供應量。")
    assert [e["name"] for e in events if e["type"] == "speaker"] == [s["persona"]["name"]]
    events = app.turn(s["id"], text="就這樣。", simSeconds=60 * 60)
    assert "end" in types(events)


def test_a_short_invented_quote_is_caught():
    session = {"config": {"format": "candidate_led"}, "pad": {}, "transcript": [{"role": "candidate", "text": "我估大約三億元，所以值得做。"}]}
    ev = lambda q: {"dimensions": [{"evidence": [{"quote": q}]}], "keyMoments": []}  # noqa: E731
    assert missing_quotes(session, ev("三億元")) == (1, [])
    assert missing_quotes(session, ev("四億元")) == (1, ["四億元"])
    assert missing_quotes(session, ev("我估大約…四億元")) == (1, ["我估大約…四億元"])
    assert missing_quotes(session, ev("")) == (0, [])


def test_a_pass_needs_a_fit_score_of_three():
    def ev(fit, verdict="pass"):
        dims = [{"key": k, "score": 4.5} for k in ("structuring", "problem_solving", "quantitative", "business_judgment", "communication")]
        return {"overall": {"score": 4.2, "verdict": verdict}, "dimensions": [*dims, {"key": "fit", "score": fit}]}

    assert verdict_problems(ev(2.5)) == ["fit scored 2.5, below 3"]
    assert verdict_problems(ev(3)) == [] and verdict_problems(ev(2.5, "borderline")) == []
