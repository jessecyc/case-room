// AI case generation and drill grading.
import fs from "node:fs";
import path from "node:path";
import { ROOT, getSettings } from "./config.js";
import { structuredCall, jsonCall, isApiReady, friendlyError } from "./claude.js";
import { allCases, getCase, saveGeneratedCase, drillBank } from "./library.js";
import { validateCase } from "../scripts/validate-cases.mjs";
import {
  buildGeneratorSystem, buildGeneratorUser, normalizeGeneratedCase,
  DrillGradeSchema, buildDrillSystem, buildDrillUser,
} from "./prompts/support.js";

function repairPrompt(req, errors, previous) {
  return `${buildGeneratorUser(req)}\n\nYour previous attempt had these schema problems; write the whole case again and fix them:\n- ${errors.join("\n- ")}\n\nPrevious attempt:\n${JSON.stringify(previous)}`;
}

export async function generateCase(req, onProgress) {
  if (!isApiReady()) throw new Error("AI 產生案例需要 Claude API。請先到「設定」貼上 API 金鑰並測試連線。");
  const schemaDoc = fs.readFileSync(path.join(ROOT, "docs", "CASE_SCHEMA.md"), "utf8");
  const example = getCase("regional-bank-branch-network") || getCase("coffee-chain-profitability") || allCases()[0];
  if (!example) throw new Error("題庫中沒有範例案例可供參考。");
  const { _source, ...exampleClean } = example;
  const system = buildGeneratorSystem(schemaDoc, exampleClean);
  const effort = getSettings().generatorEffort;
  let user = buildGeneratorUser(req);
  let lastErrors = [];
  for (let attempt = 0; attempt < 2; attempt++) {
    onProgress?.({ stage: attempt === 0 ? "writing" : "repairing", chars: 0 });
    let r;
    try {
      // A strict schema for a whole case compiles to a grammar the API rejects as too large,
      // so the case is requested as plain JSON and checked with the case validator instead.
      r = await jsonCall({ system, user, effort, maxTokens: 64000, onProgress: (p) => onProgress?.({ stage: attempt === 0 ? "writing" : "repairing", ...p }) });
    } catch (e) {
      if (attempt === 0 && /JSON/.test(e.message)) {
        lastErrors = [e.message];
        continue;
      }
      throw new Error(friendlyError(e));
    }
    let c;
    try {
      c = normalizeGeneratedCase(r.data);
    } catch (e) {
      // a field of the wrong type (e.g. text where a list belongs): ask for a repair like any other problem
      lastErrors = [e.message];
      user = repairPrompt(req, lastErrors, r.data);
      continue;
    }
    // unique id
    const existing = new Set(allCases().map((x) => x.id));
    let id = String(c.id || "generated-case").toLowerCase().replace(/[^a-z0-9-]/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "") || "generated-case";
    let n = 2;
    const baseId = id;
    while (existing.has(id)) id = `${baseId}-${n++}`;
    c.id = id;
    c.createdAt = new Date().toISOString();
    const errors = validateCase(c);
    if (!errors.length) {
      saveGeneratedCase(c);
      return c;
    }
    lastErrors = errors;
    user = repairPrompt(req, errors, r.data);
  }
  throw new Error(`AI 產生的案例未通過格式檢查：${lastErrors.slice(0, 3).join("；")}`);
}

// Reference material for each drill item (what the grader sees).
export function drillReference(kind, itemId) {
  if (kind === "charts") {
    const [caseId, exId] = String(itemId || "").split("::");
    const c = getCase(caseId);
    const q = c?.questions.find((x) => x.exhibitId === exId);
    const ex = c?.exhibits.find((e) => e.id === exId);
    if (!c || !ex) return null;
    return { caseContext: c.prompt, exhibit: ex, question: q?.ask || null, expectedAnswer: q?.expectedAnswer || null, insight: q?.insight || null, calculation: q?.calculation || null };
  }
  const bank = drillBank(kind);
  return bank.find((x) => x.id === itemId) || null;
}

export async function gradeDrill({ kind, itemId, prompt, answer }) {
  if (!answer || !String(answer).trim()) throw new Error("請先寫下你的答案。");
  const reference = drillReference(kind, itemId);
  if (!isApiReady()) {
    return { demo: true, reference };
  }
  try {
    const r = await structuredCall({
      system: buildDrillSystem(kind),
      user: buildDrillUser({ kind, prompt, reference, answer: String(answer).slice(0, 12000) }),
      schema: DrillGradeSchema,
      effort: getSettings().drillEffort,
      maxTokens: 16000,
    });
    return { demo: false, grade: r.data, reference };
  } catch (e) {
    throw new Error(friendlyError(e));
  }
}

// Exhibit-reading drills built from the case library.
export function chartDrills() {
  const out = [];
  for (const c of allCases()) {
    for (const ex of c.exhibits) {
      const q = c.questions.find((x) => x.exhibitId === ex.id);
      out.push({
        id: `${c.id}::${ex.id}`,
        caseTitle: c.title,
        context: { zh: c.summary.zh, en: c.summary.en },
        question: q?.ask || "What are the key takeaways from this exhibit for the client?",
        exhibit: ex,
      });
    }
  }
  return out;
}
