// Prompts for the coach (hints), drill grader and AI case generator.
import { z } from "zod";
import { CASE_TYPES, FIRM_IDS } from "../../scripts/validate-cases.mjs";
import { transcriptText } from "./evaluator.js";

// ---------------------------------------------------------------- coach (practice-mode hint)
export function buildCoachSystem() {
  return `You are a case-interview coach sitting silently next to a candidate during a live mock interview. The candidate pressed "hint". Give ONE short hint (max 2 sentences, in Traditional Chinese as used in Taiwan) that unblocks their thinking at this exact moment without giving away the answer, the insight or the numbers. Prefer process hints (e.g., "先確認客戶的目標是什麼", "試著把營收拆成價格 × 數量，並按通路切開", "算之前先講你的算式", "先給結論再給三個理由"). If they are doing fine, say what to do next to stand out. Output only the hint text, no preamble.`;
}

export function buildCoachUser(session) {
  return `Case guide (confidential, for your judgment only):
${session.case ? JSON.stringify(session.case) : "(fit interview)"}

Interview format: ${session.config.format}; current stage: ${session.stage}

Transcript so far:
${transcriptText(session).slice(-12000)}

Candidate's notepad:
${(session.pad?.notes || "").slice(0, 3000) || "(empty)"}

Give the hint now.`;
}

// ---------------------------------------------------------------- drill grader
export const DrillGradeSchema = z.object({
  score: z.number().describe("1–5, may use .5"),
  verdict: z.string().describe("One-line verdict in Traditional Chinese"),
  strengths: z.array(z.string()),
  improvements: z.array(z.string()).describe("Specific, actionable, most important first"),
  modelAnswer: z.string().describe("A model answer for this drill, written as the candidate should have said/written it (in the answer language). Plain text; use line breaks and '- ' bullets where useful."),
  nextTip: z.string().describe("One habit to practise next time, in Traditional Chinese"),
});

const DRILL_RUBRICS = {
  frameworks: "Grade the case structure: answers the client's actual question; 3–4 MECE buckets with 2–3 case-specific sub-questions each; tailored to this client and industry (not a recited framework name); prioritised with a starting point and hypothesis; uses the client's language. Compare with the reference structure but accept other valid structures.",
  synthesis: "Grade the final recommendation: answer first and decisive; 2–3 non-overlapping reasons each backed by a number from the findings; risks; next steps; no recap of the process; under ~60–90 seconds spoken; top-down language.",
  market_sizing: "Grade the market-sizing approach: clarifies the unit; logical top-down or bottom-up driver tree; sensible segmentation where behaviour differs; reasonable, stated assumptions with rationale; arithmetic correctness; sanity check / triangulation; final number within a reasonable range of the reference (order of magnitude matters more than precision); states the so-what.",
  charts: "Grade the exhibit interpretation: orients (title, axes, units); identifies the key trend/outlier and the most important insight first; does any needed calculation correctly; gives the so-what for the client; proposes a next step. Penalise misreading units or describing every number without insight.",
  fit_stories: "Grade the behavioural story like a McKinsey PEI / BCG / Bain fit interviewer: clear situation and stakes; what the candidate PERSONALLY did and said (not 'we'); obstacles and how they were overcome; concrete measurable result; reflection and learning; concise (2–3 min spoken). Name which competency it best evidences (personal impact, entrepreneurial drive, inclusive leadership, courageous change) and what follow-up questions a real interviewer would drill into.",
};

export function buildDrillSystem(kind) {
  return `You are a demanding but constructive case-interview coach grading one practice drill for a Taiwanese candidate preparing for consulting / strategy interviews.
${DRILL_RUBRICS[kind] || DRILL_RUBRICS.frameworks}
Score anchors: 1 clearly below bar, 2 below bar, 3 borderline, 4 at MBB bar, 5 outstanding. Do not inflate.
Write feedback in Traditional Chinese (Taiwan), concise and specific, keeping consulting terms in English where natural. Address the candidate directly as 你; never assume gender. Quote the candidate's own words when pointing out issues. The modelAnswer uses the language the candidate answered in.`;
}

