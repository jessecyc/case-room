// Case Room launcher — what the double-click files run.
//   1. checks Node.js and installs/refreshes packages when needed
//   2. checks GitHub for a new release and installs it (unless turned off)
//   3. starts the server, opens the browser, and restarts the server after an in-app update
// Flags: --no-update  --no-open
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import readline from "node:readline";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = new Set(process.argv.slice(2));
const RESTART_CODE = 75;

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
const URL_ = `http://localhost:${PORT}`;
let pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));

console.log();
say(`${bold("Case Room 個案面試練習室")}  ${dim(`v${pkg.version}`)}`);
say(dim("─".repeat(40)));

// Already running (e.g. double-clicked twice)? Just open it.
async function ping(timeout = 1200) {
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeout);
    const res = await fetch(`http://127.0.0.1:${PORT}/api/version`, { signal: ctrl.signal });
    clearTimeout(t);
    if (!res.ok) return null;
    const j = await res.json();
    return j.name === "case-room" ? j : null;
  } catch {
    return null;
  }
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
async function waitUntilReady(ms = 30000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (await ping(800)) return true;
    await new Promise((r) => setTimeout(r, 300));
  }
  return false;
}

function startServer(openAfter) {
  const child = spawn(process.execPath, [path.join(ROOT, "server", "index.js")], {
    cwd: ROOT,
    stdio: "inherit",
    env: { ...process.env, CASEROOM_SUPERVISED: "1" },
  });
  const forward = (sig) => () => child.kill(sig);
  process.on("SIGINT", forward("SIGINT"));
  process.on("SIGTERM", forward("SIGTERM"));
  child.on("exit", async (code) => {
    if (code === RESTART_CODE) {
      say(yellow("正在套用更新並重新啟動⋯"));
      await ensurePackages();
      startServer(false);
      return;
    }
    if (code && code !== 130) {
      say(red("Case Room 意外停止了。"));
      await waitForEnter();
    }
    process.exit(code ?? 0);
  });
  if (openAfter) {
    waitUntilReady().then((ok) => {
      if (!ok) {
        say(yellow(`網站啟動得比較慢，等一下請自己打開 ${URL_}`));
        return;
      }
      openBrowser(URL_);
      say(green(args.has("--no-open") ? `網站已啟動：${URL_}` : `已在瀏覽器開啟 ${URL_}`));
      say(dim("使用期間請保持這個視窗開著；關閉視窗就會結束 Case Room。"));
      console.log();
    });
  }
}

async function main() {
  await ensurePackages();
  await updateIfNeeded();
  say("啟動中⋯");
  startServer(true);
}
