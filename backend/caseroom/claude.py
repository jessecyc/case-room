"""Thin wrapper around the official Anthropic Python SDK. Mirrors server/claude.js.

- Streams interviewer turns (text deltas) and returns the final message for history.
- Structured JSON calls (evaluation, drill grading) via output_config.format, validated by Pydantic.
- Server-side refusal fallbacks (beta "server-side-fallback-2026-07-01", fallbacks: "default").
- A referral code sends everything through the author's relay instead of to the API directly.
"""

from __future__ import annotations

import json
import os
import time
from collections.abc import Callable

import anthropic
from anthropic.lib._parse._transform import transform_schema
from pydantic import BaseModel

from .config import get_settings, has_env_credentials, referral

_client: anthropic.AsyncAnthropic | None = None
_client_id: str | None = None


def get_client() -> anthropic.AsyncAnthropic:
    global _client, _client_id
    ref = referral()
    ident = f"referral:{ref['url']}:{ref['code']}" if ref else f"key:{os.environ.get('ANTHROPIC_API_KEY', '')}"
    if _client is None or _client_id != ident:
        # With a referral code, the relay stands in for the API and the code for the key. Otherwise
        # the zero-argument constructor resolves ANTHROPIC_API_KEY, ANTHROPIC_AUTH_TOKEN or a profile.
        if ref:
            _client = anthropic.AsyncAnthropic(api_key=ref["code"], base_url=ref["url"], max_retries=2)
        else:
            _client = anthropic.AsyncAnthropic(max_retries=2)
        _client_id = ident
    return _client


_cred = {"status": "unknown", "checkedAt": 0.0, "message": ""}


async def check_credentials(force: bool = False) -> dict:
    """Verifies credentials with a free Models API call. Cached for 5 minutes."""
    global _cred
    fresh = time.time() - _cred["checkedAt"] < 5 * 60
    if not force and fresh and _cred["status"] != "unknown":
        return _cred
    model = get_settings()["model"]
    try:
        await get_client().models.retrieve(model)
        msg = f"已連線（使用推薦碼），模型 {model} 可用" if referral() else f"已連線，模型 {model} 可用"
        _cred = {"status": "ok", "checkedAt": time.time(), "message": msg}
    except Exception as e:  # noqa: BLE001 - every failure becomes a readable status
        _cred = {"status": "error" if has_env_credentials() else "missing", "checkedAt": time.time(), "message": friendly_error(e)}
    return _cred


def reset_credential_cache() -> None:
    global _cred, _client
    _cred = {"status": "unknown", "checkedAt": 0.0, "message": ""}
    _client = None


def is_api_ready() -> bool:
    return _cred["status"] == "ok"


async def validate_key(key: str) -> dict:
    """Check a key before saving it (free Models API call), so a typo never replaces a working key."""
    try:
        await anthropic.AsyncAnthropic(api_key=key, max_retries=1).models.retrieve(get_settings()["model"])
        return {"ok": True}
    except anthropic.AuthenticationError:
        return {"ok": False, "message": "這把金鑰無法使用：可能複製不完整、已被撤銷，或是貼成別的東西了。請回 Claude Console 重新複製一次。"}
    except anthropic.PermissionDeniedError:
        return {"ok": False, "message": "這把金鑰沒有使用目前模型的權限。可以到「設定」換成其他模型，或確認 Console 的帳戶狀態。"}
    except anthropic.APIConnectionError:
        return {"ok": False, "message": "連不上 Claude，沒辦法驗證金鑰。請檢查網路後再試一次。"}
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "message": friendly_error(e)}


def _relay_message(e: Exception) -> str | None:
    """The relay's own explanation of a refusal (daily limit, model not allowed), already in Chinese."""
    body = getattr(e, "body", None)
    msg = body.get("error", {}).get("message") if isinstance(body, dict) else None
    return msg if isinstance(msg, str) and "推薦碼" in msg else None


async def validate_referral(code: str, url: str) -> dict:
    """Check a referral code with the relay before saving it."""
    try:
        await anthropic.AsyncAnthropic(api_key=code, base_url=url, max_retries=1).models.retrieve(get_settings()["model"])
        return {"ok": True}
    except anthropic.AuthenticationError:
        return {"ok": False, "message": "推薦碼不正確或已停用，請向給你推薦碼的人確認。"}
    except anthropic.APIConnectionError:
        return {"ok": False, "message": "連不上推薦碼服務，請檢查網路後再試一次。"}
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "message": _relay_message(e) or friendly_error(e)}