export function buildDrillUser({ kind, prompt, reference, answer }) {
  return `# Drill type
${kind}

# The question / prompt given to the candidate
${prompt}

# Reference material for the grader (the candidate did not see this)
${reference ? (typeof reference === "string" ? reference : JSON.stringify(reference, null, 1)) : "(none)"}

# Candidate's answer
${answer}`;
}

// ---------------------------------------------------------------- case generator
const Pair = (k1, k2) => z.object({ [k1]: z.string(), [k2]: z.string() });

export const GeneratedCaseSchema = z.object({
  id: z.string().describe("kebab-case id, unique, descriptive, e.g. 'taiwan-gym-chain-pricing'"),
  title: z.object({ zh: z.string(), en: z.string() }),
  summary: z.object({ zh: z.string(), en: z.string() }),
  industry: z.string(),
  caseType: z.enum(CASE_TYPES),
  formats: z.array(z.enum(["interviewer_led", "candidate_led", "written", "group"])),
  difficulty: z.number().describe("1, 2 or 3"),
  estimatedMinutes: z.number(),
  firmFit: z.array(z.enum(FIRM_IDS)),
  region: z.string(),
  calculatorAllowed: z.boolean(),
  prompt: z.string(),
  promptZh: z.string(),
  objective: z.string(),
  clarifications: z.array(Pair("topic", "answer")),
  facts: z.array(Pair("topic", "detail")),
  structureGuide: z.object({
    goodStructure: z.array(z.string()),
    keyHypotheses: z.array(z.string()),
    redFlags: z.array(z.string()),
  }),
  questions: z.array(
    z.object({
      id: z.string(),
      type: z.enum(["structure", "exhibit", "math", "brainstorm", "judgment", "synthesis"]),
      ask: z.string(),
      exhibitId: z.string().describe("exhibit id, or empty string if none"),
      dataToGive: z.string().describe("data given verbally with this question, or empty string"),
      expectedAnswer: z.string(),
      calculation: z.string().describe("step-by-step math with the result, or empty string"),
      insight: z.string(),
      goodAnswerSignals: z.array(z.string()),
      followUps: z.array(z.string()),
    }),
  ),
  exhibits: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      kind: z.enum(["bar", "groupedBar", "stackedBar", "line", "pie", "waterfall", "table"]),
      unit: z.string().describe("unit, or empty string"),
      categories: z.array(z.string()),
      series: z.array(z.object({ name: z.string(), values: z.array(z.number()) })),
      horizontal: z.boolean(),
      totals: z.array(z.number()).describe("waterfall only: indices of subtotal bars; empty array otherwise"),
      table: z.object({ columns: z.array(z.string()), rows: z.array(z.array(z.string())) }).nullable(),
      source: z.string().describe("source line, or empty string"),
      note: z.string().describe("footnote, or empty string"),
    }),
  ),
  recommendation: z.object({
    answer: z.string(),
    reasons: z.array(z.string()),
    risks: z.array(z.string()),
    nextSteps: z.array(z.string()),
  }),
  commonMistakes: z.array(z.string()),
  interviewerNotes: z.array(z.string()),
  writtenCase: z
    .object({
      prepMinutes: z.number(),
      background: z.string(),
      exhibitIds: z.array(z.string()),
      deliverable: z.string(),
      partnerQuestions: z.array(z.string()),
    })
    .nullable(),
  groupCase: z
    .object({
      readMinutes: z.number(),
      discussionMinutes: z.number(),
      brief: z.string(),
      exhibitIds: z.array(z.string()),
      task: z.string(),
      teammates: z.array(z.object({ name: z.string(), style: z.string(), privateInfo: z.string().describe("info only this teammate holds, or empty string") })),
      assessorFocus: z.array(z.string()),
    })
    .nullable(),
});

