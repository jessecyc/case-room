"""Paths, .env loading and user settings (data/settings.json). Mirrors server/config.js."""

from __future__ import annotations

import json
import os
from pathlib import Path

# LangGraph brings LangSmith along, which uploads every step, interviews included, if one of these is
# switched on in the environment. Case Room talks to Claude and nobody else, so it is always off here.
for _name in ("LANGSMITH_TRACING_V2", "LANGCHAIN_TRACING_V2", "LANGSMITH_TRACING", "LANGCHAIN_TRACING"):
    os.environ[_name] = "false"

ROOT = Path(__file__).resolve().parents[2]
DATA_DIR = ROOT / "data"

# Personal files (API key, interviews, settings) normally live in the app folder. The tests and the
# eval harness set CASEROOM_USER_DIR so they can never read or overwrite a real user's files.
USER_DIR = Path(os.environ["CASEROOM_USER_DIR"]).resolve() if os.environ.get("CASEROOM_USER_DIR") else None
PERSONAL_DIR = USER_DIR or DATA_DIR
CASES_DIR = DATA_DIR / "cases"
GENERATED_DIR = PERSONAL_DIR / "generated"
SESSIONS_DIR = PERSONAL_DIR / "sessions"
DRILLS_DIR = DATA_DIR / "drills"
PLAYBOOK_DIR = DATA_DIR / "playbook"
SETTINGS_FILE = PERSONAL_DIR / "settings.json"
DRILL_LOG = PERSONAL_DIR / "drill-log.jsonl"
ENV_FILE = (USER_DIR or ROOT) / ".env"

for _d in (DATA_DIR, PERSONAL_DIR, CASES_DIR, GENERATED_DIR, SESSIONS_DIR, DRILLS_DIR, PLAYBOOK_DIR):
    _d.mkdir(parents=True, exist_ok=True)


def load_env() -> None:
    """Read .env like Node's process.loadEnvFile: values already in the environment win."""
    if not ENV_FILE.exists():
        return
    for line in ENV_FILE.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        name, value = line.split("=", 1)
        name, value = name.strip(), value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
            value = value[1:-1]
        os.environ.setdefault(name, value)


load_env()

PORT = int(os.environ.get("PORT") or 3210)
HOST = os.environ.get("HOST") or "127.0.0.1"

# Models the settings page offers. Claude Opus 5.5 is the default.
MODEL_OPTIONS = [
    {"id": "claude-opus-5-5", "label": "Claude Opus 5.5（預設，推薦）"},
    {"id": "claude-sonnet-5-5", "label": "Claude Sonnet 5.5（較快、較便宜）"},
    {"id": "claude-haiku-5-5", "label": "Claude Haiku 5.5（最快、最便宜，品質較低）"},
    {"id": "claude-fable-5-2", "label": "Claude Fable 5.2（最強，最貴）"},
]
EFFORT_LEVELS = ["low", "medium", "high", "xhigh", "max"]
EFFORT_KEYS = ["interviewerEffort", "evaluatorEffort", "generatorEffort", "coachEffort", "drillEffort"]


def default_settings() -> dict:
    return {
        "model": os.environ.get("CLAUDE_MODEL") or "claude-opus-5-5",
        "interviewerEffort": "low",  # live conversation: snappy replies
        "evaluatorEffort": "high",  # post-interview scoring: thorough
        "generatorEffort": "high",  # new case generation
        "coachEffort": "low",  # in-interview hints
        "drillEffort": "medium",  # drill grading
        "enableFallbacks": True,  # server-side refusal fallback (beta)
        "autoUpdate": True,  # the launcher installs new releases on start
        "voiceOutputDefault": False,
        "speechRate": 1.05,
        "candidateName": "",
    }


def get_settings() -> dict:
    try:
        saved = json.loads(SETTINGS_FILE.read_text(encoding="utf-8"))
        return {**default_settings(), **saved}
    except (OSError, ValueError):
        return default_settings()


def _is_number(v) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool)


def save_settings(patch: dict) -> dict:
    nxt = get_settings()
    if patch.get("model") and any(m["id"] == patch["model"] for m in MODEL_OPTIONS):
        nxt["model"] = patch["model"]
    for k in EFFORT_KEYS:
        if patch.get(k) in EFFORT_LEVELS:
            nxt[k] = patch[k]
    for k in ("enableFallbacks", "autoUpdate", "voiceOutputDefault"):
        if isinstance(patch.get(k), bool):
            nxt[k] = patch[k]
    if _is_number(patch.get("speechRate")) and 0.5 <= patch["speechRate"] <= 2:
        nxt["speechRate"] = patch["speechRate"]
    if isinstance(patch.get("candidateName"), str):
        nxt["candidateName"] = patch["candidateName"][:40]
    SETTINGS_FILE.write_text(json.dumps(nxt, ensure_ascii=False, indent=2), encoding="utf-8")
    return nxt


def _set_env_value(name: str, value: str) -> None:
    """Write (or remove) one NAME=value line in .env, and in the running process."""
    clean = str(value or "").strip()
    lines = ENV_FILE.read_text(encoding="utf-8").splitlines() if ENV_FILE.exists() else []
    lines = [line for line in lines if line.split("=")[0].strip() != name]
    while lines and lines[-1] == "":
        lines.pop()
    if clean:
        lines.append(f"{name}={clean}")
    ENV_FILE.write_text("\n".join(lines) + "\n", encoding="utf-8", newline="\n")
    if clean:
        os.environ[name] = clean
    else:
        os.environ.pop(name, None)


def save_api_key(key: str) -> None:
    _set_env_value("ANTHROPIC_API_KEY", key)


# ---- referral codes
# Someone without a key of their own can enter a referral code from the app's author. Requests then
# go to the author's relay (relay/ in this repository), which holds the real key; the code is the
# only thing stored here, in .env like a key. While a code is saved it is used instead of a key.
def save_referral_code(code: str) -> None:
    _set_env_value("CASEROOM_REFERRAL_CODE", code)


def read_package() -> dict:
    return json.loads((ROOT / "package.json").read_text(encoding="utf-8"))


def relay_url() -> str:
    if "CASEROOM_RELAY_URL" in os.environ:
        return os.environ["CASEROOM_RELAY_URL"].strip()
    try:
        return str(read_package().get("caseRoom", {}).get("relayUrl") or "").strip()
    except (OSError, ValueError):
        return ""


def referral() -> dict | None:
    code = (os.environ.get("CASEROOM_REFERRAL_CODE") or "").strip()
    url = relay_url()
    return {"code": code, "url": url} if code and url else None


def has_env_credentials() -> bool:
    return bool(os.environ.get("ANTHROPIC_API_KEY") or os.environ.get("ANTHROPIC_AUTH_TOKEN") or referral())
