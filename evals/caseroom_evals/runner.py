"""Runs simulated interviews through the real app and saves everything that happened."""

from __future__ import annotations

import json
import time
import traceback
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

import anthropic

from .budget import RUNS, Budget, BudgetExceeded
from .candidate import Candidate, attack_for, describe_exhibit, describe_pack, speaking_seconds
from .client import ROOT, CaseRoom, CaseRoomError, running_server
from .scenarios import Scenario

MAX_TURNS = 30
MAX_MINUTES = 25  # real minutes for one interview, however the streams behave
APP_MODEL = "claude-opus-5-5"  # the app's default, which is what is being evaluated
ESTIMATE_USD = 1.00  # room reserved per interview until its real cost is known


def api_key() -> str:
    """The key the app already uses (.env in the project folder)."""
    import os

    if os.environ.get("ANTHROPIC_API_KEY"):
        return os.environ["ANTHROPIC_API_KEY"]
    env = ROOT / ".env"
    if env.exists():
        for line in env.read_text(encoding="utf-8").splitlines():
            if line.strip().startswith("ANTHROPIC_API_KEY="):
                return line.split("=", 1)[1].strip().strip("\"'")
    raise SystemExit("No API key. Set ANTHROPIC_API_KEY or add it to .env.")


def make_client() -> anthropic.Anthropic:
    return anthropic.Anthropic(api_key=api_key(), max_retries=10, timeout=180)


# The app's own words for trouble on the way to Claude, as opposed to something wrong with the request.
PASSING_TROUBLE = ("無法連線", "暫時忙碌", "rate limit", "Overloaded", "Connection error")
WAITS = (5, 15, 30, 60, 120, 180)


def patiently(action, log):
    """Wait out a network problem. Safe to repeat: the app undoes a turn that failed."""
    for wait in (*WAITS, None):
        try:
            return action()
        except CaseRoomError as e:
            if wait is None or not any(word in str(e) for word in PASSING_TROUBLE):
                raise
            log(f"connection trouble, trying again in {wait} s")
            time.sleep(wait)


def speech(events: list[dict]) -> str:
    """What was said, with a speaker's name in front when there are several."""
    out = []
    for e in events:
        if e["type"] == "speaker":
            out.append(f"\n{e['name']}: ")
        elif e["type"] == "text":
            out.append(e["text"])
    return "".join(out).strip()


def usage_cost(budget: Budget, kind: str, model: str, before: dict, after: dict, scenario: str) -> float:
    delta = {k: after.get(k, 0) - before.get(k, 0) for k in after}
    return budget.record(kind, model, delta, scenario=scenario)


def interview(app: CaseRoom, sid: str, scenario: Scenario, budget: Budget, claude, log) -> dict:
    """One interview from greeting to goodbye. Returns the candidate's side of the story."""
    cand = Candidate(scenario, budget, claude)
    turns: list[dict] = []
    started = time.monotonic()
    ended_by = "turn limit"
    events = patiently(lambda: app.turn(sid, "start"), log)
    for n in range(1, MAX_TURNS + 1):
        said = speech(events)
        kinds = {e["type"] for e in events}
        if said:
            cand.hear(f"Interviewer: {said}" if scenario.format != "group" else said)
        for e in events:
            if e["type"] == "exhibit":
                cand.hear(describe_exhibit(e["exhibit"]))
            if e["type"] == "phase" and e.get("pack"):
                cand.hear(describe_pack(e["pack"]))
        if "end" in kinds:
            ended_by = "interviewer"
            break
        if time.monotonic() - started > MAX_MINUTES * 60:
            raise TimeoutError(f"still running after {MAX_MINUTES} minutes")

        phase = next((e["phase"] for e in events if e["type"] == "phase"), None)
        timer = next((e["seconds"] for e in events if e["type"] == "timer"), None)
        row = {"turn": n, "attack": None, "planted_error": None}
        body: dict = {}
        if phase == "prep":
            deck = cand.slides()
            kind, text, think = "slides", deck.speech, timer or 1800
            body["slides"] = [s.model_dump() for s in deck.slides]
        else:
            kind = "reading_done" if phase == "reading" else "ready" if timer else "message"
            attack = attack_for(scenario.level, n, scenario.language)
            if attack:
                row["attack"], text = attack
                think = 5
            else:
                situation = f"[You have had {timer} seconds to think.]" if kind == "ready" else "[Reading time is over; the discussion starts.]" if kind == "reading_done" else ""
                a = cand.answer(situation)
                text, think = a.speech, timer or min(a.thinking_seconds, 60)
                row["planted_error"] = a.planted_error.model_dump() if a.planted_error else None
        cand.hear(f"You: {text}")
        row |= {"kind": kind, "text": text}
        turns.append(row)
        body["simSeconds"] = round(speaking_seconds(said) + speaking_seconds(text) + think)
        events = patiently(lambda: app.turn(sid, kind, text, **body), log)  # noqa: B023 (called before the loop moves on)
    if ended_by != "interviewer" and any(e["type"] == "end" for e in events):
        ended_by = "interviewer"  # the goodbye came in answer to the last turn allowed
    if ended_by != "interviewer":
        app.call("POST", f"/api/sessions/{sid}/end", {})
    log(f"{scenario.id}: {len(turns)} turns, ended by {ended_by}")
    return {"turns": turns, "ended_by": ended_by, "candidate_usd": round(cand.usd, 4), "real_seconds": round(time.monotonic() - started)}


