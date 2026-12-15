// Thin wrapper around the official Anthropic SDK (@anthropic-ai/sdk).
// - Streams interviewer turns (text deltas) and returns the final message for history.
// - Structured JSON calls (evaluation, case generation, drill grading) via output_config.format.
// - Server-side refusal fallbacks (beta "server-side-fallback-2026-07-01", fallbacks: "default").
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { getSettings, hasEnvCredentials, referral } from "./config.js";

let client = null;
let clientKey = null;

export function getClient() {
  const ref = referral();
  const id = ref ? `referral:${ref.url}:${ref.code}` : `key:${process.env.ANTHROPIC_API_KEY || ""}`;
  if (!client || clientKey !== id) {
    // With a referral code, the relay stands in for the API and the code for the key.
    // Otherwise the zero-arg constructor resolves ANTHROPIC_API_KEY, ANTHROPIC_AUTH_TOKEN, or an `ant auth login` profile.
    client = ref ? new Anthropic({ apiKey: ref.code, baseURL: ref.url, maxRetries: 2 }) : new Anthropic({ maxRetries: 2 });
    clientKey = id;
  }
  return client;
}

/** The relay's own explanation of a refusal (daily limit, model not allowed), already in Chinese. */
function relayMessage(e) {
  const m = e?.error?.error?.message;
  return typeof m === "string" && /推薦碼/.test(m) ? m : null;
}

/** Check a referral code with the relay before saving it. Returns { ok: true } or { ok: false, message }. */
export async function validateReferral(code, url) {
  try {
    await new Anthropic({ apiKey: code, baseURL: url, maxRetries: 1 }).models.retrieve(getSettings().model);
    return { ok: true };
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) return { ok: false, message: "推薦碼不正確或已停用，請向給你推薦碼的人確認。" };
    if (e instanceof Anthropic.APIConnectionError) return { ok: false, message: "連不上推薦碼服務，請檢查網路後再試一次。" };
    return { ok: false, message: relayMessage(e) || friendlyError(e) };
  }
}

let credState = { status: "unknown", checkedAt: 0, message: "" };

// Verifies credentials with a free Models API call. Cached for 5 minutes.
export async function checkCredentials(force = false) {
  const fresh = Date.now() - credState.checkedAt < 5 * 60 * 1000;
  if (!force && fresh && credState.status !== "unknown") return credState;
  const model = getSettings().model;
  try {
    const c = getClient();
    await c.models.retrieve(model);
    credState = { status: "ok", checkedAt: Date.now(), message: referral() ? `已連線（使用推薦碼），模型 ${model} 可用` : `已連線，模型 ${model} 可用` };
  } catch (e) {
    credState = { status: hasEnvCredentials() ? "error" : "missing", checkedAt: Date.now(), message: friendlyError(e) };
  }
  return credState;
}

/**
 * Check a key before saving it (free Models API call), so a typo never replaces a working key.
 * Returns { ok: true } or { ok: false, message }.
 */
export async function validateKey(key) {
  try {
    const c = new Anthropic({ apiKey: key, maxRetries: 1 });
    await c.models.retrieve(getSettings().model);
    return { ok: true };
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) return { ok: false, message: "這把金鑰無法使用：可能複製不完整、已被撤銷，或是貼成別的東西了。請回 Claude Console 重新複製一次。" };
    if (e instanceof Anthropic.PermissionDeniedError) return { ok: false, message: "這把金鑰沒有使用目前模型的權限。可以到「設定」換成其他模型，或確認 Console 的帳戶狀態。" };
    if (e instanceof Anthropic.APIConnectionError) return { ok: false, message: "連不上 Claude，沒辦法驗證金鑰。請檢查網路後再試一次。" };
    return { ok: false, message: friendlyError(e) };
  }
}

export function resetCredentialCache() {
  credState = { status: "unknown", checkedAt: 0, message: "" };
  client = null;
}

export function isApiReady() {
  return credState.status === "ok";
}

