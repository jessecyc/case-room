// Case Room — local web server. Serves the frontend and the JSON/SSE API.
import express from "express";
import path from "node:path";
import { ROOT, PORT, HOST, getSettings, saveSettings, saveApiKey, saveReferralCode, relayUrl, referral, MODEL_OPTIONS, EFFORT_LEVELS, hasEnvCredentials } from "./config.js";
import { checkCredentials, resetCredentialCache, isApiReady, validateKey, validateReferral } from "./claude.js";
import { allCases, caseSummary, getCase, deleteGeneratedCase, firms, drillBank, playbookIndex, playbookArticle } from "./library.js";
import { getSession, listSessions, deleteSession, logDrill, readDrillLog } from "./store.js";
import { createSession, publicSession, runTurn, getHint, endSession, saveNotes, evaluateSession, submitAsyncAnswers, restartSession } from "./engine.js";
import { generateCase, gradeDrill, chartDrills } from "./tools.js";
import { checkForUpdate, applyUpdate, readPackage, installType } from "../scripts/updater.mjs";

const SUPERVISED = process.env.CASEROOM_SUPERVISED === "1"; // started by the launcher, which restarts us after an update

const app = express();
app.disable("x-powered-by");

// ---------------------------------------------------------------- local-only safety guards
// Case Room is a single-user app that runs on your own machine with your own API key.
// 1. Host check: blocks DNS-rebinding pages that point a foreign hostname at 127.0.0.1.
// 2. Same-origin + JSON-only writes: a web page on another site cannot make your browser
//    spend your API credits or change your key (cross-site JSON requests need CORS, which
//    this server never grants).
// 3. Key and settings changes are accepted only from this computer, even if HOST is opened up.
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const EXTRA_HOSTS = new Set((process.env.ALLOWED_HOSTS || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean));
const hostOf = (hostHeader) => String(hostHeader || "").toLowerCase().replace(/:\d+$/, "");
const fromThisComputer = (req) => ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress || "");

app.use((req, res, next) => {
  const host = hostOf(req.headers.host);
  if (!LOOPBACK_HOSTS.has(host) && !EXTRA_HOSTS.has(host)) {
    return res.status(403).type("text/plain").send("Host not allowed. Add it to ALLOWED_HOSTS in .env if you really want to open Case Room on your network.");
  }
  if (req.method !== "GET" && req.method !== "HEAD") {
    const origin = req.headers.origin;
    if (origin && origin !== "null") {
      try {
        if (new URL(origin).host !== req.headers.host) return res.status(403).json({ error: "Cross-site request blocked." });
      } catch {
        return res.status(403).json({ error: "Cross-site request blocked." });
      }
    } else if (origin === "null") {
      return res.status(403).json({ error: "Cross-site request blocked." });
    }
    if (!String(req.headers["content-type"] || "").startsWith("application/json")) {
      return res.status(415).json({ error: "Requests must use Content-Type: application/json." });
    }
  }
  next();
});
const onlyThisComputer = (req, res, next) =>
  fromThisComputer(req) ? next() : res.status(403).json({ error: "金鑰與設定只能在執行 Case Room 的這台電腦上修改。" });

app.use(express.json({ limit: "2mb" }));

// ---------------------------------------------------------------- static files
app.use(express.static(path.join(ROOT, "public"), { extensions: ["html"] }));
app.get("/vendor/marked.js", (req, res) => res.type("application/javascript").sendFile(path.join(ROOT, "node_modules/marked/lib/marked.esm.js")));
app.get("/vendor/purify.js", (req, res) => res.type("application/javascript").sendFile(path.join(ROOT, "node_modules/dompurify/dist/purify.es.mjs")));

// ---------------------------------------------------------------- helpers
function sse(req, res) {
  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  res.flushHeaders?.();
  const controller = new AbortController();
  res.on("close", () => {
    if (!res.writableEnded) controller.abort();
  });
  const emit = (evt) => {
    if (!res.writableEnded) res.write(`data: ${JSON.stringify(evt)}\n\n`);
  };
  const close = () => {
    if (!res.writableEnded) res.end();
  };
  return { emit, close, signal: controller.signal };
}

const keyPreview = () => {
  const k = process.env.ANTHROPIC_API_KEY || "";
  return k ? `${k.slice(0, 7)}…${k.slice(-4)}` : null;
};

// Never the code itself: enough to recognise it.
const referralPreview = () => {
  const code = referral()?.code;
  return code ? `${code.slice(0, 2)}…${code.slice(-2)}` : null;
};

function statusBody(cred) {
  return {
    apiReady: cred.status === "ok",
    credStatus: cred.status,
    message: cred.message,
    model: getSettings().model,
    hasEnvKey: hasEnvCredentials(),
    keyPreview: keyPreview(),
    credMode: referral() ? "referral" : process.env.ANTHROPIC_API_KEY ? "key" : "other",
    referralPreview: referralPreview(),
    referralAvailable: Boolean(relayUrl()),
  };
}

