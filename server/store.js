// File-based persistence for interview sessions and drill attempts (data/sessions/*.json).
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { SESSIONS_DIR, DATA_DIR } from "./config.js";

const cache = new Map();

export function newId(prefix = "s") {
  const d = new Date();
  const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
  return `${prefix}-${stamp}-${crypto.randomBytes(4).toString("hex")}`;
}

const file = (id) => path.join(SESSIONS_DIR, `${id.replace(/[^a-zA-Z0-9-]/g, "")}.json`);

export function saveSession(s) {
  s.updatedAt = new Date().toISOString();
  cache.set(s.id, s);
  fs.writeFileSync(file(s.id), JSON.stringify(s, null, 1));
  return s;
}

export function getSession(id) {
  if (cache.has(id)) return cache.get(id);
  const f = file(id);
  if (!fs.existsSync(f)) return null;
  const s = JSON.parse(fs.readFileSync(f, "utf8"));
  s.busy = false; // a turn interrupted by a server restart must not block the session
  cache.set(id, s);
  return s;
}

export function deleteSession(id) {
  cache.delete(id);
  const f = file(id);
  if (fs.existsSync(f)) fs.unlinkSync(f);
}

export function listSessions() {
  const out = [];
  for (const f of fs.readdirSync(SESSIONS_DIR)) {
    if (!f.endsWith(".json")) continue;
    try {
      const s = getSession(f.replace(/\.json$/, ""));
      if (!s) continue;
      out.push(summarize(s));
    } catch (e) {
      console.warn("[store] unreadable session", f, e.message);
    }
  }
  return out.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}

export function summarize(s) {
  const ev = s.evaluation;
  return {
    id: s.id,
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
    status: s.status,
    unfinished: s.status === "active",
    restarts: s.restarts || 0,
    format: s.config.format,
    firmId: s.config.firmId,
    firmName: s.firm?.name || "",
    language: s.config.language,
    mode: s.config.mode,
    demo: Boolean(s.demo),
    caseId: s.case?.id || null,
    // a randomly drawn case stays hidden until the interview is finished (no spoilers on restart)
    caseTitle: s.config.caseChosen || ["completed", "evaluated"].includes(s.status) ? s.case?.title || null : null,
    caseType: s.config.caseChosen || ["completed", "evaluated"].includes(s.status) ? s.case?.caseType || null : null,
    durationSec: s.startedAt && s.endedAt ? Math.round((new Date(s.endedAt) - new Date(s.startedAt)) / 1000) : null,
    overall: ev?.overall?.score ?? null,
    verdict: ev?.overall?.verdict ?? null,
    evalDemo: Boolean(ev?.demo),
    headline: ev?.overall?.headline ?? null,
    dimensions: ev?.dimensions?.map((d) => ({ key: d.key, name: d.name, score: d.score, improvement: d.improvement })) || [],
    practicePlan: ev?.practicePlan?.map((p) => ({ drill: p.drill, focus: p.focus })) || [],
    hintsUsed: s.hintsUsed || 0,
  };
}

// Drill attempts: a single JSON-lines log
const DRILL_LOG = path.join(DATA_DIR, "drill-log.jsonl");
export function logDrill(entry) {
  fs.appendFileSync(DRILL_LOG, JSON.stringify({ ...entry, at: new Date().toISOString() }) + "\n");
}
export function readDrillLog(limit = 200) {
  if (!fs.existsSync(DRILL_LOG)) return [];
  const lines = fs.readFileSync(DRILL_LOG, "utf8").trim().split("\n").filter(Boolean);
  return lines.slice(-limit).map((l) => {
    try {
      return JSON.parse(l);
    } catch {
      return null;
    }
  }).filter(Boolean).reverse();
}
