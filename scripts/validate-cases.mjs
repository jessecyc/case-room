// Validates every case file in data/cases (and data/generated) against docs/CASE_SCHEMA.md.
// Usage: node scripts/validate-cases.mjs [file ...]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const CASE_TYPES = [
  "profitability", "market_entry", "growth", "pricing", "mna", "new_product", "cost_reduction",
  "operations", "market_sizing", "competitive_response", "private_equity", "turnaround",
  "public_sector", "metrics_root_cause", "data_analysis", "digital_transformation", "sustainability",
];
export const FORMATS = ["interviewer_led", "candidate_led", "written", "group"];
export const FIRM_IDS = [
  "mckinsey", "bcg", "bain", "oliver_wyman", "kearney", "lek", "roland_berger", "strategyand",
  "ey_parthenon", "accenture", "deloitte", "pwc", "kpmg", "ey", "mastercard", "zs",
  "inhouse_tech", "inhouse_corporate", "simon_kucher", "adl",
];
const KINDS = ["bar", "groupedBar", "stackedBar", "line", "pie", "waterfall", "table"];
const Q_TYPES = ["structure", "exhibit", "math", "brainstorm", "judgment", "synthesis"];

export function validateCase(c, fileName = "") {
  const errors = [];
  const err = (m) => errors.push(m);
  const isStr = (v) => typeof v === "string" && v.trim().length > 0;
  const isArr = (v) => Array.isArray(v);

  if (!c || typeof c !== "object") return ["not an object"];
  if (!isStr(c.id) || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(c.id)) err("id must be kebab-case");
  if (fileName && c.id && path.basename(fileName, ".json") !== c.id) err(`id "${c.id}" must equal file name`);
  for (const k of ["title", "summary"]) {
    if (!c[k] || !isStr(c[k].zh) || !isStr(c[k].en)) err(`${k} needs zh and en`);
  }
  if (!isStr(c.industry)) err("industry missing");
  if (!CASE_TYPES.includes(c.caseType)) err(`caseType invalid: ${c.caseType}`);
  if (!isArr(c.formats) || !c.formats.length || c.formats.some((f) => !FORMATS.includes(f))) err("formats invalid");
  if (![1, 2, 3].includes(c.difficulty)) err("difficulty must be 1|2|3");
  if (typeof c.estimatedMinutes !== "number") err("estimatedMinutes must be a number");
  if (!isArr(c.firmFit) || c.firmFit.some((f) => !FIRM_IDS.includes(f))) err(`firmFit invalid: ${JSON.stringify(c.firmFit)}`);
  if (!isStr(c.region)) err("region missing");
  if (typeof c.calculatorAllowed !== "boolean") err("calculatorAllowed must be boolean");
  for (const k of ["prompt", "promptZh", "objective"]) if (!isStr(c[k])) err(`${k} missing`);
  const checkPairs = (k, a, b, min) => {
    if (!isArr(c[k]) || c[k].length < min) return err(`${k} needs at least ${min} items`);
    c[k].forEach((x, i) => { if (!isStr(x?.[a]) || !isStr(x?.[b])) err(`${k}[${i}] needs ${a} and ${b}`); });
  };
  checkPairs("clarifications", "topic", "answer", 3);
  checkPairs("facts", "topic", "detail", 4);

  const sg = c.structureGuide;
  if (!sg || !isArr(sg.goodStructure) || !isArr(sg.keyHypotheses) || !isArr(sg.redFlags)) err("structureGuide incomplete");

  const exIds = new Set();
  if (!isArr(c.exhibits) || c.exhibits.length < 1) err("exhibits needs at least 1");
  (c.exhibits || []).forEach((e, i) => {
    const p = `exhibits[${i}]`;
    if (!isStr(e.id)) err(`${p}.id missing`);
    if (exIds.has(e.id)) err(`${p}.id duplicate ${e.id}`);
    exIds.add(e.id);
    if (!isStr(e.title)) err(`${p}.title missing`);
    if (!KINDS.includes(e.kind)) err(`${p}.kind invalid: ${e.kind}`);
    if (e.kind === "table") {
      if (!e.table || !isArr(e.table.columns) || !isArr(e.table.rows)) err(`${p} table needs table.columns and table.rows`);
      else e.table.rows.forEach((r, j) => {
        if (!isArr(r) || r.length !== e.table.columns.length) err(`${p}.table.rows[${j}] length != columns`);
      });
    } else {
      if (!isArr(e.categories) || !e.categories.length) err(`${p}.categories missing`);
      if (!isArr(e.series) || !e.series.length) err(`${p}.series missing`);
      (e.series || []).forEach((s, j) => {
        if (!isStr(s.name)) err(`${p}.series[${j}].name missing`);
        if (!isArr(s.values) || s.values.length !== (e.categories || []).length) err(`${p}.series[${j}].values length != categories`);
        else if (s.values.some((v) => typeof v !== "number" || Number.isNaN(v))) err(`${p}.series[${j}].values must be numbers`);
      });
      if (["bar", "pie", "waterfall"].includes(e.kind) && (e.series || []).length !== 1) err(`${p} ${e.kind} needs exactly 1 series`);
      if (["groupedBar", "line"].includes(e.kind) && (e.series || []).length > 4) err(`${p} ${e.kind} max 4 series`);
      if (e.kind === "stackedBar" && ((e.series || []).length < 2 || e.series.length > 6)) err(`${p} stackedBar needs 2-6 series`);
      if (e.kind === "waterfall" && e.totals && !isArr(e.totals)) err(`${p}.totals must be an array`);
    }
  });

  if (!isArr(c.questions) || c.questions.length < 3) err("questions needs at least 3");
  const qTypes = new Set();
  (c.questions || []).forEach((q, i) => {
    const p = `questions[${i}]`;
    if (!isStr(q.id)) err(`${p}.id missing`);
    if (!Q_TYPES.includes(q.type)) err(`${p}.type invalid: ${q.type}`);
    qTypes.add(q.type);
    if (!isStr(q.ask)) err(`${p}.ask missing`);
    if (q.exhibitId != null && !exIds.has(q.exhibitId)) err(`${p}.exhibitId ${q.exhibitId} not found`);
    if (!isStr(q.expectedAnswer)) err(`${p}.expectedAnswer missing`);
    if (!isStr(q.insight)) err(`${p}.insight missing`);
    if (!isArr(q.goodAnswerSignals)) err(`${p}.goodAnswerSignals must be array`);
    if (!isArr(q.followUps)) err(`${p}.followUps must be array`);
  });
  if (c.caseType !== "market_sizing") {
    for (const t of ["structure", "math", "synthesis"]) if (!qTypes.has(t)) err(`questions should include a ${t} question`);
  }

  const r = c.recommendation;
  if (!r || !isStr(r.answer) || !isArr(r.reasons) || !isArr(r.risks) || !isArr(r.nextSteps)) err("recommendation incomplete");
  if (!isArr(c.commonMistakes) || c.commonMistakes.length < 2) err("commonMistakes needs items");
  if (!isArr(c.interviewerNotes) || c.interviewerNotes.length < 2) err("interviewerNotes needs items");

  const fmts = c.formats || [];
  if (fmts.includes("written")) {
    const w = c.writtenCase;
    if (!w || typeof w.prepMinutes !== "number" || !isStr(w.background) || !isStr(w.deliverable) || !isArr(w.exhibitIds) || !isArr(w.partnerQuestions)) err("writtenCase incomplete");
    else w.exhibitIds.forEach((id) => { if (!exIds.has(id)) err(`writtenCase.exhibitIds ${id} not found`); });
  }
  if (fmts.includes("group")) {
    const g = c.groupCase;
    if (!g || typeof g.readMinutes !== "number" || typeof g.discussionMinutes !== "number" || !isStr(g.brief) || !isStr(g.task) || !isArr(g.teammates) || g.teammates.length < 2 || !isArr(g.exhibitIds)) err("groupCase incomplete");
    else g.exhibitIds.forEach((id) => { if (!exIds.has(id)) err(`groupCase.exhibitIds ${id} not found`); });
  }
  return errors;
}

function main() {
  const args = process.argv.slice(2);
  let files = args;
  if (!files.length) {
    files = [];
    for (const dir of ["data/cases", "data/generated"]) {
      const abs = path.join(root, dir);
      if (fs.existsSync(abs)) for (const f of fs.readdirSync(abs)) if (f.endsWith(".json")) files.push(path.join(abs, f));
    }
  }
  let bad = 0;
  for (const f of files) {
    let data;
    try {
      data = JSON.parse(fs.readFileSync(f, "utf8"));
    } catch (e) {
      console.log(`FAIL ${path.basename(f)}: invalid JSON - ${e.message}`);
      bad++;
      continue;
    }
    const errors = validateCase(data, f);
    if (errors.length) {
      bad++;
      console.log(`FAIL ${path.basename(f)}`);
      for (const e of errors) console.log(`   - ${e}`);
    } else {
      console.log(`ok   ${path.basename(f)}`);
    }
  }
  console.log(`\n${files.length - bad}/${files.length} case files valid`);
  process.exitCode = bad ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