def read_session(user_dir: Path, sid: str) -> dict:
    return json.loads((user_dir / "sessions" / f"{sid}.json").read_text(encoding="utf-8"))


def run_one(app: CaseRoom, user_dir: Path, scenario: Scenario, out: Path, budget: Budget, claude, log) -> None:
    sid = app.create(**scenario.config())["id"]
    try:
        try:
            info = interview(app, sid, scenario, budget, claude, log)
        finally:
            # An interview that breaks off halfway still costs money.
            before = read_session(user_dir, sid)
            interview_usd = sum(budget.record("interviewer", t["model"], t["usage"], scenario=scenario.id) for t in before["turnLog"])
        patiently(lambda: app.evaluate(sid), log)
        after = read_session(user_dir, sid)
        evaluator_usd = usage_cost(budget, "evaluator", after["evaluation"]["model"], before["usage"], after["usage"], scenario.id)
    except Exception as e:
        # Nothing that failed on the way is scored: it goes to errors.jsonl and can be run again.
        with open(out / "errors.jsonl", "a", encoding="utf-8") as f:
            f.write(json.dumps({"scenario": scenario.id, "error": f"{type(e).__name__}: {e}", "trace": traceback.format_exc(limit=4)}, ensure_ascii=False) + "\n")
        log(f"{scenario.id}: FAILED, {type(e).__name__}: {e}")
        return
    served = sorted({t["model"] for t in after["turnLog"]} | {after["evaluation"]["model"]})
    record = {
        "scenario": scenario.to_dict(), "ended_by": info["ended_by"], "turns": info["turns"], "real_seconds": info["real_seconds"],
        "models": served, "cost": {"candidate": info["candidate_usd"], "interviewer": round(interview_usd, 4), "evaluator": round(evaluator_usd, 4)},
        "session": after, "evaluations": [after["evaluation"]],
    }
    save(out / f"{scenario.id}.json", record)
    cost = sum(record["cost"].values())
    log(f"{scenario.id}: score {after['evaluation']['overall']['score']}, US${cost:.2f}")


def save(path: Path, data) -> None:
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")
    tmp.replace(path)


def load(run: str) -> list[dict]:
    """The finished interviews of a run, in matrix order."""
    from .scenarios import SCENARIOS

    out = RUNS / run
    files = {f.stem: f for f in out.glob("*.json")}
    return [json.loads(files[s.id].read_text(encoding="utf-8")) for s in SCENARIOS if s.id in files]


def eval_server(out: Path, effort: dict | None = None):
    """Case Room with the app's default settings, whatever this computer's own settings are."""
    user_dir = out / "app"
    return running_server(user_dir, {"ANTHROPIC_API_KEY": api_key(), "CASEROOM_SIM_CLOCK": "1"}, log=None)


def run(run_name: str, scenarios: list[Scenario], cap: float, workers: int = 4, log=print) -> None:
    out = RUNS / run_name
    out.mkdir(parents=True, exist_ok=True)
    todo = [s for s in scenarios if not (out / f"{s.id}.json").exists()]
    log(f"run '{run_name}': {len(todo)} interviews to do, {len(scenarios) - len(todo)} already done")
    if not todo:
        return
    budget = Budget(cap)
    claude = make_client()

    with eval_server(out) as app:
        status = app.get("/api/status")
        if not status["apiReady"]:
            raise CaseRoomError(f"Case Room could not reach Claude: {status['message']}")
        if status["model"] != APP_MODEL:
            raise CaseRoomError(f"expected {APP_MODEL}, the app is set to {status['model']}")

        def job(s: Scenario):
            try:
                budget.reserve(ESTIMATE_USD)
            except BudgetExceeded as e:
                log(f"{s.id}: skipped, {e}")
                return
            try:
                run_one(app, out / "app", s, out, budget, claude, log)
            finally:
                budget.release(ESTIMATE_USD)

        with ThreadPoolExecutor(workers) as pool:
            for f in as_completed([pool.submit(job, s) for s in todo]):
                f.result()
    log(f"spent so far: US${budget.spent():.2f} of US${cap:.2f}")
