// Case Room referral relay: a Cloudflare Worker that lets people with a referral code use the
// owner's Claude API key without ever seeing it.
//
// Case Room sends its requests here instead of to api.anthropic.com, with the referral code where
// an API key would go. The relay checks the code, swaps in the real key and passes the request on.
// It only forwards what Case Room needs (checking a model, and messages), refuses tools, caps
// max_tokens, limits the models, and counts requests per code per day.
//
// Settings (see relay/README.md):
//   secrets  ANTHROPIC_API_KEY   the key that pays
//            REFERRAL_CODES      valid codes, separated by commas
//   vars     DAILY_REQUESTS      per code per day (default 200; one interview is about 20-30)
//            ALLOWED_MODELS      comma-separated model ids
//            MAX_TOKENS          upper limit for max_tokens (default 64000)
//   KV       USAGE               counters; without it there is no daily limit

const UPSTREAM = "https://api.anthropic.com";
const DEFAULT_MODELS = "claude-opus-5-5,claude-sonnet-5-5,claude-haiku-5-5";
const WRONG_CODES_PER_HOUR = 20; // per IP address, so codes cannot be guessed by trying many
const PASS_HEADERS = ["content-type", "request-id", "retry-after", "anthropic-organization-id"];

export default {
  fetch: (request, env) => handle(request, env),
};

export async function handle(request, env, upstream = fetch) {
  const url = new URL(request.url);
  const route = request.method === "POST" && url.pathname === "/v1/messages"
    ? "messages"
    : request.method === "GET" && /^\/v1\/models\/[\w.-]+$/.test(url.pathname)
      ? "model"
      : null;
  if (!route) return apiError(404, "not_found_error", "Not found.");

  const store = env.USAGE || null;
  const now = new Date().toISOString();
  const wrongKey = `wrong:${request.headers.get("cf-connecting-ip") || "unknown"}:${now.slice(0, 13)}`;
  if (store && Number(await store.get(wrongKey)) >= WRONG_CODES_PER_HOUR) {
    return apiError(429, "rate_limit_error", "推薦碼輸入錯誤太多次，請一小時後再試。");
  }

  const code = await matchCode(credential(request), env.REFERRAL_CODES);
  if (!code) {
    if (store) await store.put(wrongKey, String(Number(await store.get(wrongKey)) + 1), { expirationTtl: 3600 });
    return apiError(401, "authentication_error", "推薦碼不正確或已停用。");
  }

  const models = list(env.ALLOWED_MODELS || DEFAULT_MODELS);
  let body = null;
  if (route === "model") {
    if (!models.includes(url.pathname.split("/").pop())) return modelRefused(models);
  } else {
    body = await request.json().catch(() => null);
    if (!body || typeof body !== "object" || !Array.isArray(body.messages)) return apiError(400, "invalid_request_error", "Invalid request.");
    if (!models.includes(body.model)) return modelRefused(models);
    if (body.tools || body.mcp_servers || body.container) return apiError(400, "invalid_request_error", "使用推薦碼時不能使用工具。");
    body.max_tokens = Math.min(Number(body.max_tokens) || 1024, Number(env.MAX_TOKENS) || 64000);

    if (store) {
      const usedKey = `used:${code}:${now.slice(0, 10)}`;
      const used = Number(await store.get(usedKey)) || 0;
      if (used >= (Number(env.DAILY_REQUESTS) || 200)) return apiError(429, "rate_limit_error", "這個推薦碼今天的額度用完了，明天再試，或改用你自己的 API 金鑰。");
      await store.put(usedKey, String(used + 1), { expirationTtl: 2 * 86400 });
    }
  }

  const headers = new Headers({ "x-api-key": env.ANTHROPIC_API_KEY, accept: request.headers.get("accept") || "application/json" });
  for (const name of ["anthropic-version", "anthropic-beta"]) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  if (body) headers.set("content-type", "application/json");
  const reply = await upstream(`${UPSTREAM}${url.pathname}${url.search}`, {
    method: request.method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  // Streamed straight through, so Case Room sees the interviewer's words as they are written.
  const out = new Headers();
  for (const name of PASS_HEADERS) {
    const value = reply.headers.get(name);
    if (value) out.set(name, value);
  }
  return new Response(reply.body, { status: reply.status, headers: out });
}

function credential(request) {
  // Anthropic SDKs send the key in one of these two headers, depending on the version.
  return request.headers.get("x-api-key") || (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
}

/** The configured code that matches, compared by hash so the time taken gives nothing away. Returns an id for counting, never the code. */
async function matchCode(given, configured) {
  if (!given) return null;
  const mine = await digest(given);
  let found = null;
  for (const code of list(configured || "")) {
    const theirs = await digest(code);
    let diff = 0;
    for (let i = 0; i < mine.length; i++) diff |= mine[i] ^ theirs[i];
    if (diff === 0) found = [...theirs.slice(0, 8)].map((b) => b.toString(16).padStart(2, "0")).join("");
  }
  return found;
}

async function digest(text) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
}

function list(text) {
  return String(text).split(",").map((s) => s.trim()).filter(Boolean);
}

function modelRefused(models) {
  return apiError(403, "permission_error", `使用推薦碼時只能用這些模型：${models.join("、")}。請到「設定」換一個模型。`);
}

function apiError(status, type, message) {
  // Shaped like Anthropic's own errors, so Case Room's SDK reports them the usual way.
  // x-should-retry stops the SDK from retrying a refusal that will not change.
  return new Response(JSON.stringify({ type: "error", error: { type, message } }), {
    status,
    headers: { "content-type": "application/json", "x-should-retry": "false" },
  });
}