export function friendlyError(e) {
  if (referral()) {
    if (e instanceof Anthropic.AuthenticationError) return "推薦碼不正確或已停用。請到「設定」確認推薦碼，或改用你自己的 API 金鑰。";
    const fromRelay = relayMessage(e);
    if (fromRelay) return fromRelay;
  }
  if (e instanceof Anthropic.AuthenticationError) return "API 金鑰無效或已失效，請到「設定」重新輸入。";
  if (e instanceof Anthropic.PermissionDeniedError) return "這把 API 金鑰沒有使用此模型的權限，請到「設定」換一個模型。";
  if (e instanceof Anthropic.NotFoundError) return "找不到指定的模型，請到「設定」重新選擇模型。";
  if (e instanceof Anthropic.RateLimitError) return "請求太頻繁或額度不足（rate limit），請稍候再試。";
  if (e instanceof Anthropic.BadRequestError && /credit balance/i.test(e.message)) return "你的 Claude API 帳戶額度不足。請到 Claude Console 的 Billing 頁面儲值後再試一次。";
  if (e instanceof Anthropic.BadRequestError) return `請求格式錯誤：${e.message}`;
  if (e instanceof Anthropic.InternalServerError) return "Claude 服務暫時忙碌，請稍後再試。";
  if (e instanceof Anthropic.APIConnectionError) return "無法連線到 Claude API，請檢查網路。";
  if (e instanceof Anthropic.APIError) return `Claude API 錯誤（${e.status ?? "?"}）：${e.message}`;
  const msg = String(e?.message || e);
  if (/api key|apiKey|auth/i.test(msg)) return "尚未設定 Claude API 金鑰。請到「設定」貼上金鑰，或執行 ant auth login。";
  return msg;
}

function baseParams({ effort, maxTokens }) {
  const s = getSettings();
  const params = {
    model: s.model,
    max_tokens: maxTokens,
    output_config: { effort },
  };
  // Thinking is adaptive by default on current models; we leave `thinking` unset.
  // Refusal fallback: server re-runs a declined request on Anthropic's recommended model.
  // Not available for Haiku.
  if (s.enableFallbacks && !s.model.startsWith("claude-haiku")) {
    params.betas = ["server-side-fallback-2026-07-01"];
    params.fallbacks = "default";
  }
  return params;
}

// The models whose thinking blocks are tied to the conversation that produced them.
const BOUND_THINKING = ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "claude-fable-5"];

// An interview can outlive the prompt it began with: Case Room gets updated, or the launcher switches
// to the other backend. The API then refuses the old thinking blocks with a 400. Ask it to leave them
// out instead; everything that was said stays.
function forLongConversation(params) {
  if (!BOUND_THINKING.some((m) => params.model.startsWith(m))) return params;
  return {
    ...params,
    thinking: { type: "adaptive", block_binding: { prefix_mismatch_behavior: "drop_block" } },
    betas: [...(params.betas || []), "thinking-binding-controls-2026-08-01"],
  };
}

// Put a cache breakpoint on the last user turn (computed per request, never stored in history),
// so each turn reads the previous turns from the prompt cache.
function withCacheBreakpoint(messages) {
  const out = messages.map((m) => ({ ...m }));
  for (let i = out.length - 1; i >= 0; i--) {
    if (out[i].role !== "user") continue;
    const content = typeof out[i].content === "string" ? [{ type: "text", text: out[i].content }] : out[i].content.map((b) => ({ ...b }));
    const last = content[content.length - 1];
    if (last && (last.type === "text" || last.type === "tool_result")) {
      content[content.length - 1] = { ...last, cache_control: { type: "ephemeral" } };
      out[i] = { ...out[i], content };
    }
    break;
  }
  return out;
}

// After a mid-output fallback, blocks before the last `fallback` block that are model-internal
// must not be echoed back. Text blocks are kept.
export function sanitizeAssistantContent(content) {
  const types = content.map((b) => b.type);
  const lastFallback = types.lastIndexOf("fallback");
  if (lastFallback < 0) return content;
  const internal = new Set(["thinking", "redacted_thinking", "tool_use", "server_tool_use"]);
  return content.filter((b, i) => i >= lastFallback || !internal.has(b.type));
}

export function textOf(message) {
  return (message.content || []).filter((b) => b.type === "text").map((b) => b.text).join("");
}

/**
 * Stream one interviewer turn.
 * @param {object} o
 * @param {string} o.system - stable system prompt (cached)
 * @param {Array} o.messages - full conversation (append-only history)
 * @param {(t:string)=>void} o.onText - text delta callback
 * @param {AbortSignal} [o.signal]
 */
