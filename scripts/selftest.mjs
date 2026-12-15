// Self-test used by `npm test` and CI: syntax-checks every script, validates case files and
// JSON content, and scans the files git would publish for anything that looks like a secret.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let failures = 0;
const fail = (m) => {
  failures++;
  console.log(`  ✘ ${m}`);
};

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (["node_modules", ".git", "sessions", "generated", ".venv", ".python-env", "runs", "__pycache__"].includes(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}
const files = walk(root);

// 1. syntax
const scripts = files.filter((f) => /\.(m?js)$/.test(f));
for (const f of scripts) {
  try {
    execFileSync(process.execPath, ["--check", f], { stdio: "pipe" });
  } catch (e) {
    fail(`syntax: ${path.relative(root, f)}\n${String(e.stderr || e.message).split("\n").slice(0, 4).join("\n")}`);
  }
}
console.log(`  ✔ syntax checked ${scripts.length} scripts`);

// 2. content
const { validateCase } = await import(pathToFileURL(path.join(root, "scripts", "validate-cases.mjs")).href);
const caseDir = path.join(root, "data", "cases");
let cases = 0;
for (const f of fs.readdirSync(caseDir).filter((x) => x.endsWith(".json"))) {
  const errs = validateCase(JSON.parse(fs.readFileSync(path.join(caseDir, f), "utf8")), f);
  if (errs.length) fail(`case ${f}: ${errs.join("; ")}`);
  else cases++;
}
console.log(`  ✔ ${cases} case files valid`);
for (const f of files.filter((x) => x.endsWith(".json") && !x.endsWith("package-lock.json"))) {
  try {
    JSON.parse(fs.readFileSync(f, "utf8"));
  } catch (e) {
    fail(`invalid JSON: ${path.relative(root, f)} (${e.message})`);
  }
}
const index = JSON.parse(fs.readFileSync(path.join(root, "data", "playbook", "index.json"), "utf8"));
for (const a of index) if (!fs.existsSync(path.join(root, "data", "playbook", `${a.slug}.md`))) fail(`playbook article missing: ${a.slug}.md`);
console.log(`  ✔ JSON content and ${index.length} playbook articles`);

// The market-sizing bank feeds both the written drill and the estimation interview.
const sizing = JSON.parse(fs.readFileSync(path.join(root, "data", "drills", "market_sizing.json"), "utf8"));
const sizingIds = new Set();
for (const q of sizing) {
  const where = `market_sizing ${q.id || "(no id)"}`;
  if (!/^ms-[a-z0-9-]+$/.test(q.id || "")) fail(`${where}: id must be kebab-case starting with ms-`);
  if (sizingIds.has(q.id)) fail(`${where}: duplicate id`);
  sizingIds.add(q.id);
  if (!q.question?.zh || !q.question?.en) fail(`${where}: question needs zh and en`);
  if (![1, 2, 3].includes(q.difficulty)) fail(`${where}: difficulty must be 1, 2 or 3`);
  if (!Array.isArray(q.approach) || q.approach.length < 3 || !q.approach.every((x) => typeof x === "string" && x)) fail(`${where}: approach needs 3+ steps`);
  if (!Array.isArray(q.keyAssumptions) || !q.keyAssumptions.length) fail(`${where}: keyAssumptions missing`);
  for (const k of ["referenceEstimate", "sanityCheck"]) if (typeof q[k] !== "string" || !q[k]) fail(`${where}: ${k} missing`);
}
console.log(`  ✔ ${sizing.length} market-sizing questions`);

// 3. the referral relay (relay/worker.js) has its own tests
try {
  execFileSync(process.execPath, ["--test", path.join(root, "relay", "worker.test.mjs")], { stdio: "pipe" });
  console.log("  ✔ referral relay tests");
} catch (e) {
  fail(`referral relay tests\n${String(e.stdout || e.message).split("\n").filter((l) => /✖|not ok|Error/.test(l)).slice(0, 8).join("\n")}`);
}

// 4. secrets in files that would be published (respects .gitignore when git is available)
let publishable = files.map((f) => path.relative(root, f).replace(/\\/g, "/"));
try {
  const out = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], { cwd: root, stdio: ["ignore", "pipe", "ignore"] }).toString();
  publishable = out.split("\n").filter(Boolean);
} catch {
  publishable = publishable.filter((f) => !/^\.env($|\.)/.test(f) || f === ".env.example");
}
const SECRET = /sk-ant-[A-Za-z0-9_-]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY-----/;
for (const rel of publishable) {
  if (/^\.env($|\.)/.test(rel) && rel !== ".env.example") fail(`${rel} would be published — it must stay in .gitignore`);
  const abs = path.join(root, rel);
  if (!fs.existsSync(abs) || fs.statSync(abs).size > 2_000_000) continue;
  if (SECRET.test(fs.readFileSync(abs, "utf8"))) fail(`possible secret in ${rel}`);
}
console.log(`  ✔ secret scan of ${publishable.length} publishable files`);

console.log(failures ? `\n${failures} problem(s) found.\n` : "\nAll checks passed.\n");
process.exitCode = failures ? 1 : 0;