export function buildGeneratorSystem(schemaDoc, exampleCase) {
  return `You are a senior consultant who writes case-interview casebooks (like the Wharton, Kellogg and Tuck consulting club casebooks) and trains interviewers. You write complete interviewer guides that an AI interviewer will use to run a realistic live case.

Follow this schema documentation exactly:
<schema_doc>
${schemaDoc}
</schema_doc>

Here is an example of a complete, high-quality case file in this format:
<example_case>
${JSON.stringify(exampleCase, null, 1)}
</example_case>

Quality bar:
- The prompt sounds like a real interviewer reading a case aloud (client, situation, complication, question). promptZh is natural Traditional Chinese (Taiwan), keeping English business terms Taiwanese consultants use.
- A genuine, non-obvious insight that the candidate can only reach through the exhibits and math. Avoid generic answers.
- All numbers are realistic and mutually consistent across facts, exhibits, calculations and the recommendation. Double-check every calculation. Use mental-math-friendly numbers unless calculatorAllowed is true.
- Exhibit titles are neutral (describe the data, not the insight). Use the exhibit kinds and value rules exactly as documented; for tables, put every cell as a string.
- Questions follow the casebook flow: structure → exhibit/data → math → brainstorm → (judgment) → synthesis, each with concrete followUps for pushback.
- Fictional client companies only.
- writtenCase must be non-null if and only if formats includes "written"; groupCase must be non-null if and only if formats includes "group".

Output format: reply with ONE JSON object only — the complete case file, same keys and types as the example (plus "version": 1). No prose before or after it, no markdown code fences. Use null (not an empty string) for absent optional values such as exhibitId, dataToGive, calculation, unit, source, note, privateInfo, table, writtenCase and groupCase.`;
}

export function buildGeneratorUser(req) {
  const parts = [
    `Write one new case.`,
    req.caseType ? `Case type: ${req.caseType}` : `Case type: your choice`,
    req.industry ? `Industry / topic: ${req.industry}` : null,
    req.region ? `Region: ${req.region}` : `Region: Taiwan or Asia preferred`,
    `Difficulty: ${req.difficulty || 2}`,
    `Formats to support: ${(req.formats || ["candidate_led", "interviewer_led"]).join(", ")}`,
    req.firmId ? `Make it typical of this firm style: ${req.firmId}` : null,
    req.calculatorAllowed ? `Data-heavy case: calculatorAllowed = true, include at least one table exhibit.` : null,
    req.notes ? `Extra requests from the candidate: ${req.notes}` : null,
  ];
  return parts.filter(Boolean).join("\n");
}

// Convert generated output (table cells may be strings, blanks may be "") to the library format.
// (GeneratedCaseSchema above documents the shape; it is not sent as a strict schema because the
// compiled grammar would exceed the API's size limit.)
export function normalizeGeneratedCase(g) {
  const c = { ...g, version: 1 };
  c.difficulty = [1, 2, 3].includes(Math.round(c.difficulty)) ? Math.round(c.difficulty) : 2;
  const blank = (v) => (v == null || String(v).trim() === "" ? null : v);
  c.questions = (c.questions || []).map((q) => ({ ...q, exhibitId: blank(q.exhibitId), dataToGive: blank(q.dataToGive), calculation: blank(q.calculation) }));
  if (c.groupCase?.teammates) c.groupCase.teammates = c.groupCase.teammates.map((t) => ({ ...t, privateInfo: blank(t.privateInfo) }));
  c.exhibits = (c.exhibits || []).map((e) => {
    const out = { ...e, unit: blank(e.unit), source: blank(e.source), note: blank(e.note) };
    if (!Array.isArray(out.totals) || !out.totals.length || out.kind !== "waterfall") delete out.totals;
    if (out.kind === "table" && out.table) {
      out.table = {
        columns: out.table.columns,
        rows: out.table.rows.map((r) => r.map((cell) => {
          const n = Number(String(cell).replace(/,/g, ""));
          return cell !== "" && !Number.isNaN(n) && /^[\d,.\-]+$/.test(String(cell).trim()) ? n : cell;
        })),
      };
    }
    return out;
  });
  if (!Array.isArray(c.formats)) c.formats = ["candidate_led", "interviewer_led"];
  if (!c.formats.includes("written")) c.writtenCase = null;
  if (!c.formats.includes("group")) c.groupCase = null;
  return c;
}
