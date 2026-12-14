// Tests for the referral relay. Run with: node --test relay/worker.test.mjs (npm test runs them too).
import { test } from "node:test";
import assert from "node:assert/strict";
import { handle } from "./worker.js";

const CODE = "test-code-123";
const REAL_KEY = "real-key-for-tests";

function kv() {
  const m = new Map();
  return { get: async (k) => m.get(k) ?? null, put: async (k, v) => void m.set(k, v), m };
}

function env(extra = {}) {
  return { ANTHROPIC_API_KEY: REAL_KEY, REFERRAL_CODES: ` other-code , ${CODE} `, USAGE: kv(), ...extra };
}

/** A stand-in for api.anthropic.com that records what it was sent. */
function anthropic() {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, ...init, body: init.body ? JSON.parse(init.body) : null });
    return new Response("event: message_stop\ndata: {}\n\n", { status: 200, headers: { "content-type": "text/event-stream", "request-id": "req_1", "set-cookie": "x=1" } });
  };
  fn.calls = calls;
  return fn;
}

const messages = (body = {}, headers = { "x-api-key": CODE }) =>
  new Request("https://relay.test/v1/messages?beta=true", {
    method: "POST",
    headers: { "content-type": "application/json", "anthropic-version": "2026-10-21", "anthropic-beta": "server-side-fallback-2026-07-01", ...headers },
    body: JSON.stringify({ model: "claude-opus-5-5", max_tokens: 16000, messages: [{ role: "user", content: "hi" }], ...body }),
  });

test("a right code is swapped for the real key and the request passed on", async () => {
  const up = anthropic();
  const res = await handle(messages(), env(), up);
  assert.equal(res.status, 200);
  assert.equal(await res.text(), "event: message_stop\ndata: {}\n\n");
  const [call] = up.calls;
  assert.equal(call.url, "https://api.anthropic.com/v1/messages?beta=true");
  assert.equal(call.headers.get("x-api-key"), REAL_KEY);
  assert.equal(call.headers.get("anthropic-beta"), "server-side-fallback-2026-07-01");
  assert.ok(![...call.headers.values()].includes(CODE));
  assert.equal(res.headers.get("set-cookie"), null);
});

test("the code also works as a bearer token, as newer SDKs send it", async () => {
  const res = await handle(messages({}, { authorization: `Bearer ${CODE}` }), env(), anthropic());
  assert.equal(res.status, 200);
});

test("a wrong or missing code is refused without reaching Anthropic", async () => {
  const up = anthropic();
  for (const headers of [{ "x-api-key": "nope" }, {}]) {
    const res = await handle(messages({}, headers), env(), up);
    assert.equal(res.status, 401);
    assert.equal((await res.json()).error.type, "authentication_error");
  }
  assert.equal(up.calls.length, 0);
});

test("guessing codes is stopped after 20 wrong tries an hour", async () => {
  const e = env();
  for (let i = 0; i < 20; i++) assert.equal((await handle(messages({}, { "x-api-key": `guess${i}` }), e, anthropic())).status, 401);
  const blocked = await handle(messages(), e, anthropic());
  assert.equal(blocked.status, 429);
});

test("checking a model works, but only for allowed models", async () => {
  const ok = await handle(new Request("https://relay.test/v1/models/claude-sonnet-5-5", { headers: { "x-api-key": CODE } }), env(), anthropic());
  assert.equal(ok.status, 200);
  const no = await handle(new Request("https://relay.test/v1/models/claude-fable-5-2", { headers: { "x-api-key": CODE } }), env(), anthropic());
  assert.equal(no.status, 403);
});

test("expensive models, tools and huge outputs are refused or capped", async () => {
  const up = anthropic();
  assert.equal((await handle(messages({ model: "claude-fable-5-2" }), env(), up)).status, 403);
  assert.equal((await handle(messages({ tools: [{ name: "x" }] }), env(), up)).status, 400);
  await handle(messages({ max_tokens: 500000 }), env({ MAX_TOKENS: "32000" }), up);
  assert.equal(up.calls.at(-1).body.max_tokens, 32000);
});

test("each code has a daily limit, and the SDK is told not to retry", async () => {
  const e = env({ DAILY_REQUESTS: "2" });
  assert.equal((await handle(messages(), e, anthropic())).status, 200);
  assert.equal((await handle(messages(), e, anthropic())).status, 200);
  const over = await handle(messages(), e, anthropic());
  assert.equal(over.status, 429);
  assert.equal(over.headers.get("x-should-retry"), "false");
  assert.match((await over.json()).error.message, /推薦碼/);
  assert.ok(![...e.USAGE.m.keys()].some((k) => k.includes(CODE))); // counters never store the code itself
});

test("only the two endpoints Case Room uses are open", async () => {
  for (const [method, path] of [["GET", "/v1/messages"], ["POST", "/v1/messages/batches"], ["GET", "/v1/models"], ["POST", "/v1/files"], ["GET", "/"]]) {
    const res = await handle(new Request(`https://relay.test${path}`, { method, headers: { "x-api-key": CODE } }), env(), anthropic());
    assert.equal(res.status, 404, `${method} ${path}`);
  }
});

test("works without a usage store, just without daily limits", async () => {
  assert.equal((await handle(messages(), env({ USAGE: undefined }), anthropic())).status, 200);
});
