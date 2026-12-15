// Case Room updater — shared by the launcher (update on start) and the server (update from Settings).
//
// Updates come from the GitHub Releases of the repository named in package.json → caseRoom.updateRepo.
// A release is downloaded as a .tar.gz, unpacked in memory (no external tools needed) and copied over
// the app folder. Personal files are never touched: .env (your API key), data/sessions, data/generated,
// data/settings.json, data/drill-log.jsonl, node_modules and .git.
// Copies installed with `git clone` are left to git: they are told about new versions but not modified.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MANIFEST = path.join(ROOT, ".caseroom-install.json");
const UA = { "User-Agent": "case-room-updater", Accept: "application/vnd.github+json" };

const PROTECTED = [
  /^\.env($|\.)/, /^data\/sessions\//, /^data\/generated\//, /^data\/settings\.json$/, /^data\/drill-log\.jsonl$/,
  /^node_modules\//, /^\.git\//, /^\.claude\//, /^\.caseroom-install\.json$/,
  // built or chosen on this computer: Python environments, the relay's deploy cache, the backend choice
  /^\.venv\//, /^\.python-env\//, /^\.wrangler\//, /^\.caseroom-backend\.json$/,
];
// Only files in these folders are ever deleted, and only if a previous update installed them.
const REMOVABLE = /^(server|backend|public|scripts|docs|relay|data\/(cases|drills|playbook))\//;

export function readPackage() {
  return JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
}
export const currentVersion = () => readPackage().version;
export const updateRepo = () => process.env.CASEROOM_UPDATE_REPO || readPackage().caseRoom?.updateRepo || null;
export const installType = () => (fs.existsSync(path.join(ROOT, ".git")) ? "git" : "download");

/** Compare "1.2.10" vs "v1.2.9" → 1 / 0 / -1 (pre-release suffixes sort below the release). */
export function compareVersions(a, b) {
  const parse = (v) => {
    const [core, pre] = String(v).trim().replace(/^v/i, "").split("-");
    return { nums: core.split(".").map((n) => Number.parseInt(n, 10) || 0), pre: pre || null };
  };
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < 3; i++) {
    const d = (x.nums[i] || 0) - (y.nums[i] || 0);
    if (d) return d > 0 ? 1 : -1;
  }
  if (x.pre && !y.pre) return -1;
  if (!x.pre && y.pre) return 1;
  return 0;
}

/** Ask GitHub for the latest release. Never throws. */
export async function checkForUpdate({ timeoutMs = 8000 } = {}) {
  const current = currentVersion();
  const repo = updateRepo();
  const base = { current, latest: null, available: false, installType: installType(), repo };
  if (!repo) return { ...base, ok: false, reason: "no-repo" };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    // CASEROOM_UPDATE_FEED lets tests point at a local copy of the GitHub "latest release" JSON.
    const feed = process.env.CASEROOM_UPDATE_FEED || `https://api.github.com/repos/${repo}/releases/latest`;
    const res = await fetch(feed, { headers: UA, signal: ctrl.signal });
    if (res.status === 404) return { ...base, ok: true, reason: "no-release" };
    if (!res.ok) return { ...base, ok: false, reason: `http-${res.status}` };
    const rel = await res.json();
    const latest = String(rel.tag_name || "").replace(/^v/i, "");
    return {
      ...base,
      ok: true,
      latest,
      available: Boolean(latest) && compareVersions(latest, current) > 0,
      tag: rel.tag_name,
      name: rel.name || rel.tag_name,
      notes: rel.body || "",
      url: rel.html_url,
      tarball: rel.tarball_url,
      publishedAt: rel.published_at,
    };
  } catch (e) {
    return { ...base, ok: false, reason: e.name === "AbortError" ? "timeout" : "network", message: e.message };
  } finally {
    clearTimeout(timer);
  }
}

