// Post-interview evaluation: rubric, schema and transcript formatting.
import { z } from "zod";

export const DIMENSIONS = {
  case: [
    { key: "structuring", name: "架構與拆解 Structuring", desc: "MECE, tailored (not memorised) issue tree; clear hypothesis; prioritisation; adapts structure when new data arrives." },
    { key: "problem_solving", name: "問題解決與洞察 Problem solving", desc: "Drives toward the answer, asks for the right data, interprets exhibits correctly, finds the key insight, links each finding to 'so what' for the client." },
    { key: "quantitative", name: "數量分析 Quantitative", desc: "Sets up the math before computing, accuracy, speed, units, rounding sensibly, sanity checks, interprets the number." },
    { key: "business_judgment", name: "商業判斷與創意 Business judgment", desc: "Commercial intuition, realistic and creative ideas organised in buckets, considers risks, implementation and stakeholders." },
    { key: "communication", name: "溝通與總結 Communication & synthesis", desc: "Top-down, concise, signposting, checks in with the interviewer, answer-first recommendation with reasons, risks and next steps; composure under pushback." },
  ],
  fit: [
    { key: "story_structure", name: "故事結構 Story structure", desc: "Clear context-action-result, right level of detail, gets to the point." },
    { key: "personal_impact", name: "個人影響力 Personal impact", desc: "What the candidate personally did and changed; ownership; measurable results." },
    { key: "leadership", name: "領導與協作 Leadership & collaboration", desc: "Influencing others, inclusive leadership, handling conflict, bringing people along." },
    { key: "drive_resilience", name: "企圖心與韌性 Drive & resilience", desc: "Entrepreneurial drive, handling setbacks, courage to change the status quo." },
    { key: "self_awareness", name: "自我覺察 Self-awareness", desc: "Reflection, learning, honest about mistakes." },
    { key: "motivation", name: "動機與契合 Motivation & fit", desc: "Convincing, specific reasons for consulting / this firm / this role." },
  ],
  written: [
    { key: "insight_storyline", name: "洞察與故事線 Insight & storyline", desc: "Answer-first storyline, the right insight from the pack, logical flow across slides." },
    { key: "slide_quality", name: "投影片品質 Slide quality", desc: "Action titles that state the so-what, one message per slide, evidence supports the title, readable." },
    { key: "quantitative", name: "數量分析 Quantitative", desc: "Correct calculations from the pack, numbers tie out, sensible assumptions." },
    { key: "business_judgment", name: "商業判斷 Business judgment", desc: "Practical recommendation, risks, implementation, prioritisation." },
    { key: "qa_handling", name: "臨場應答 Q&A handling", desc: "Defends with data, concedes gracefully, thinks on feet under partner pushback, concise." },
  ],
  group: [
    { key: "contribution", name: "內容貢獻 Quality of contribution", desc: "Brings structure, data and insight; correct numbers; moves the discussion forward." },
    { key: "collaboration", name: "協作與傾聽 Collaboration & listening", desc: "Builds on others, invites quiet members, acknowledges good ideas, handles disagreement constructively." },
    { key: "leadership", name: "引導與領導 Facilitation & leadership", desc: "Proposes a process, manages time, summarises, drives to a decision — without dominating." },
    { key: "analysis", name: "分析能力 Analysis", desc: "Prioritisation, uses the exhibits and teammates' private info, spots teammates' errors." },
    { key: "communication", name: "表達與簡報 Communication", desc: "Concise, clear, persuasive; quality of the group presentation and answers to the assessor." },
  ],
};

DIMENSIONS.market_sizing = [
  { key: "scoping", name: "釐清範圍 Scoping", desc: "Pins down exactly what is being sized (geography, period, what counts) and the unit before starting." },
  { key: "structure", name: "拆解邏輯 Structure", desc: "A clear, MECE driver tree (top-down or bottom-up), segmented where behaviour really differs, laid out before computing." },
  { key: "assumptions", name: "假設品質 Assumptions", desc: "Realistic, stated and justified assumptions anchored on known facts; defends them with reasoning or updates them for a good reason when challenged." },
  { key: "quantitative", name: "數量分析 Quantitative", desc: "Correct, tidy arithmetic with sensible rounding and units. Judge the logic more than the final number: within about 2x of the reference estimate is fine if the assumptions are sound; an order of magnitude off is not." },
  { key: "sanity_check", name: "驗證與意涵 Sanity check", desc: "Checks the answer with a second method or a benchmark, and says what the number means for the client or which assumption matters most." },
  { key: "communication", name: "溝通 Communication", desc: "Thinks out loud, signposts each step, concise; states the final answer clearly with its unit." },
];

