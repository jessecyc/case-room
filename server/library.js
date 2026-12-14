// Loads cases, firm profiles, drill banks and playbook articles from data/.
import fs from "node:fs";
import path from "node:path";
import { CASES_DIR, GENERATED_DIR, DATA_DIR, DRILLS_DIR, PLAYBOOK_DIR } from "./config.js";
import { validateCase } from "../scripts/validate-cases.mjs";

function readJsonDir(dir, source) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith(".json")) continue;
    const full = path.join(dir, f);
    try {
      const c = JSON.parse(fs.readFileSync(full, "utf8"));
      const errors = validateCase(c, full);
      if (errors.length) {
        console.warn(`[library] skipped ${f}: ${errors.slice(0, 3).join("; ")}`);
        continue;
      }
      c._source = source;
      out.push(c);
    } catch (e) {
      console.warn(`[library] unreadable ${f}: ${e.message}`);
    }
  }
  return out;
}

export function allCases() {
  return [...readJsonDir(CASES_DIR, "library"), ...readJsonDir(GENERATED_DIR, "generated")];
}

export function getCase(id) {
  return allCases().find((c) => c.id === id) || null;
}

export function caseSummary(c) {
  return {
    id: c.id,
    title: c.title,
    summary: c.summary,
    industry: c.industry,
    caseType: c.caseType,
    formats: c.formats,
    difficulty: c.difficulty,
    estimatedMinutes: c.estimatedMinutes,
    firmFit: c.firmFit,
    region: c.region,
    calculatorAllowed: c.calculatorAllowed,
    exhibitCount: c.exhibits.length,
    source: c._source,
    createdAt: c.createdAt || null,
  };
}

export function saveGeneratedCase(c) {
  const file = path.join(GENERATED_DIR, `${c.id}.json`);
  fs.writeFileSync(file, JSON.stringify(c, null, 2));
  return file;
}

export function deleteGeneratedCase(id) {
  const file = path.join(GENERATED_DIR, `${id.replace(/[^a-z0-9-]/g, "")}.json`);
  if (fs.existsSync(file)) fs.unlinkSync(file);
}

let firmsCache = null;
export function firms() {
  if (!firmsCache) {
    firmsCache = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "firms.json"), "utf8"));
  }
  return firmsCache;
}
export function getFirm(id) {
  return firms().find((f) => f.id === id) || firms()[0];
}

export function drillBank(name) {
  const file = path.join(DRILLS_DIR, `${name}.json`);
  if (!fs.existsSync(file)) return [];
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return [];
  }
}

/**
 * A market-sizing question from the drill bank, in the shape the interview engine expects of a case:
 * the question is the prompt, and the reference approach is the interviewer's private guide.
 */
export function sizingCase(item) {
  return {
    id: item.id,
    kind: "sizing",
    title: { zh: item.question.zh, en: item.question.en },
    caseType: "market_sizing",
    difficulty: item.difficulty,
    prompt: item.question.en,
    promptZh: item.question.zh,
    approach: item.approach,
    keyAssumptions: item.keyAssumptions,
    referenceEstimate: item.referenceEstimate,
    sanityCheck: item.sanityCheck,
    exhibits: [],
    calculatorAllowed: false,
  };
}

export function playbookIndex() {
  const file = path.join(PLAYBOOK_DIR, "index.json");
  if (!fs.existsSync(file)) return [];
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

export function playbookArticle(slug) {
  const safe = String(slug).replace(/[^a-z0-9-]/g, "");
  const file = path.join(PLAYBOOK_DIR, `${safe}.md`);
  if (!fs.existsSync(file)) return null;
  return fs.readFileSync(file, "utf8");
}