def friendly_error(e: BaseException) -> str:
    if referral():
        if isinstance(e, anthropic.AuthenticationError):
            return "推薦碼不正確或已停用。請到「設定」確認推薦碼，或改用你自己的 API 金鑰。"
        from_relay = _relay_message(e)  # type: ignore[arg-type]
        if from_relay:
            return from_relay
    if isinstance(e, anthropic.AuthenticationError):
        return "API 金鑰無效或已失效，請到「設定」重新輸入。"
    if isinstance(e, anthropic.PermissionDeniedError):
        return "這把 API 金鑰沒有使用此模型的權限，請到「設定」換一個模型。"
    if isinstance(e, anthropic.NotFoundError):
        return "找不到指定的模型，請到「設定」重新選擇模型。"
    if isinstance(e, anthropic.RateLimitError):
        return "請求太頻繁或額度不足（rate limit），請稍候再試。"
    if isinstance(e, anthropic.BadRequestError) and "credit balance" in str(e).lower():
        return "你的 Claude API 帳戶額度不足。請到 Claude Console 的 Billing 頁面儲值後再試一次。"
    if isinstance(e, anthropic.BadRequestError):
        return f"請求格式錯誤：{e.message}"
    if isinstance(e, anthropic.InternalServerError):
        return "Claude 服務暫時忙碌，請稍後再試。"
    if isinstance(e, anthropic.APIConnectionError):
        return "無法連線到 Claude API，請檢查網路。"
    if isinstance(e, anthropic.APIStatusError):
        return f"Claude API 錯誤（{e.status_code}）：{e.message}"
    msg = str(e)
    if any(w in msg.lower() for w in ("api key", "apikey", "auth")):
        return "尚未設定 Claude API 金鑰。請到「設定」貼上金鑰，或執行 ant auth login。"
    return msg


def _base_params(effort: str, max_tokens: int, model: str | None = None) -> dict:
    s = get_settings()
    model = model or s["model"]
    params: dict = {"model": model, "max_tokens": max_tokens, "output_config": {"effort": effort}}
    # Thinking is adaptive by default on current models; `thinking` is left unset.
    # Refusal fallback: the server re-runs a declined request on Anthropic's recommended model. Not for Haiku.
    if s.get("enableFallbacks") and not model.startswith("claude-haiku"):
        params["betas"] = ["server-side-fallback-2026-07-01"]
        params["fallbacks"] = "default"
    return params