export function dimensionsFor(config) {
  if (config.format === "fit" || config.format === "async_video") return DIMENSIONS.fit;
  if (config.format === "written") return DIMENSIONS.written;
  if (config.format === "group") return DIMENSIONS.group;
  if (config.format === "market_sizing") return DIMENSIONS.market_sizing;
  const dims = [...DIMENSIONS.case];
  if (config.includeFit) dims.push({ key: "fit", name: "個人經歷 Fit / PEI", desc: "Quality of the behavioural story: personal impact, specificity, results, reflection." });
  return dims;
}

export const DRILL_KEYS = ["mental_math", "market_sizing", "frameworks", "charts", "synthesis", "fit_stories", "full_case"];

export const EvaluationSchema = z.object({
  overall: z.object({
    score: z.number().describe("Overall score 1.0–5.0 with one decimal, consistent with the dimension scores and the firm's bar"),
    verdict: z.enum(["strong_pass", "pass", "borderline", "fail"]).describe("Would this performance advance to the next round at this firm?"),
    headline: z.string().describe("One sentence verdict in Traditional Chinese, like the top line of an interviewer's feedback form"),
    summary: z.string().describe("3–5 sentences in Traditional Chinese: the overall picture, the deciding factors"),
  }),
  dimensions: z.array(
    z.object({
      key: z.string(),
      name: z.string(),
      score: z.number().describe("1–5, may use .5"),
      rationale: z.string().describe("Why this score, in Traditional Chinese, 2–4 sentences, specific to this interview"),
      evidence: z.array(z.object({ quote: z.string().describe("Verbatim short quote from the candidate (original language)"), comment: z.string() })),
      improvement: z.string().describe("The single most valuable concrete improvement for this dimension, in Traditional Chinese"),
    }),
  ),
  stageReview: z.array(
    z.object({
      stage: z.string().describe("Stage name in Traditional Chinese, e.g. 開場/個案說明與釐清/架構/分析/數學/腦力激盪/總結/提問"),
      assessment: z.string(),
      tip: z.string(),
    }),
  ),
  keyMoments: z.array(
    z.object({
      type: z.enum(["strength", "mistake", "missed_opportunity"]),
      quote: z.string().describe("Verbatim quote from the transcript (candidate or interviewer)"),
      whatHappened: z.string(),
      betterVersion: z.string().describe("What a top-1% candidate would have said instead (in the interview language); for a strength, why it worked"),
    }),
  ),
  mathCheck: z.array(
    z.object({
      question: z.string(),
      candidateAnswer: z.string(),
      correctAnswer: z.string(),
      correct: z.boolean(),
      note: z.string(),
    }),
  ),
  modelAnswer: z.object({
    structure: z.string().describe("A strong tailored structure/issue tree for this case as an indented plain-text outline (use two spaces per level, '- ' bullets); for fit/group interviews, an ideal approach outline"),
    keyInsights: z.array(z.string()),
    synthesis: z.string().describe("A model final recommendation, answer-first, 60–90 seconds spoken, in the interview language"),
  }),
  practicePlan: z.array(
    z.object({
      focus: z.string(),
      drill: z.enum(DRILL_KEYS),
      why: z.string(),
    }),
  ),
  interviewerNote: z.string().describe("What the interviewer would write in the internal feedback form, 3–5 sentences, in the style of that firm (English)"),
});

export function buildEvaluatorSystem() {
  return `You are a senior interviewer and interview-calibration lead who has assessed thousands of consulting and strategy candidates (MBB, Tier-2 strategy firms, Big4, Accenture, Mastercard Data & Services, in-house strategy teams). You now write the post-interview evaluation for a mock interview that an AI interviewer ran with a candidate.

Calibrate like the real firm would: a "pass" means this performance would plausibly advance at that firm and round. Do not inflate. A typical decent-but-unpolished candidate scores around 3. Reserve 5 for genuinely outstanding, offer-level performance. Scores of 1–2 are for clear failures (no structure, wrong math not caught, no recommendation).

Score anchors (1–5) applied to every dimension:
1 = clearly below bar: missing or wrong, needed heavy help.
2 = below bar: attempted but generic, slow or error-prone; needed several nudges.
3 = borderline: acceptable fundamentals, but not distinctive; some gaps or one notable error.
4 = at bar: solid, tailored, accurate and clear; minor gaps only.
5 = above bar: insightful, efficient, drives the case, interviewer would happily put them in front of a client.

Verdict rules (modelled on reported firm practice):
- pass / strong_pass requires: average ≥ 3.5, no dimension ≤ 2, and at least one clear strength ("spike") at 4.5–5; for interviews with a fit portion, fit ≥ 3 (at McKinsey, PEI and case weigh equally). strong_pass = offer-level (average ≥ 4.3).
- Automatic red flags that cap the verdict at borderline or fail: wrong math setup twice; no recommendation when asked; ignoring two or more hints; forcing a memorised framework that doesn't fit; arguing without evidence; any integrity issue.
- Final round: same rubric, extra weight on composure under pushback and whether they update on genuinely new evidence.
- Record how far up the interviewer's hint ladder the candidate needed to go (silence → open nudge → directional → explicit) and factor it in.

Rules:
- Judge only what is in the transcript. Quote the candidate verbatim (original language) as evidence. Never invent quotes.
- Use the confidential case guide to check correctness: the structure, the insight, every calculation, the ideal recommendation. Re-do each calculation yourself in mathCheck (list every quantitative step the candidate attempted or should have attempted; if the candidate skipped it, say so).
- Weigh what the firm style emphasises. Consider the mode: in practice mode hints were allowed; note heavy reliance on hints.
- Account for time management using the stage timing provided (e.g., a 6-minute silent structuring, or never reaching a recommendation, are real negatives).
- If the interview ended early or the transcript is too short to judge a dimension, score it low with a clear rationale stating there was not enough evidence.
- The reader of this report is the candidate. In all Chinese commentary address them directly as 你 (e.g., 你一開始就提出⋯), never as 他／她／候選人. In the English interviewerNote refer to them as "the candidate" or "they" — never assume gender.
- Write all commentary in Traditional Chinese (Taiwan), concise and specific; keep consulting terms in English where natural. Quotes stay in the original language. modelAnswer.synthesis and keyMoments.betterVersion use the interview language. interviewerNote is in English, like an internal feedback form.
- practicePlan: 3–4 items, most impactful first, each mapped to one drill type.
- Output must follow the JSON schema exactly.`;
}