// ---------------------------------------------------------------- status & settings
app.get("/api/status", async (req, res) => {
  res.json(statusBody(await checkCredentials(false)));
});

app.get("/api/settings", (req, res) => {
  res.json({ settings: getSettings(), models: MODEL_OPTIONS, efforts: EFFORT_LEVELS, keyPreview: keyPreview() });
});

app.put("/api/settings", onlyThisComputer, async (req, res) => {
  const prevModel = getSettings().model;
  const settings = saveSettings(req.body || {});
  if (settings.model !== prevModel) await checkCredentials(true);
  res.json({ settings });
});

app.post("/api/settings/key", onlyThisComputer, async (req, res) => {
  const key = String(req.body?.key || "").trim();
  if (key && !/^sk-ant-[A-Za-z0-9_\-]{20,}$/.test(key)) {
    return res.status(400).json({ error: "金鑰格式看起來不對。Claude API 金鑰以 sk-ant- 開頭，請確認有完整複製。" });
  }
  if (key) {
    const v = await validateKey(key);
    if (!v.ok) return res.status(400).json({ error: v.message }); // never replace a working key with a bad one
  }
  saveApiKey(key);
  resetCredentialCache();
  res.json(statusBody(await checkCredentials(true)));
});

// A referral code lets someone use the author's key through the relay (relay/README.md).
app.post("/api/settings/referral", onlyThisComputer, async (req, res) => {
  const code = String(req.body?.code || "").trim();
  if (code) {
    const url = relayUrl();
    if (!url) return res.status(400).json({ error: "目前還沒有開放推薦碼。" });
    if (!/^[A-Za-z0-9_-]{4,64}$/.test(code)) return res.status(400).json({ error: "推薦碼格式不對：只會有英文字母、數字、- 和 _。" });
    const v = await validateReferral(code, url);
    if (!v.ok) return res.status(400).json({ error: v.message });
  }
  saveReferralCode(code);
  resetCredentialCache();
  res.json(statusBody(await checkCredentials(true)));
});

app.post("/api/settings/test", async (req, res) => {
  const cred = await checkCredentials(true);
  res.json({ apiReady: cred.status === "ok", credStatus: cred.status, message: cred.message });
});

// ---------------------------------------------------------------- version & updates
app.get("/api/version", (req, res) => {
  const pkg = readPackage();
  res.json({ name: pkg.name, version: pkg.version, author: pkg.author, homepage: pkg.homepage, installType: installType(), supervised: SUPERVISED, backend: "node" });
});

let updateCache = { at: 0, info: null };
app.get("/api/update", async (req, res) => {
  const fresh = Date.now() - updateCache.at < 30 * 60 * 1000;
  if (!fresh || req.query.force === "1") updateCache = { at: Date.now(), info: await checkForUpdate({ timeoutMs: 8000 }) };
  res.json({ ...updateCache.info, supervised: SUPERVISED, autoUpdate: getSettings().autoUpdate });
});

let updating = false;
app.post("/api/update/apply", onlyThisComputer, async (req, res) => {
  if (updating) return res.status(409).json({ error: "正在更新中，請稍候。" });
  updating = true;
  try {
    const info = await checkForUpdate({ timeoutMs: 10000 });
    if (!info.ok) throw new Error("連不上更新伺服器，請檢查網路後再試。");
    if (!info.available) return res.json({ updated: false, message: "已經是最新版本。" });
    const r = await applyUpdate(info);
    updateCache = { at: 0, info: null };
    res.json({ updated: true, version: r.version, restarting: SUPERVISED });
    // The launcher restarts the server (and refreshes packages) when it exits with code 75.
    if (SUPERVISED) setTimeout(() => process.exit(75), 400);
  } catch (e) {
    res.status(400).json({ error: e.message });
  } finally {
    updating = false;
  }
});

// ---------------------------------------------------------------- library
app.get("/api/firms", (req, res) => res.json(firms()));

app.get("/api/cases", (req, res) => res.json(allCases().map(caseSummary)));

// Full interviewer guide — only for the library "answer key" view or after an interview.
app.get("/api/cases/:id/guide", (req, res) => {
  const c = getCase(req.params.id);
  if (!c) return res.status(404).json({ error: "找不到案例" });
  res.json(c);
});

app.delete("/api/cases/:id", (req, res) => {
  const c = getCase(req.params.id);
  if (!c) return res.status(404).json({ error: "找不到案例" });
  if (c._source !== "generated") return res.status(400).json({ error: "內建案例不能刪除，只能刪除 AI 產生的案例。" });
  deleteGeneratedCase(c.id);
  res.json({ ok: true });
});

app.post("/api/cases/generate", async (req, res) => {
  const { emit, close } = sse(req, res);
  try {
    const c = await generateCase(req.body || {}, (p) => emit({ type: "progress", ...p }));
    emit({ type: "done", case: caseSummary(c) });
  } catch (e) {
    emit({ type: "error", message: e.message });
  }
  close();
});

// ---------------------------------------------------------------- sessions
app.get("/api/sessions", (req, res) => res.json(listSessions()));

