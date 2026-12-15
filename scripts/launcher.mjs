// Case Room launcher — what the double-click files run.
//   1. checks Node.js and installs/refreshes packages when needed
//   2. checks GitHub for a new release and installs it (unless turned off)
//   3. gets the Python backend ready (python-env.mjs); if that fails, the Node backend is used instead
//   4. starts the server, opens the browser, and restarts the server after an in-app update
// Flags: --no-update  --no-open
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import crypto from "node:crypto";
import readline from "node:readline";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = new Set(process.argv.slice(2));
const RESTART_CODE = 75; // the server's way of saying "I was updated, start me again"
const PORT_BUSY_CODE = 76;

let child = null; // the running server
let stopping = false;
for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    stopping = true;
    if (child) child.kill(sig);
    else process.exit(130);
  });
}

const dim = (s) => (process.stdout.isTTY ? `\x1b[2m${s}\x1b[0m` : s);
const bold = (s) => (process.stdout.isTTY ? `\x1b[1m${s}\x1b[0m` : s);
const green = (s) => (process.stdout.isTTY ? `\x1b[32m${s}\x1b[0m` : s);
const yellow = (s) => (process.stdout.isTTY ? `\x1b[33m${s}\x1b[0m` : s);
const red = (s) => (process.stdout.isTTY ? `\x1b[31m${s}\x1b[0m` : s);
const say = (s = "") => console.log(`  ${s}`);

async function waitForEnter(msg = "按 Enter 關閉這個視窗") {
  if (!process.stdin.isTTY) return;
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  await new Promise((r) => rl.question(`\n  ${msg}`, () => r()));
  rl.close();
}

async function fail(message, detail) {
  say();
  say(red(`無法啟動：${message}`));
  if (detail) say(dim(detail));
  await waitForEnter();
  process.exit(1);
}

// ------------------------------------------------------------------ environment
const [maj, min] = process.versions.node.split(".").map(Number);
if (maj < 20 || (maj === 20 && min < 12)) {
  await fail(`你的 Node.js 版本是 ${process.versions.node}，Case Room 需要 20.12 以上。`, "請到 https://nodejs.org 下載最新的 LTS 版本安裝後再開一次。");
}
const envFile = path.join(ROOT, ".env");
if (fs.existsSync(envFile)) {
  try {
    process.loadEnvFile(envFile);
  } catch {
    /* ignore a malformed .env here; the server reports it */
  }
}
const PORT = Number(process.env.PORT || 3210);
// Where this computer reaches the server: HOST, unless HOST means "every address".
const CHECK_HOST = { "0.0.0.0": "127.0.0.1", "::": "::1" }[process.env.HOST] || process.env.HOST || "127.0.0.1";
const LOOPBACK = ["127.0.0.1", "::1", "localhost"].includes(CHECK_HOST);
const URL_ = `http://${LOOPBACK ? "localhost" : CHECK_HOST.includes(":") ? `[${CHECK_HOST}]` : CHECK_HOST}:${PORT}`;
let pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));

console.log();
say(`${bold("Case Room 個案面試練習室")}  ${dim(`v${pkg.version}`)}`);
say(dim("─".repeat(40)));

// Already running (e.g. double-clicked twice)? Just open it.
// Asks under the name localhost, which the server always answers to, whatever address it listens on.
function ping(timeout = 1200) {
  return new Promise((resolve) => {
    const req = http.get({ host: CHECK_HOST, port: PORT, path: "/api/version", headers: { host: `localhost:${PORT}` }, agent: false, timeout }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (d) => (body += d));
      res.on("error", () => resolve(null));
      res.on("end", () => {
        try {
          const j = JSON.parse(body);
          resolve(j.name === "case-room" ? j : null); // some other program may be using the port
        } catch {
          resolve(null);
        }
      });
    });
    const giveUp = setTimeout(() => req.destroy(new Error("timeout")), timeout);
    req.on("close", () => clearTimeout(giveUp));
    req.on("error", () => resolve(null));
  });
}