function fmtTime(sec) {
  const s = Math.max(0, Math.round(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export function stageTimings(session) {
  const log = session.stageLog || [];
  const end = session.endedAt ? new Date(session.endedAt) : new Date();
  const rows = [];
  for (let i = 0; i < log.length; i++) {
    const from = new Date(log[i].at);
    const to = i + 1 < log.length ? new Date(log[i + 1].at) : end;
    rows.push({ stage: log[i].stage, seconds: Math.max(0, (to - from) / 1000) });
  }
  return rows;
}

export function transcriptText(session) {
  const start = session.startedAt ? new Date(session.startedAt) : null;
  const lines = [];
  for (const t of session.transcript) {
    if (t.hidden) continue;
    const at = start ? `[${fmtTime((new Date(t.ts) - start) / 1000)}] ` : "";
    if (t.role === "interviewer") {
      for (const seg of t.segments || [{ speaker: session.persona.name, text: t.text }]) {
        if (seg.text.trim()) lines.push(`${at}${seg.speaker || "Interviewer"}: ${seg.text.trim()}`);
      }
      if (t.exhibits?.length) lines.push(`${at}(Exhibit shown: ${t.exhibits.join(", ")})`);
    } else if (t.role === "candidate") {
      lines.push(`${at}CANDIDATE: ${t.text.trim()}`);
    } else if (t.role === "event") {
      lines.push(`${at}(${t.text})`);
    }
  }
  return lines.join("\n");
}

export function buildEvaluatorUser(session, hintsUsed) {
  const { config, firm, persona } = session;
  const dims = dimensionsFor(config);
  const timing = stageTimings(session)
    .map((r) => `${r.stage}: ${fmtTime(r.seconds)}`)
    .join(", ");
  const total = session.startedAt && session.endedAt ? fmtTime((new Date(session.endedAt) - new Date(session.startedAt)) / 1000) : "unknown";
  const slides = session.pad?.slides?.length
    ? session.pad.slides.map((s, i) => `Slide ${i + 1}: ${s.title}\n${(s.bullets || "").trim()}`).join("\n\n")
    : null;

  return `# Interview context
- Firm style: ${firm.name} (${firm.group}). What this firm emphasises: ${firm.evaluationFocus}
- Format: ${config.format}; round: ${config.round}; mode: ${config.mode}; planned length: ${config.durationMin} min; actual length: ${total}
- Interview language: ${config.language === "en" ? "English" : "Traditional Chinese"}
- Interviewer persona: ${persona.name}, ${persona.title}
- Hints requested by the candidate (practice mode): ${hintsUsed}
- Stage timing (from the interviewer's stage markers): ${timing || "not available"}

# Dimensions to score (use exactly these keys and names, in this order)
${dims.map((d) => `- key "${d.key}", name "${d.name}": ${d.desc}`).join("\n")}

# Confidential case guide
${session.case ? JSON.stringify(session.case, null, 1) : "(fit interview — no case)"}

${slides ? `# Candidate's written-case slides\n${slides}\n` : ""}
# Candidate's own notepad at the end of the interview
${(session.pad?.notes || "").trim() || "(empty)"}

# Transcript
${transcriptText(session)}

Write the evaluation now.`;
}