# The models whose thinking blocks are tied to the conversation that produced them.
_BOUND_THINKING = ("claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "claude-fable-5")


def for_long_conversation(params: dict) -> dict:
    """An interview can outlive the prompt it began with: Case Room gets updated, the launcher falls back
    to the other backend, or a referral code is entered halfway. The API then refuses the old thinking
    blocks with a 400. Ask it to leave them out instead; everything that was said stays."""
    if not params["model"].startswith(_BOUND_THINKING):
        return params
    return {
        **params,
        "thinking": {"type": "adaptive", "block_binding": {"prefix_mismatch_behavior": "drop_block"}},
        "betas": [*params.get("betas", []), "thinking-binding-controls-2026-08-01"],
    }


def with_cache_breakpoint(messages: list[dict]) -> list[dict]:
    """Put a cache breakpoint on the last user turn (computed per request, never stored in history),
    so each turn reads the previous turns from the prompt cache."""
    out = [dict(m) for m in messages]
    for i in range(len(out) - 1, -1, -1):
        if out[i]["role"] != "user":
            continue
        content = out[i]["content"]
        blocks = [{"type": "text", "text": content}] if isinstance(content, str) else [dict(b) for b in content]
        last = blocks[-1] if blocks else None
        if last and last.get("type") in ("text", "tool_result"):
            blocks[-1] = {**last, "cache_control": {"type": "ephemeral"}}
            out[i] = {**out[i], "content": blocks}
        break
    return out


def blocks_to_json(content) -> list[dict]:
    """Content blocks as plain JSON, the way they are stored in session history."""
    return [b.model_dump(mode="json", exclude_none=True) if hasattr(b, "model_dump") else b for b in content]


def sanitize_assistant_content(content: list[dict]) -> list[dict]:
    """After a mid-output fallback, model-internal blocks before the last `fallback` block must not
    be echoed back. Text blocks are kept."""
    types = [b.get("type") for b in content]
    if "fallback" not in types:
        return content
    last = len(types) - 1 - types[::-1].index("fallback")
    internal = {"thinking", "redacted_thinking", "tool_use", "server_tool_use"}
    return [b for i, b in enumerate(content) if i >= last or b.get("type") not in internal]


def text_of(message) -> str:
    return "".join(b.text for b in message.content if getattr(b, "type", None) == "text")


def usage_of(message) -> dict:
    return message.usage.model_dump(mode="json", exclude_none=True) if message.usage else {}


async def stream_turn(system: str, messages: list[dict], on_text: Callable[[str], None], effort: str | None = None, max_tokens: int = 16000):
    """Stream one interviewer turn and return the final message."""
    params = {
        **_base_params(effort or get_settings()["interviewerEffort"], max_tokens),
        "system": [{"type": "text", "text": system, "cache_control": {"type": "ephemeral"}}],
        "messages": with_cache_breakpoint(messages),
    }
    async with get_client().beta.messages.stream(**params) as stream:
        async for ev in stream:
            if ev.type == "content_block_delta" and ev.delta.type == "text_delta":
                on_text(ev.delta.text)
        return await stream.get_final_message()


async def stream_events(system: str, messages: list[dict], tools: list[dict] | None = None, effort: str | None = None, max_tokens: int = 16000, model: str | None = None):
    """Stream a turn as raw SDK events (text, tool calls), then yield ("final", message) last."""
    params = {
        **for_long_conversation(_base_params(effort or get_settings()["interviewerEffort"], max_tokens, model)),
        "system": [{"type": "text", "text": system, "cache_control": {"type": "ephemeral"}}],
        "messages": with_cache_breakpoint(messages),
    }
    if tools:
        params["tools"] = tools
    async with get_client().beta.messages.stream(**params) as stream:
        async for ev in stream:
            yield ev
        yield ("final", await stream.get_final_message())


async def _stream_json(params: dict, on_progress: Callable[[dict], None] | None):
    chars = last = 0
    async with get_client().beta.messages.stream(**params) as stream:
        async for ev in stream:
            if ev.type == "content_block_delta" and ev.delta.type == "text_delta":
                chars += len(ev.delta.text)
                if on_progress and chars - last > 400:
                    last = chars
                    on_progress({"chars": chars})
        message = await stream.get_final_message()
    if message.stop_reason == "refusal":
        raise RuntimeError("Claude 拒絕了這個請求（refusal）。請換個說法或內容再試一次。")
    if message.stop_reason == "max_tokens":
        raise RuntimeError("輸出超過長度上限而被截斷，請再試一次。")
    return message


async def structured_call(system: str, user: str | list[dict], schema: type[BaseModel], effort: str | None = None, max_tokens: int = 32000, on_progress=None, model: str | None = None) -> dict:
    """Structured JSON call validated by a Pydantic model. `user` is the request, or a whole
    conversation (used to send a report back for corrections)."""
    base = _base_params(effort or "high", max_tokens, model)
    params = {
        **base,
        "output_config": {**base["output_config"], "format": {"type": "json_schema", "schema": transform_schema(schema.model_json_schema())}},
        "system": [{"type": "text", "text": system, "cache_control": {"type": "ephemeral"}}],
        "messages": [{"role": "user", "content": user}] if isinstance(user, str) else user,
    }
    message = await _stream_json(params, on_progress)
    raw = text_of(message)
    data = schema.model_validate_json(raw).model_dump(mode="json")
    return {"data": data, "usage": usage_of(message), "model": message.model, "raw": raw}


async def json_call(system: str, user: str, effort: str | None = None, max_tokens: int = 64000, on_progress=None) -> dict:
    """Long JSON output without a strict schema (a whole case file compiles to a grammar the API
    rejects as too large). The caller validates the parsed object."""
    params = {
        **_base_params(effort or "high", max_tokens),
        "system": [{"type": "text", "text": system, "cache_control": {"type": "ephemeral"}}],
        "messages": [{"role": "user", "content": user}],
    }
    message = await _stream_json(params, on_progress)
    text = text_of(message)
    start, end = text.find("{"), text.rfind("}")
    if start < 0 or end <= start:
        raise RuntimeError("AI 沒有回傳 JSON。")
    try:
        data = json.loads(text[start : end + 1])
    except ValueError as e:
        raise RuntimeError(f"AI 回傳的 JSON 無法解析：{e}") from e
    return {"data": data, "usage": usage_of(message), "model": message.model, "raw": text}


async def text_call(system: str, user: str, effort: str | None = None, max_tokens: int = 4000) -> dict:
    """Plain short text call (hints)."""
    params = {
        **_base_params(effort or "low", max_tokens),
        "system": [{"type": "text", "text": system}],
        "messages": [{"role": "user", "content": user}],
    }
    async with get_client().beta.messages.stream(**params) as stream:
        message = await stream.get_final_message()
    if message.stop_reason == "refusal":
        raise RuntimeError("Claude 拒絕了這個請求（refusal）。")
    return {"text": text_of(message).strip(), "usage": usage_of(message)}


USAGE_KEYS = ["input_tokens", "output_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"]


def add_usage(acc: dict | None, usage: dict | None) -> dict:
    if not usage:
        return acc or {}
    nxt = dict(acc or {})
    for k in USAGE_KEYS:
        nxt[k] = (nxt.get(k) or 0) + (usage.get(k) or 0)
    return nxt