function openBrowser(url) {
  if (args.has("--no-open")) return;
  try {
    if (process.platform === "win32") spawn("cmd", ["/c", `start "" "${url}"`], { detached: true, stdio: "ignore", windowsVerbatimArguments: true }).unref();
    else if (process.platform === "darwin") spawn("open", [url], { detached: true, stdio: "ignore" }).unref();
    else spawn("xdg-open", [url], { detached: true, stdio: "ignore" }).unref();
  } catch {
    say(yellow(`請自己打開瀏覽器，前往 ${url}`));
  }
}

if (await ping()) {
  say(green("Case Room 已經在執行了，幫你打開網頁。"));
  openBrowser(URL_);
  setTimeout(() => process.exit(0), 600);
} else {
  await main();
}

// ------------------------------------------------------------------ packages
function depsHash() {
  const lock = path.join(ROOT, "package-lock.json");
  const src = fs.existsSync(lock) ? fs.readFileSync(lock) : Buffer.from(JSON.stringify(pkg.dependencies || {}));
  return crypto.createHash("sha1").update(src).digest("hex");
}

async function ensurePackages() {
  const marker = path.join(ROOT, "node_modules", ".case-room-deps");
  const want = depsHash();
  const have = fs.existsSync(marker) ? fs.readFileSync(marker, "utf8").trim() : null;
  const missing = ["@anthropic-ai/sdk", "express", "zod", "marked", "dompurify"].some((d) => !fs.existsSync(path.join(ROOT, "node_modules", d, "package.json")));
  if (!missing && have === want) return;
  say(missing ? "第一次使用，正在安裝需要的套件（約 1 分鐘）⋯" : "正在更新套件⋯");
  const cmd = "npm install --omit=dev --no-audit --no-fund --loglevel=error";
  // npm is a .cmd script on Windows, which needs a shell; pass one fixed command string (no user input).
  const r = process.platform === "win32"
    ? spawnSync(cmd, { cwd: ROOT, stdio: "inherit", shell: true })
    : spawnSync("npm", cmd.split(" ").slice(1), { cwd: ROOT, stdio: "inherit" });
  if (r.status !== 0) await fail("套件安裝失敗。", "請確認網路連線，然後再開一次。若一直失敗，可以在這個資料夾執行 npm install 看看錯誤訊息。");
  fs.writeFileSync(marker, want);
  say(green("套件已就緒"));
}

// ------------------------------------------------------------------ updates
function readSettings() {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT, "data", "settings.json"), "utf8"));
  } catch {
    return {};
  }
}

async function updateIfNeeded() {
  if (args.has("--no-update") || process.env.CASEROOM_NO_UPDATE === "1") return;
  if (readSettings().autoUpdate === false) {
    say(dim("自動更新已關閉（可在網站「設定 → 關於與更新」打開）"));
    return;
  }
  const { checkForUpdate, applyUpdate } = await import(pathToFileURL(path.join(ROOT, "scripts", "updater.mjs")).href);
  process.stdout.write("  檢查更新⋯ ");
  const info = await checkForUpdate({ timeoutMs: 6000 });
  if (!info.ok) {
    console.log(dim(info.reason === "no-repo" ? "未設定更新來源，略過" : "目前連不上更新伺服器，先用現在的版本啟動"));
    return;
  }
  if (!info.available) {
    console.log(green(info.reason === "no-release" ? "尚未發布任何版本" : "已是最新版本"));
    return;
  }
  console.log(yellow(`有新版本 v${info.latest}`));
  if (info.installType === "git") {
    say(dim("這份是用 git 下載的，請在資料夾執行 git pull 更新。這次先用目前版本啟動。"));
    return;
  }
  try {
    const labels = { download: "下載中", extract: "解壓縮", install: "安裝中" };
    const r = await applyUpdate(info, { onProgress: (s) => labels[s] && say(dim(`${labels[s]}⋯`)) });
    pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
    say(green(`已更新到 v${r.version}`));
    await ensurePackages();
  } catch (e) {
    say(yellow(`更新沒有完成（${e.message}），先用目前版本啟動。`));
  }
}

