"""A stand-in for the Claude API, so the real server code can be tested without a key or any cost.

Queue what "Claude" should answer with `queue(...)`; inspect what the app sent in `requests`.
"""

from __future__ import annotations

import json
import threading
from collections import deque
from dataclasses import dataclass
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

# Assembled at run time, so the repository's secret scan does not mistake them for real keys.
GOOD_KEY, OTHER_KEY, REVOKED_KEY = (f"sk-ant-test-{name}-" + "0" * 24 for name in ("good", "other", "revoked"))
# The same stand-in also plays the referral relay, which speaks the same API with a code as the key.
REFERRAL_CODE = "test-referral-code"
KEYS = {GOOD_KEY, OTHER_KEY, REFERRAL_CODE}


@dataclass
class ApiError:
    """The request fails before anything is streamed."""

    status: int = 400
    kind: str = "invalid_request_error"
    message: str = "something went wrong"
    retry: bool = True  # False sends x-should-retry: false, as the referral relay does


@dataclass
class Refusal:
    text: str = ""


@dataclass
class ToolCalls:
    """The answer is tool calls, in order: [(name, input), ...]. Their input streams in pieces.
    ("#text", "...") is a plain text block between them."""

    calls: list


@dataclass
class CutOff:
    """The answer streams for a while, then the connection reports an error."""

    text: str


def sample(schema: dict, defs: dict | None = None):
    """Smallest value that satisfies a JSON schema (enough for the app's own validation)."""
    defs = schema.get("$defs") or defs or {}
    if "$ref" in schema:
        return sample(defs[schema["$ref"].split("/")[-1]], defs)
    if "enum" in schema:
        return schema["enum"][0]
    if "const" in schema:
        return schema["const"]
    if "anyOf" in schema:
        return sample(schema["anyOf"][0], defs)
    kind = schema.get("type")
    if kind == "object":
        return {k: sample(v, defs) for k, v in schema.get("properties", {}).items()}
    if kind == "array":
        return [sample(schema["items"], defs)]
    return {"string": "範例", "number": 3.5, "integer": 3, "boolean": True}.get(kind)


