// Central configuration: paths, .env loading, user settings (data/settings.json).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const DATA_DIR = path.join(ROOT, "data");
// Personal files (API key, interviews, settings) normally live in the app folder. The tests and the
// eval harness set CASEROOM_USER_DIR so they can never read or overwrite a real user's files.
const USER_DIR = process.env.CASEROOM_USER_DIR ? path.resolve(process.env.CASEROOM_USER_DIR) : null;
const PERSONAL_DIR = USER_DIR || DATA_DIR;
export const CASES_DIR = path.join(DATA_DIR, "cases");
export const GENERATED_DIR = path.join(PERSONAL_DIR, "generated");
export const SESSIONS_DIR = path.join(PERSONAL_DIR, "sessions");
export const DRILLS_DIR = path.join(DATA_DIR, "drills");
export const PLAYBOOK_DIR = path.join(DATA_DIR, "playbook");
export const SETTINGS_FILE = path.join(PERSONAL_DIR, "settings.json");
export const DRILL_LOG = path.join(PERSONAL_DIR, "drill-log.jsonl");
export const ENV_FILE = path.join(USER_DIR || ROOT, ".env");

for (const d of [DATA_DIR, PERSONAL_DIR, CASES_DIR, GENERATED_DIR, SESSIONS_DIR, DRILLS_DIR, PLAYBOOK_DIR]) {
  fs.mkdirSync(d, { recursive: true });
}

// Load .env (Node >= 20.12 has process.loadEnvFile). Values already in the environment win.
export function loadEnv() {
  if (!fs.existsSync(ENV_FILE)) return;
  try {
    process.loadEnvFile(ENV_FILE);
  } catch (e) {
    console.warn("[config] could not read .env:", e.message);
  }
}
loadEnv();

export const PORT = Number(process.env.PORT || 3210);
export const HOST = process.env.HOST || "127.0.0.1";

// Models the settings page offers. Claude Opus 5.5 is the default.
export const MODEL_OPTIONS = [
  { id: "claude-opus-5-5", label: "Claude Opus 5.5（預設，推薦）" },
  { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5（較快、較便宜）" },
  { id: "claude-haiku-5-5", label: "Claude Haiku 5.5（最快、最便宜，品質較低）" },
  { id: "claude-fable-5-2", label: "Claude Fable 5.2（最強，最貴）" },
];
export const EFFORT_LEVELS = ["low", "medium", "high", "xhigh", "max"];

const DEFAULT_SETTINGS = {
  model: process.env.CLAUDE_MODEL || "claude-opus-5-5",
  interviewerEffort: "low", // live conversation: snappy replies
  evaluatorEffort: "high", // post-interview scoring: thorough
  generatorEffort: "high", // new case generation
  coachEffort: "low", // in-interview hints
  drillEffort: "medium", // drill grading
  enableFallbacks: true, // server-side refusal fallback (beta)
  autoUpdate: true, // the launcher installs new releases on start
  voiceOutputDefault: false,
  speechRate: 1.05,
  candidateName: "",
};

export function getSettings() {
  try {
    const saved = JSON.parse(fs.readFileSync(SETTINGS_FILE, "utf8"));
    return { ...DEFAULT_SETTINGS, ...saved };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(patch) {
  const current = getSettings();
  const next = { ...current };
  if (patch.model && MODEL_OPTIONS.some((m) => m.id === patch.model)) next.model = patch.model;
  for (const k of ["interviewerEffort", "evaluatorEffort", "generatorEffort", "coachEffort", "drillEffort"]) {
    if (patch[k] && EFFORT_LEVELS.includes(patch[k])) next[k] = patch[k];
  }
  if (typeof patch.enableFallbacks === "boolean") next.enableFallbacks = patch.enableFallbacks;
  if (typeof patch.autoUpdate === "boolean") next.autoUpdate = patch.autoUpdate;
  if (typeof patch.voiceOutputDefault === "boolean") next.voiceOutputDefault = patch.voiceOutputDefault;
  if (typeof patch.speechRate === "number" && patch.speechRate >= 0.5 && patch.speechRate <= 2) next.speechRate = patch.speechRate;
  if (typeof patch.candidateName === "string") next.candidateName = patch.candidateName.slice(0, 40);
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify(next, null, 2));
  return next;
}

// Write (or remove) one NAME=value line in .env, and in the running process.
function setEnvValue(name, value) {
  const clean = String(value || "").trim();
  let lines = fs.existsSync(ENV_FILE) ? fs.readFileSync(ENV_FILE, "utf8").split(/\r?\n/) : [];
  lines = lines.filter((l) => l.split("=")[0].trim() !== name);
  while (lines.length && lines[lines.length - 1] === "") lines.pop();
  if (clean) lines.push(`${name}=${clean}`);
  fs.writeFileSync(ENV_FILE, lines.join("\n") + "\n");
  if (clean) process.env[name] = clean;
  else delete process.env[name];
}

export const saveApiKey = (key) => setEnvValue("ANTHROPIC_API_KEY", key);

// ---- referral codes
// Someone without a key of their own can enter a referral code from the app's author. Requests then
// go to the author's relay (relay/ in this repository), which holds the real key; the code is the
// only thing stored here, in .env like a key. While a code is saved it is used instead of a key.
export const saveReferralCode = (code) => setEnvValue("CASEROOM_REFERRAL_CODE", code);

export function relayUrl() {
  if (process.env.CASEROOM_RELAY_URL !== undefined) return process.env.CASEROOM_RELAY_URL.trim();
  try {
    return String(JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).caseRoom?.relayUrl || "").trim();
  } catch {
    return "";
  }
}

export function referral() {
  const code = (process.env.CASEROOM_REFERRAL_CODE || "").trim();
  const url = relayUrl();
  return code && url ? { code, url } : null;
}

export function hasEnvCredentials() {
  return Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN || referral());
}
