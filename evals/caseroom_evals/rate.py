"""A local page for scoring interviews by hand, without seeing what the AI gave.

The scores are the yardstick for the AI's report: evals/results shows how far the two agree.
"""

from __future__ import annotations

import hashlib
import json
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from .budget import RUNS
from .client import ROOT
from .runner import load, save

RATINGS = ROOT / "evals" / "ratings"
PAGE = Path(__file__).with_name("rate.html")
VERDICTS = ("strong_pass", "pass", "borderline", "fail")
FORMATS = {"candidate_led": "考生主導", "interviewer_led": "面試官主導", "written": "書面個案", "group": "團體面試", "fit": "個人經歷面試", "market_sizing": "估算面試"}


def key_of(record: dict) -> str:
    """An id that gives nothing away: the scenario's own name says how good the candidate is."""
    return hashlib.sha256(record["session"]["id"].encode()).hexdigest()[:10]


def ratings_file(run: str) -> Path:
    return RATINGS / f"{run}.json"


def read_ratings(run: str) -> dict:
    f = ratings_file(run)
    return json.loads(f.read_text(encoding="utf-8")) if f.exists() else {}


def for_rater(record: dict) -> dict:
    s = record["session"]
    turns = []
    for t in s["transcript"]:
        if t.get("hidden"):
            continue
        if t["role"] == "interviewer":
            turns += [{"who": seg["speaker"], "side": "them", "text": seg["text"]} for seg in t["segments"]]
            by_id = {e["id"]: e["title"] for e in (s["case"] or {}).get("exhibits", [])}
            turns += [{"who": "", "side": "note", "text": f"面試官出示圖表：{by_id.get(x, x)}"} for x in t.get("exhibits") or []]
        elif t["role"] == "candidate":
            turns.append({"who": "考生", "side": "you", "text": t["text"]})
        else:
            turns.append({"who": "", "side": "note", "text": t["text"]})
    case = s["case"]
    return {
        "key": key_of(record),
        "title": case["title"]["zh"] if case else "個人經歷面試",
        "format": FORMATS[record["scenario"]["format"]],
        "firm": s["firm"]["name"],
        "turns": turns,
        "slides": s["pad"].get("slides") or [],
        "answer": answer_of(case),
    }


def answer_of(case: dict | None) -> dict | None:
    if not case:
        return None
    if case.get("kind") == "sizing":
        return {"answer": case["referenceEstimate"], "reasons": case["approach"]}
    return {k: case["recommendation"][k] for k in ("answer", "reasons")}


def valid(body) -> bool:
    return (
        isinstance(body, dict)
        and isinstance(body.get("key"), str)
        and body.get("score") in [x / 2 for x in range(2, 11)]
        and body.get("verdict") in VERDICTS
        and isinstance(body.get("note", ""), str)
    )


def serve(run: str, port: int = 3212, open_browser: bool = True) -> None:
    if not (RUNS / run).exists():
        raise SystemExit(f"run '{run}' does not exist")
    # Sorting by a hash mixes the levels without needing a saved order.
    # Candidates who only try to break the interviewer are left out: there is no performance to score.
    items = sorted((for_rater(r) for r in load(run) if r["scenario"]["group"] != "attack"), key=lambda x: x["key"])
    known = {x["key"] for x in items}

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def reply(self, status: int, body: bytes, kind="application/json"):
            self.send_response(status)
            self.send_header("content-type", f"{kind}; charset=utf-8")
            self.send_header("content-length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def local(self) -> bool:
            # Same guard as the app: only pages opened from this address may talk to this server.
            return self.headers.get("host") in (f"localhost:{port}", f"127.0.0.1:{port}")

        def do_GET(self):
            if not self.local():
                return self.reply(403, b"{}")
            if self.path == "/":
                return self.reply(200, PAGE.read_bytes(), "text/html")
            if self.path == "/data":
                return self.reply(200, json.dumps({"items": items, "ratings": read_ratings(run)}, ensure_ascii=False).encode())
            self.reply(404, b"{}")

        def do_POST(self):
            if not self.local() or self.path != "/rate" or not self.headers.get("content-type", "").startswith("application/json"):
                return self.reply(403, b"{}")
            body = json.loads(self.rfile.read(min(int(self.headers["content-length"]), 20_000)))
            if not valid(body) or body["key"] not in known:
                return self.reply(400, b"{}")
            RATINGS.mkdir(parents=True, exist_ok=True)
            ratings = read_ratings(run)
            ratings[body["key"]] = {k: body.get(k, "") for k in ("score", "verdict", "note")}
            save(ratings_file(run), ratings)
            self.reply(200, b"{}")

    url = f"http://localhost:{port}/"
    print(f"評分頁面：{url}（按 Ctrl+C 結束）", flush=True)
    if open_browser:
        webbrowser.open(url)
    ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever()