class FakeClaude:
    def __init__(self):
        self.replies: deque = deque()
        self.requests: list[dict] = []
        self.release: dict | None = None
        self.gate: threading.Event | None = None  # when set, answers wait until it opens
        self.responder = None  # optional fn(request body) -> reply, used when nothing is queued
        fake = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, *a):
                pass

            def send_json(self, status, body, headers=()):
                raw = json.dumps(body).encode()
                self.send_response(status)
                for name, value in headers:
                    self.send_header(name, value)
                self.send_header("content-type", "application/json")
                self.send_header("content-length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

            def api_error(self, status, kind, message, retry=True):
                self.send_json(status, {"type": "error", "error": {"type": kind, "message": message}}, () if retry else [("x-should-retry", "false")])

            def authorised(self):
                # SDK versions differ in which header carries the key.
                sent = self.headers.get("x-api-key") or self.headers.get("authorization", "").removeprefix("Bearer ")
                if sent in KEYS:
                    return True
                self.api_error(401, "authentication_error", "invalid x-api-key")
                return False

            def do_GET(self):
                if self.path.startswith("/release"):
                    return self.send_json(200, fake.release) if fake.release else self.send_json(404, {})
                if self.path.startswith("/v1/models/"):
                    if self.authorised():
                        mid = self.path.split("/")[3].split("?")[0]
                        self.send_json(200, {"type": "model", "id": mid, "display_name": mid, "created_at": "2026-01-01T00:00:00Z"})
                    return
                self.send_json(404, {})

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers["content-length"])))
                if not self.authorised():
                    return
                sent = self.headers.get("x-api-key") or self.headers.get("authorization", "").removeprefix("Bearer ")
                fake.requests.append({"path": self.path, "beta": self.headers.get("anthropic-beta", ""), "key": sent, "body": body})
                if sent == REFERRAL_CODE and body.get("tools"):  # as relay/worker.js does
                    return self.api_error(400, "invalid_request_error", "使用推薦碼時不能使用工具。", False)
                if fake.gate:
                    fake.gate.wait(20)
                if fake.replies:
                    reply = fake.replies.popleft()
                elif fake.responder and (answer := fake.responder(body)) is not None:
                    reply = answer
                elif fmt := body.get("output_config", {}).get("format"):
                    reply = json.dumps(sample(fmt["schema"]), ensure_ascii=False)
                else:
                    reply = "好，請繼續。"
                if isinstance(reply, ApiError):
                    return self.api_error(reply.status, reply.kind, reply.message, reply.retry)
                self.stream(reply, body["model"])

            def event(self, type_, **data):
                raw = f"event: {type_}\ndata: {json.dumps({'type': type_, **data}, ensure_ascii=False)}\n\n".encode()
                self.wfile.write(f"{len(raw):x}\r\n".encode() + raw + b"\r\n")
                self.wfile.flush()

            def stream(self, reply, model):
                if isinstance(reply, ToolCalls):
                    return self.stream_tools(reply, model)
                text = reply if isinstance(reply, str) else reply.text
                self.send_response(200)
                self.send_header("content-type", "text/event-stream")
                self.send_header("transfer-encoding", "chunked")
                self.end_headers()
                usage = {"input_tokens": 100, "output_tokens": 1, "cache_read_input_tokens": 50, "cache_creation_input_tokens": 10}
                self.event("message_start", message={"id": "msg_test", "type": "message", "role": "assistant", "model": model, "content": [], "stop_reason": None, "stop_sequence": None, "usage": usage})
                self.event("content_block_start", index=0, content_block={"type": "text", "text": ""})
                # Uneven small pieces, so control markers arrive split across chunks as they do for real.
                for i in range(0, len(text), 7):
                    self.event("content_block_delta", index=0, delta={"type": "text_delta", "text": text[i : i + 7]})
                if isinstance(reply, CutOff):
                    self.event("error", error={"type": "overloaded_error", "message": "Overloaded"})
                else:
                    self.event("content_block_stop", index=0)
                    stop = "refusal" if isinstance(reply, Refusal) else "end_turn"
                    self.event("message_delta", delta={"stop_reason": stop, "stop_sequence": None}, usage={"output_tokens": 20})
                    self.event("message_stop")
                self.wfile.write(b"0\r\n\r\n")

            def stream_tools(self, reply, model):
                self.send_response(200)
                self.send_header("content-type", "text/event-stream")
                self.send_header("transfer-encoding", "chunked")
                self.end_headers()
                usage = {"input_tokens": 100, "output_tokens": 1, "cache_read_input_tokens": 50, "cache_creation_input_tokens": 10}
                self.event("message_start", message={"id": "msg_test", "type": "message", "role": "assistant", "model": model, "content": [], "stop_reason": None, "stop_sequence": None, "usage": usage})
                for i, (name, args) in enumerate(reply.calls):
                    if name == "#text":  # plain text between the tool calls
                        self.event("content_block_start", index=i, content_block={"type": "text", "text": ""})
                        self.event("content_block_delta", index=i, delta={"type": "text_delta", "text": args})
                        self.event("content_block_stop", index=i)
                        continue
                    self.event("content_block_start", index=i, content_block={"type": "tool_use", "id": f"toolu_{i}", "name": name, "input": {}})
                    raw = json.dumps(args, ensure_ascii=False)
                    for j in range(0, len(raw), 5):
                        self.event("content_block_delta", index=i, delta={"type": "input_json_delta", "partial_json": raw[j : j + 5]})
                    self.event("content_block_stop", index=i)
                self.event("message_delta", delta={"stop_reason": "tool_use", "stop_sequence": None}, usage={"output_tokens": 20})
                self.event("message_stop")
                self.wfile.write(b"0\r\n\r\n")

        class Server(ThreadingHTTPServer):
            daemon_threads = True

            def handle_error(self, *a):
                pass  # the app closing a connection is not an error

        self.httpd = Server(("127.0.0.1", 0), Handler)
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()
        self.url = f"http://127.0.0.1:{self.httpd.server_address[1]}"

    def queue(self, *replies):
        self.replies.extend(replies)

    def reset(self):
        self.replies.clear()
        self.requests.clear()
        self.release = None
        self.gate = None
        self.responder = None

    @property
    def last(self) -> dict:
        return self.requests[-1]["body"]

    def close(self):
        self.httpd.shutdown()
