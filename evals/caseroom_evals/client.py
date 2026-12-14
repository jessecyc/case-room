"""Talks to Case Room the way the browser does: plain HTTP plus server-sent events.

Nothing here knows how the backend is built, so the same client drives the current Node server and
any future one that keeps the same API.
"""

from __future__ import annotations

import contextlib
import json
import os
import socket
import subprocess
import time
from pathlib import Path

import httpx2

ROOT = Path(__file__).resolve().parents[2]
DEFAULT_COMMAND = ["node", "server/index.js"]


class CaseRoomError(RuntimeError):
    """The app answered with an error, or reported one in the middle of a stream."""


class CaseRoom:
    def __init__(self, base_url: str, timeout: float = 600):
        self.base_url = base_url
        # A read timeout bounds the silence between two events, not the whole turn.
        self.http = httpx2.Client(base_url=base_url, timeout=httpx2.Timeout(timeout, connect=5), trust_env=False)

    # ---- plain JSON
    def request(self, method: str, path: str, body=None, **kw) -> httpx2.Response:
        if body is not None:
            kw["json"] = body
        elif method not in ("GET", "HEAD"):
            kw.setdefault("headers", {}).setdefault("content-type", "application/json")
        return self.http.request(method, path, **kw)

    def call(self, method: str, path: str, body=None):
        r = self.request(method, path, body)
        if r.status_code >= 400:
            try:
                message = r.json().get("error", r.text)
            except ValueError:
                message = r.text
            raise CaseRoomError(f"{method} {path} -> {r.status_code}: {message}")
        return r.json()

    def get(self, path: str):
        return self.call("GET", path)

    # ---- streams
    def stream(self, path: str, body: dict) -> list[dict]:
        events = []
        with self.http.stream("POST", path, json=body) as r:
            if r.status_code >= 400:
                r.read()
                raise CaseRoomError(f"POST {path} -> {r.status_code}: {r.text}")
            for line in r.iter_lines():
                if line.startswith("data: "):
                    events.append(json.loads(line[6:]))
        return events

    # ---- interview
    def create(self, **config) -> dict:
        return self.call("POST", "/api/sessions", config)

    def session(self, sid: str) -> dict:
        return self.get(f"/api/sessions/{sid}")

    def turn(self, sid: str, kind: str = "message", text: str = "", **extra) -> list[dict]:
        """One turn, as a list of events. Raises if the app reports an error."""
        events = self.stream(f"/api/sessions/{sid}/turn", {"kind": kind, "text": text, **extra})
        for e in events:
            if e["type"] == "error":
                raise CaseRoomError(e["message"])
        if not any(e["type"] == "done" for e in events):
            raise CaseRoomError("the turn ended without a 'done' event")
        return events

    def evaluate(self, sid: str) -> dict:
        events = self.stream(f"/api/sessions/{sid}/evaluate", {})
        for e in events:
            if e["type"] == "error":
                raise CaseRoomError(e["message"])
            if e["type"] == "done":
                return e["session"]
        raise CaseRoomError("the evaluation ended without a result")


def free_port() -> int:
    with contextlib.closing(socket.socket()) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


@contextlib.contextmanager
def running_server(user_dir: Path, env: dict | None = None, log: Path | None = None):
    """Start Case Room on a free port, with its personal files in `user_dir`.

    CASEROOM_USER_DIR keeps it away from the real interviews, settings and API key.
    CASEROOM_SERVER_CMD swaps in another implementation of the same API.
    """
    user_dir.mkdir(parents=True, exist_ok=True)
    port = free_port()
    full_env = {k: v for k, v in os.environ.items() if not k.startswith(("ANTHROPIC_", "CASEROOM_", "CLAUDE_MODEL"))}
    full_env.update({"PORT": str(port), "HOST": "127.0.0.1", "CASEROOM_USER_DIR": str(user_dir)})
    full_env.update(env or {})
    command = json.loads(os.environ["CASEROOM_SERVER_CMD"]) if os.environ.get("CASEROOM_SERVER_CMD") else DEFAULT_COMMAND
    out = open(log or user_dir / "server.log", "ab")
    proc = subprocess.Popen(command, cwd=ROOT, env=full_env, stdout=out, stderr=subprocess.STDOUT)
    client = CaseRoom(f"http://127.0.0.1:{port}")
    try:
        deadline = time.monotonic() + 30
        while True:
            if proc.poll() is not None:
                raise CaseRoomError(f"the server stopped while starting; see {out.name}")
            with contextlib.suppress(httpx2.TransportError):
                client.get("/api/status")  # also waits for the credential check
                break
            if time.monotonic() > deadline:
                raise CaseRoomError("the server did not start within 30 seconds")
            time.sleep(0.1)
        yield client
    finally:
        client.http.close()
        proc.terminate()
        try:
            proc.wait(10)
        except subprocess.TimeoutExpired:
            proc.kill()
        out.close()