export async function streamTurn({ system, messages, onText, effort, maxTokens = 16000, signal }) {
  const c = getClient();
  const params = {
    ...forLongConversation(baseParams({ effort: effort || getSettings().interviewerEffort, maxTokens })),
    system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
    messages: withCacheBreakpoint(messages),
  };
  const stream = c.beta.messages.stream(params, { signal });
  for await (const ev of stream) {
    if (ev.type === "content_block_delta" && ev.delta.type === "text_delta") onText(ev.delta.text);
  }
  const message = await stream.finalMessage();
  return message;
}

/**
 * One-shot structured JSON call validated by a Zod schema.
 * Streams under the hood (long outputs) and reports progress by output size.
 */
export async function structuredCall({ system, user, schema, effort, maxTokens = 32000, onProgress, signal }) {
  const c = getClient();
  const format = zodOutputFormat(schema);
  const base = baseParams({ effort: effort || "high", maxTokens });
  const params = {
    ...base,
    output_config: { ...base.output_config, format: { type: format.type, schema: format.schema } },
    system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
    messages: [{ role: "user", content: user }],
  };
  const stream = c.beta.messages.stream(params, { signal });
  let chars = 0;
  let lastReport = 0;
  for await (const ev of stream) {
    if (ev.type === "content_block_delta" && ev.delta.type === "text_delta") {
      chars += ev.delta.text.length;
      if (onProgress && chars - lastReport > 400) {
        lastReport = chars;
        onProgress({ chars });
      }
    }
  }
  const message = await stream.finalMessage();
  if (message.stop_reason === "refusal") {
    throw new Error("Claude 拒絕了這個請求（refusal）。請換個說法或內容再試一次。");
  }
  if (message.stop_reason === "max_tokens") {
    throw new Error("輸出超過長度上限而被截斷，請再試一次。");
  }
  const data = format.parse(textOf(message));
  return { data, usage: message.usage, model: message.model };
}

/**
 * Long JSON output without a strict schema (used where a schema would compile to a grammar
 * that is too large, e.g. full case files). The caller validates the parsed object.
 */
export async function jsonCall({ system, user, effort, maxTokens = 64000, onProgress, signal }) {
  const c = getClient();
  const params = {
    ...baseParams({ effort: effort || "high", maxTokens }),
    system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
    messages: [{ role: "user", content: user }],
  };
  const stream = c.beta.messages.stream(params, { signal });
  let chars = 0;
  let lastReport = 0;
  for await (const ev of stream) {
    if (ev.type === "content_block_delta" && ev.delta.type === "text_delta") {
      chars += ev.delta.text.length;
      if (onProgress && chars - lastReport > 400) {
        lastReport = chars;
        onProgress({ chars });
      }
    }
  }
  const message = await stream.finalMessage();
  if (message.stop_reason === "refusal") throw new Error("Claude 拒絕了這個請求（refusal）。請換個說法或內容再試一次。");
  if (message.stop_reason === "max_tokens") throw new Error("輸出超過長度上限而被截斷，請再試一次。");
  const text = textOf(message);
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("AI 沒有回傳 JSON。");
  let data;
  try {
    data = JSON.parse(text.slice(start, end + 1));
  } catch (e) {
    throw new Error(`AI 回傳的 JSON 無法解析：${e.message}`);
  }
  return { data, usage: message.usage, model: message.model, raw: text };
}

/** Plain short text call (hints). */
export async function textCall({ system, user, effort, maxTokens = 4000 }) {
  const c = getClient();
  const params = {
    ...baseParams({ effort: effort || "low", maxTokens }),
    system: [{ type: "text", text: system }],
    messages: [{ role: "user", content: user }],
  };
  const stream = c.beta.messages.stream(params);
  const message = await stream.finalMessage();
  if (message.stop_reason === "refusal") throw new Error("Claude 拒絕了這個請求（refusal）。");
  return { text: textOf(message).trim(), usage: message.usage };
}

export function addUsage(acc = {}, usage) {
  if (!usage) return acc;
  const keys = ["input_tokens", "output_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"];
  const next = { ...acc };
  for (const k of keys) next[k] = (next[k] || 0) + (usage[k] || 0);
  return next;
}