// ------------------------------------------------------------------ server
async function ask(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = await new Promise((r) => {
    rl.question(`  ${question}`, r);
    rl.on("close", () => r(null));
  });
  if (answer === null) process.exit(0); // Ctrl+C: leave, without taking it as an answer
  rl.close();
  return !/^\s*n/i.test(answer);
}

/** The Python backend if it can be made ready, otherwise the Node one. Both serve the same site. */
async function pickBackend() {
  const { preparePython, pythonServerEnv } = await import(pathToFileURL(path.join(ROOT, "scripts", "python-env.mjs")).href);
  const { python, reason } = await preparePython({ say, ask: process.stdin.isTTY ? ask : undefined });
  if (python) return { name: "python", command: python, args: ["-m", "caseroom"], env: pythonServerEnv(), patience: Number(process.env.CASEROOM_START_SECONDS || 90) * 1000 };
  if (reason) say(yellow(`${reason}。這次先用原本的版本，功能一樣可以用。`));
  return nodeBackend();
}

function nodeBackend() {
  return { name: "node", command: process.execPath, args: [path.join(ROOT, "server", "index.js")], env: process.env, patience: 30000 };
}

/** "ready", "exited" or "slow" */
async function watchStart(server, ms) {
  const started = Date.now();
  let told = false;
  while (Date.now() - started < ms) {
    if (server.exitCode !== null || server.signalCode !== null || server.failed) return "exited";
    if (await ping(800)) return "ready";
    if (!told && Date.now() - started > 12000) {
      told = true;
      say(dim("第一次啟動會久一點，請稍等⋯"));
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  return "slow";
}

async function startServer(backend, openAfter) {
  const server = spawn(backend.command, backend.args, { cwd: ROOT, stdio: "inherit", env: { ...backend.env, CASEROOM_SUPERVISED: "1" } });
  child = server;
  let ready = false;
  const exited = new Promise((resolve) => {
    server.on("exit", (code) => resolve(code));
    server.on("error", () => {
      server.failed = true; // blocked or missing: it never ran
      resolve(1);
    });
  });

  watchStart(server, backend.patience).then((state) => {
    ready = state === "ready";
    if (state === "slow" && backend.name === "python") {
      // Handled below, like a failed start. One that is stuck may not listen to a polite request.
      server.kill();
      setTimeout(() => server.kill("SIGKILL"), 5000).unref();
      return;
    }
    if (!openAfter || state === "exited") return;
    if (!ready) return say(yellow(`網站啟動得比較慢，等一下請自己打開 ${URL_}`));
    openBrowser(URL_);
    say(green(args.has("--no-open") ? `網站已啟動：${URL_}` : `已在瀏覽器開啟 ${URL_}`));
    say(dim("使用期間請保持這個視窗開著；關閉視窗就會結束 Case Room。"));
    console.log();
  });

  const code = await exited;
  await new Promise((r) => setTimeout(r, 200)); // Ctrl+C reaches the server and us at the same time
  if (stopping) process.exit(0);
  if (code === RESTART_CODE) {
    say(yellow("正在套用更新並重新啟動⋯"));
    await ensurePackages();
    return startServer(await pickBackend(), false);
  }
  if (code === PORT_BUSY_CODE) {
    await waitForEnter(); // the server has already said what to do
    process.exit(1);
  }
  if (!ready && backend.name === "python") {
    // However it ended, nobody has seen a page yet.
    say(yellow("新版沒有啟動成功。這次先用原本的版本，功能一樣可以用。"));
    return startServer(nodeBackend(), openAfter);
  }
  if (code && code !== 130) {
    say(red("Case Room 意外停止了。"));
    await waitForEnter();
  }
  process.exit(code ?? 0);
}

async function main() {
  await ensurePackages();
  await updateIfNeeded();
  const backend = await pickBackend();
  say("啟動中⋯");
  await startServer(backend, true);
}