app.post("/api/sessions", (req, res) => {
  try {
    const s = createSession(req.body || {});
    res.json(publicSession(s));
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.get("/api/sessions/:id", (req, res) => {
  const s = getSession(req.params.id);
  if (!s) return res.status(404).json({ error: "找不到這場面試" });
  res.json(publicSession(s));
});

app.delete("/api/sessions/:id", (req, res) => {
  deleteSession(req.params.id);
  res.json({ ok: true });
});

app.post("/api/sessions/:id/turn", async (req, res) => {
  const { emit, close, signal } = sse(req, res);
  try {
    await runTurn(req.params.id, req.body || {}, emit, signal);
  } catch (e) {
    emit({ type: "error", message: e.message });
  }
  close();
});

// Unfinished interviews are treated as never started: the room calls this when it is opened again.
app.post("/api/sessions/:id/restart", (req, res) => {
  try {
    res.json(restartSession(req.params.id));
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.post("/api/sessions/:id/hint", async (req, res) => {
  try {
    res.json(await getHint(req.params.id));
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.put("/api/sessions/:id/pad", (req, res) => {
  try {
    res.json(saveNotes(req.params.id, req.body || {}));
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.post("/api/sessions/:id/end", (req, res) => {
  try {
    res.json(endSession(req.params.id, req.body?.notes));
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.post("/api/sessions/:id/async", (req, res) => {
  try {
    res.json(submitAsyncAnswers(req.params.id, req.body?.answers || []));
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.post("/api/sessions/:id/evaluate", async (req, res) => {
  const { emit, close } = sse(req, res);
  try {
    const s = await evaluateSession(req.params.id, (p) => emit({ type: "progress", ...p }));
    emit({ type: "done", session: s });
  } catch (e) {
    emit({ type: "error", message: e.message });
  }
  close();
});

// ---------------------------------------------------------------- drills
app.get("/api/drills/charts", (req, res) => res.json(chartDrills()));
app.get("/api/drills/log", (req, res) => res.json(readDrillLog(300)));
app.post("/api/drills/log", (req, res) => {
  const b = req.body || {};
  logDrill({ kind: String(b.kind || "unknown").slice(0, 40), score: typeof b.score === "number" ? b.score : null, detail: b.detail ?? null });
  res.json({ ok: true });
});
app.post("/api/drills/grade", async (req, res) => {
  try {
    const r = await gradeDrill(req.body || {});
    if (!r.demo) logDrill({ kind: req.body.kind, itemId: req.body.itemId, score: r.grade.score });
    res.json(r);
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});
app.get("/api/drills/:bank", (req, res) => {
  const name = req.params.bank;
  if (!["market_sizing", "frameworks", "synthesis", "fit_questions"].includes(name)) return res.status(404).json({ error: "unknown drill bank" });
  res.json(drillBank(name));
});

// ---------------------------------------------------------------- playbook
app.get("/api/playbook", (req, res) => res.json(playbookIndex()));
app.get("/api/playbook/:slug", (req, res) => {
  const md = playbookArticle(req.params.slug);
  if (md == null) return res.status(404).json({ error: "找不到文章" });
  res.type("text/markdown; charset=utf-8").send(md);
});

// ---------------------------------------------------------------- SPA fallback
app.use("/api", (req, res) => res.status(404).json({ error: "not found" }));
app.get(/^\/(?!api|vendor).*/, (req, res) => res.sendFile(path.join(ROOT, "public", "index.html")));

app.use((err, req, res, next) => {
  console.error("[server]", err);
  if (res.headersSent) return res.end();
  res.status(500).json({ error: err.message || "server error" });
});

app.listen(PORT, HOST, async () => {
  const url = `http://${HOST === "0.0.0.0" ? "localhost" : HOST === "127.0.0.1" ? "localhost" : HOST}:${PORT}`;
  if (!SUPERVISED) console.log(`\n  Case Room 個案面試練習室 v${readPackage().version} 已啟動： ${url}\n`);
  const cred = await checkCredentials(true);
  if (cred.status === "ok") console.log(`  Claude API：已連線（模型 ${getSettings().model}）`);
  else console.log("  Claude API：還沒設定金鑰，目前是示範模式。打開網頁後會引導你設定。");
  if (!SUPERVISED) console.log(`  案例數：${allCases().length}\n`);
  if (!["127.0.0.1", "localhost", "::1"].includes(HOST)) {
    console.log("  ⚠ HOST 不是本機：同一網路上能連到這台電腦的人都能使用你的 API 額度與看到你的面試紀錄。");
    console.log("    只在信任的網路這樣做；金鑰與設定仍只能從這台電腦修改。\n");
  }
}).on("error", (e) => {
  if (e.code === "EADDRINUSE") {
    console.log(`\n  連接埠 ${PORT} 已經被其他程式使用。可能 Case Room 已經在執行中，或在 .env 加一行 PORT=3300 換一個連接埠。\n`);
    process.exit(76); // the launcher knows this one
  }
  throw e;
});

export { isApiReady };
