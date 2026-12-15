// Environment check: `npm run check`
// Verifies Node version, dependencies, content files, and Claude API credentials (free Models API call).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let bad = 0;
const ok = (m) => console.log(`  ✔ ${m}`);
const fail = (m) => {
  bad++;
  console.log(`  ✘ ${m}`);
};

console.log("\nCase Room 環境檢查\n");

const [maj, min] = process.versions.node.split(".").map(Number);
if (maj > 20 || (maj === 20 && min >= 12)) ok(`Node.js ${process.versions.node}`);
else fail(`Node.js ${process.versions.node} 太舊，需要 20.12 以上（建議 22 LTS 或更新）`);

for (const dep of ["@anthropic-ai/sdk", "express", "zod", "marked", "dompurify"]) {
  if (fs.existsSync(path.join(root, "node_modules", dep, "package.json"))) ok(`套件 ${dep}`);
  else fail(`缺少套件 ${dep} — 請執行 npm install`);
}

// Optional: without it the launcher uses the Node backend.
const { findUv, pythonPath } = await import(pathToFileURL(path.join(root, "scripts", "python-env.mjs")).href);
if (process.env.CASEROOM_BACKEND === "node" || fs.existsSync(path.join(root, ".caseroom-backend.json"))) console.log("  • 已選擇使用 Node 後端");
else if (fs.existsSync(pythonPath())) ok("Python 後端的環境（.python-env）");
else if (findUv()) console.log("  • Python 後端還沒準備，執行 npm start 時會自動安裝");
else console.log("  • 沒有 uv，會使用 Node 後端（安裝方式見 INSTALL.md）");

const { validateCase } = await import(pathToFileURL(path.join(root, "scripts", "validate-cases.mjs")).href);
let caseCount = 0;
for (const dir of ["data/cases", "data/generated"]) {
  const abs = path.join(root, dir);
  if (!fs.existsSync(abs)) continue;
  for (const f of fs.readdirSync(abs).filter((x) => x.endsWith(".json"))) {
    const errs = validateCase(JSON.parse(fs.readFileSync(path.join(abs, f), "utf8")), f);
    if (errs.length) fail(`案例 ${f}：${errs[0]}`);
    else caseCount++;
  }
}
ok(`案例 ${caseCount} 個通過格式檢查`);

for (const f of ["data/firms.json", "data/drills/market_sizing.json", "data/drills/frameworks.json", "data/drills/synthesis.json", "data/drills/fit_questions.json", "data/playbook/index.json"]) {
  try {
    JSON.parse(fs.readFileSync(path.join(root, f), "utf8"));
    ok(f);
  } catch (e) {
    fail(`${f}：${e.message}`);
  }
}

// Credentials
if (fs.existsSync(path.join(root, ".env"))) process.loadEnvFile(path.join(root, ".env"));
try {
  const { default: Anthropic } = await import("@anthropic-ai/sdk");
  // A referral code goes through the relay named in package.json, the same way the app does it.
  const relay = process.env.CASEROOM_RELAY_URL ?? JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).caseRoom?.relayUrl;
  const code = process.env.CASEROOM_REFERRAL_CODE;
  const client = code && relay ? new Anthropic({ apiKey: code, baseURL: relay }) : new Anthropic();
  const settingsFile = path.join(root, "data", "settings.json");
  const model = (fs.existsSync(settingsFile) && JSON.parse(fs.readFileSync(settingsFile, "utf8")).model) || process.env.CLAUDE_MODEL || "claude-opus-5-5";
  await client.models.retrieve(model);
  ok(`Claude API 已連線${code && relay ? "（使用推薦碼）" : ""}，模型 ${model} 可用`);
} catch (e) {
  console.log(`  • Claude API 尚未連線（${e.message.split("\n")[0]}）— 網站會以「示範模式」運作。`);
  console.log("    設定方式：網頁「設定」貼上金鑰，或在 .env 寫入 ANTHROPIC_API_KEY=…，或執行 ant auth login。");
}

console.log(bad ? `\n有 ${bad} 個問題需要處理。\n` : "\n一切正常。執行 npm start 啟動網站。\n");
process.exitCode = bad ? 1 : 0;