// Minimal tar reader (ustar + pax/GNU long names), enough for GitHub source tarballs.
export function parseTar(buf) {
  const out = [];
  let off = 0;
  let longName = null;
  let paxPath = null;
  while (off + 512 <= buf.length) {
    const h = buf.subarray(off, off + 512);
    if (h.every((b) => b === 0)) break;
    const field = (s, l) => {
      const b = h.subarray(s, s + l);
      const z = b.indexOf(0);
      return b.subarray(0, z < 0 ? l : z).toString("utf8");
    };
    let name = field(0, 100);
    const mode = Number.parseInt(field(100, 8).trim() || "0", 8);
    const size = Number.parseInt(field(124, 12).trim() || "0", 8);
    const type = h[156] ? String.fromCharCode(h[156]) : "0";
    const prefix = field(345, 155);
    if (prefix && field(257, 6).startsWith("ustar")) name = `${prefix}/${name}`;
    const start = off + 512;
    const data = buf.subarray(start, start + size);
    off = start + Math.ceil(size / 512) * 512;
    if (type === "x") {
      const m = /\d+ path=([^\n]+)\n/.exec(data.toString("utf8"));
      paxPath = m ? m[1] : null;
      continue;
    }
    if (type === "g") continue;
    if (type === "L") {
      longName = data.toString("utf8").replace(/\0+$/, "");
      continue;
    }
    const finalName = paxPath || longName || name;
    paxPath = null;
    longName = null;
    if (type === "0" || type === "7") out.push({ name: finalName, mode, data: Buffer.from(data) });
  }
  return out;
}

function readManifest() {
  try {
    return JSON.parse(fs.readFileSync(MANIFEST, "utf8")).files || [];
  } catch {
    return [];
  }
}

/**
 * Download and install a release returned by checkForUpdate().
 * @returns {{ version: string, changed: number, depsChanged: boolean }}
 */
export async function applyUpdate(info, { onProgress } = {}) {
  if (installType() === "git") throw new Error("這份 Case Room 是用 git 下載的，請用 git pull 更新。");
  if (!info?.tarball) throw new Error("沒有可下載的更新。");
  onProgress?.("download");
  const res = await fetch(info.tarball, { headers: { "User-Agent": UA["User-Agent"] }, redirect: "follow" });
  if (!res.ok) throw new Error(`下載更新失敗（HTTP ${res.status}）。`);
  const gz = Buffer.from(await res.arrayBuffer());

  onProgress?.("extract");
  const files = parseTar(zlib.gunzipSync(gz))
    .map((e) => ({ ...e, rel: e.name.split("/").slice(1).join("/") }))
    .filter((e) => e.rel && !e.rel.endsWith("/"));
  for (const f of files) {
    if (path.isAbsolute(f.rel) || f.rel.split("/").includes("..")) throw new Error("更新檔內容不安全，已停止更新。");
  }
  if (!files.some((f) => f.rel === "package.json") || !files.some((f) => f.rel === "server/index.js")) {
    throw new Error("下載的更新檔不完整，已停止更新。");
  }

  onProgress?.("install");
  const oldDeps = JSON.stringify(readPackage().dependencies || {});
  const previous = readManifest();
  const installed = [];
  let changed = 0;
  for (const f of files) {
    if (PROTECTED.some((r) => r.test(f.rel))) continue;
    const abs = path.join(ROOT, ...f.rel.split("/"));
    installed.push(f.rel);
    if (fs.existsSync(abs) && fs.readFileSync(abs).equals(f.data)) continue; // unchanged (also keeps running .bat files safe)
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, f.data);
    if (f.mode & 0o111) {
      try {
        fs.chmodSync(abs, 0o755);
      } catch {
        /* not supported on this file system */
      }
    }
    changed++;
  }
  const now = new Set(installed);
  for (const rel of previous) {
    if (now.has(rel) || PROTECTED.some((r) => r.test(rel)) || !REMOVABLE.test(rel)) continue;
    try {
      fs.unlinkSync(path.join(ROOT, ...rel.split("/")));
    } catch {
      /* already gone */
    }
  }
  fs.writeFileSync(MANIFEST, JSON.stringify({ version: info.latest, installedAt: new Date().toISOString(), files: installed }, null, 1));
  const depsChanged = JSON.stringify(readPackage().dependencies || {}) !== oldDeps;
  onProgress?.("done");
  return { version: info.latest, changed, depsChanged };
}

// Command line, used by the Python backend so updates keep working the same way:
//   node scripts/updater.mjs check   prints what checkForUpdate() returns, as JSON
//   node scripts/updater.mjs apply   installs the latest release and prints { updated, version } or { error }
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const command = process.argv[2];
  const info = await checkForUpdate({ timeoutMs: command === "apply" ? 10000 : 8000 });
  let out = info;
  if (command === "apply") {
    if (!info.ok) out = { error: "連不上更新伺服器，請檢查網路後再試。" };
    else if (!info.available) out = { updated: false, message: "已經是最新版本。" };
    else {
      try {
        const r = await applyUpdate(info);
        out = { updated: true, version: r.version };
      } catch (e) {
        out = { error: e.message };
      }
    }
  } else if (command !== "check") {
    out = { error: "usage: node scripts/updater.mjs check|apply" };
  }
  process.stdout.write(`${JSON.stringify(out)}\n`);
}
