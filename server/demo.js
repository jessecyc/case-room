// Demo mode: a scripted interviewer used when no Claude API credentials are configured.
// It walks through the real case guide (prompt, clarifications, questions, exhibits) so the whole
// interface can be tried end to end. The AI interviewer replaces it once an API key is set.
import { dimensionsFor } from "./prompts/evaluator.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function streamText(text, push, signal) {
  let i = 0;
  while (i < text.length) {
    if (signal?.aborted) throw new Error("aborted");
    const n = 2 + Math.floor(Math.random() * 5);
    push(text.slice(i, i + n));
    i += n;
    await sleep(14);
  }
}

function langFor(session, segment) {
  const l = session.config.language;
  if (l === "en") return "en";
  if (l === "mixed") return segment === "case" ? "en" : "zh";
  return "zh";
}

const T = {
  greet: {
    zh: (p, f) => `嗨，你好！我是 ${p.name}，${f.name} ${p.office} 的 ${p.title}。今天大概會花一點時間聊聊你的經驗，接著做一個 case，最後留時間給你問問題。（目前是示範模式：面試官是預設腳本，設定 Claude API 金鑰後會換成真正的 AI 面試官。）`,
    en: (p, f) => `Hi, nice to meet you! I'm ${p.name}, ${p.title} at ${f.name}, ${p.office}. We'll chat briefly about your experience, then do a case, and leave time for your questions. (Demo mode: this interviewer follows a fixed script. Add a Claude API key to get the real AI interviewer.)`,
  },
  toCase: { zh: "好，謝謝分享。我們進入今天的 case。", en: "Great, thanks for sharing. Let's move on to the case." },
  clarifyMore: { zh: "還有其他想釐清的嗎？或是需要一點時間整理你的架構？", en: "Anything else you'd like to clarify, or do you want a moment to structure your thoughts?" },
  takeTime: { zh: "當然，給你一分半鐘。", en: "Sure, take a minute and a half." },
  walkMe: { zh: "好，請帶我走一遍你的架構。", en: "OK, walk me through your approach." },
  probeStructure: { zh: "謝謝。這幾個面向裡，你會先從哪一個開始？為什麼？", en: "Thanks. Which of these areas would you look at first, and why?" },
  showExhibit: { zh: "我給你看一張圖表。", en: "Let me share an exhibit with you." },
  next: { zh: "好，我們往下走。", en: "OK, let's move on." },
  soWhat: { zh: "這對客戶代表什麼？", en: "So what does that mean for the client?" },
  synth: { zh: "客戶的 CEO 剛好進來了，她只有一分鐘。你的建議是什麼？", en: "The CEO just joined the call and has one minute. What's your recommendation?" },
  qa: { zh: "謝謝，很完整。我們還有幾分鐘，你有什麼問題想問我嗎？", en: "Thank you. We have a few minutes left — any questions for me?" },
  close: {
    zh: "好問題。我自己最喜歡的是每個專案都能學到全新的產業。今天就到這裡，謝謝你的時間，祝你順利！",
    en: "Good question. What I enjoy most is learning a new industry with every engagement. That's all for today — thanks for your time, and best of luck!",
  },
  noClar: { zh: "好問題，這個部分先不用擔心，可以先做合理假設。", en: "Good question — let's not worry about that for now; feel free to assume something reasonable." },
};

function pickClarifications(session, text) {
  const c = session.case;
  const st = session.demoState;
  st.clarGiven = st.clarGiven || [];
  const lower = text.toLowerCase();
  const zhMap = [
    [/目標|目的|成功|指標/, /goal|objective|success|metric/i],
    [/時間|多久|期限/, /time|timeline|horizon|year/i],
    [/地區|地理|國家|城市|市場/, /geograph|region|country|city|market/i],
    [/商業模式|營收|收入|怎麼賺/, /business model|revenue|model/i],
    [/競爭|對手/, /compet/i],
    [/限制|預算|資金/, /constraint|budget|capital|limit/i],
    [/客戶|顧客|消費者/, /customer|client|consumer/i],
  ];
  const scored = c.clarifications.map((cl, i) => {
    let score = 0;
    const topic = cl.topic.toLowerCase();
    for (const w of topic.split(/[^a-z]+/).filter((w) => w.length > 3)) if (lower.includes(w)) score += 2;
    for (const [zh, en] of zhMap) if (zh.test(text) && en.test(topic)) score += 3;
    return { i, score };
  });
  let hits = scored.filter((s) => s.score > 0).sort((a, b) => b.score - a.score).slice(0, 2).map((s) => s.i);
  if (!hits.length) {
    const next = c.clarifications.findIndex((_, i) => !st.clarGiven.includes(i));
    hits = next >= 0 ? [next] : [];
  }
  hits.forEach((i) => st.clarGiven.includes(i) || st.clarGiven.push(i));
  return hits.map((i) => c.clarifications[i].answer);
}

function analysisQuestions(c) {
  const qs = c.questions.filter((q) => q.type !== "synthesis");
  if (qs[0]?.type === "structure") qs.shift();
  return qs;
}

function askQuestion(session, q, first) {
  const L = langFor(session, "case");
  let out = first ? "[[STAGE:analysis]]\n" : `${T.next[L]} `;
  out += q.ask;
  if (q.dataToGive && !/^if asked/i.test(q.dataToGive.trim())) out += `\n\n${q.dataToGive}`;
  if (q.exhibitId) out += `\n\n${T.showExhibit[L]}\n[[EXHIBIT:${q.exhibitId}]]`;
  return out;
}

function casePrompt(session) {
  const c = session.case;
  const L = langFor(session, "case");
  return `[[STAGE:prompt]]\n${L === "en" ? c.prompt : c.promptZh}`;
}

function isQuestion(text) {
  return /[?？]|^(請問|想問|可以問|請教|what|how|is|are|do|does|can|could)/i.test(text.trim());
}
function wantsTime(text) {
  return /(給我|需要|要).{0,6}(時間|一分鐘|幾分鐘)|整理一下|整理思路|想一下|take a (minute|moment)|a (minute|moment) to|time to (think|structure)/i.test(text);
}

function liveCase(session, input) {
  const st = session.demoState;
  const c = session.case;
  const text = String(input.text || "");
  const Lfit = langFor(session, "fit");
  const L = langFor(session, "case");
  const fitQ = session.fitQuestions?.[0];

  switch (st.step) {
    case "start": {
      let out = `[[STAGE:opening]]\n${T.greet[Lfit](session.persona, session.firm)}\n\n`;
      if (session.config.includeFit && fitQ) {
        st.step = "fit";
        st.probe = 0;
        return out + `[[STAGE:fit]]\n${fitQ.question[Lfit] || fitQ.question.en}`;
      }
      st.step = "clarify";
      return out + casePrompt(session);
    }
    case "fit": {
      const probes = fitQ?.probes || [];
      if (st.probe < Math.min(2, probes.length)) return probes[st.probe++];
      st.step = "clarify";
      return `${T.toCase[Lfit]}\n\n${casePrompt(session)}`;
    }
    case "clarify": {
      if (input.kind === "timeup" || input.kind === "ready") {
        st.step = "structure";
        return `[[STAGE:structure]]\n${T.walkMe[L]}`;
      }
      if (input.kind === "notes" || text.length > 120) {
        st.step = "structure_probe";
        return `[[STAGE:structure]]\n${T.probeStructure[L]}`;
      }
      if (wantsTime(text)) {
        return `${T.takeTime[L]}\n[[TIMER:90]]`;
      }
      if (isQuestion(text)) {
        const answers = pickClarifications(session, text);
        return `${answers.length ? answers.join(" ") : T.noClar[L]}\n\n${T.clarifyMore[L]}`;
      }
      return `${T.takeTime[L]}\n[[TIMER:90]]`;
    }
    case "structure":
      st.step = "structure_probe";
      return T.probeStructure[L];
    case "structure_probe": {
      const qs = analysisQuestions(c);
      st.step = "question";
      st.q = 0;
      st.probe = 0;
      if (!qs.length) {
        st.step = "synthesis";
        return `[[STAGE:synthesis]]\n${T.synth[L]}`;
      }
      return askQuestion(session, qs[0], true);
    }
    case "question": {
      const qs = analysisQuestions(c);
      const q = qs[st.q];
      if (q && st.probe === 0) {
        st.probe = 1;
        return q.followUps?.[0] || T.soWhat[L];
      }
      st.q += 1;
      st.probe = 0;
      if (st.q < qs.length) return askQuestion(session, qs[st.q], false);
      st.step = "synthesis";
      return `[[STAGE:synthesis]]\n${T.synth[L]}`;
    }
    case "synthesis":
      st.step = "qa";
      return `[[STAGE:qa]]\n${T.qa[Lfit]}`;
    default:
      st.step = "done";
      return `[[STAGE:closing]]\n${T.close[Lfit]}\n[[END]]`;
  }
}

function writtenCase(session, input) {
  const st = session.demoState;
  const w = session.case.writtenCase;
  const L = langFor(session, "case");
  const Lg = langFor(session, "fit");
  switch (st.step) {
    case "start":
      st.step = "prep";
      return `[[STAGE:opening]]\n${T.greet[Lg](session.persona, session.firm).split("。")[0]}。\n\n${L === "en" ? `Here's the case pack. You'll have ${w.prepMinutes} minutes to prepare: ${w.deliverable}. I'll be back for your presentation.` : `這是案例資料包。你有 ${w.prepMinutes} 分鐘準備：${w.deliverable}。時間到我再回來聽你簡報。`}\n[[STAGE:prompt]]\n[[TIMER:${w.prepMinutes * 60}]]`;
    case "prep":
      st.step = "pq";
      st.q = 0;
      if (!String(input.text || "").trim()) {
        return `[[STAGE:synthesis]]\n${L === "en" ? "Thanks for handing these in. Please walk me through your storyline in two to three minutes." : "謝謝。請用兩到三分鐘帶我走一遍你的故事線。"}`;
      }
      return `[[STAGE:synthesis]]\n${w.partnerQuestions[st.q++] || T.soWhat[L]}`;
    case "pq":
      if (st.q < Math.min(3, w.partnerQuestions.length)) return w.partnerQuestions[st.q++];
      st.step = "qa";
      return `[[STAGE:qa]]\n${T.qa[Lg]}`;
    default:
      st.step = "done";
      return `[[STAGE:closing]]\n${T.close[Lg]}\n[[END]]`;
  }
}

const TEAM_LINES = {
  en: [
    (n) => `I think we should just go with the cheapest option and move on — we don't have much time.`,
    (n) => `Can I add something? Looking at the second exhibit, the cost gap is bigger than it looks.`,
    (n) => `What if we also think about a completely new business model here? Like a subscription?`,
    (n) => `Let's make sure we agree on the criteria first, otherwise we'll keep going in circles.`,
  ],
  zh: [
    (n) => `我覺得直接選最便宜的方案就好，時間不多，我們先定下來吧。`,
    (n) => `我可以補充一下嗎？看第二張圖，成本差距其實比看起來大。`,
    (n) => `要不要也想想完全不同的商業模式？例如訂閱制？`,
    (n) => `我們先對評估標準有共識吧，不然會一直繞圈圈。`,
  ],
};

function groupCase(session, input) {
  const st = session.demoState;
  const g = session.case.groupCase;
  const L = langFor(session, "case");
  const A = session.persona.name;
  const names = g.teammates.map((t) => t.name);
  switch (st.step) {
    case "start":
      st.step = "reading";
      return `[[STAGE:opening]]\n[[AS:${A}]]\n${L === "en" ? `Welcome everyone, I'm ${A}, I'll be observing today. You'll have ${g.readMinutes} minutes to read the brief, then ${g.discussionMinutes} minutes to discuss as a group, then present your recommendation. (Demo mode: scripted participants.)` : `大家好，我是 ${A}，今天擔任觀察員。你們先有 ${g.readMinutes} 分鐘閱讀資料，接著 ${g.discussionMinutes} 分鐘小組討論，最後向我報告你們的建議。（示範模式：參與者為預設腳本。）`}\n${names.map((n) => `[[AS:${n}]]\n${L === "en" ? `Hi, I'm ${n}.` : `大家好，我是 ${n}。`}`).join("\n")}\n[[STAGE:prompt]]\n[[TIMER:${g.readMinutes * 60}]]`;
    case "reading":
      st.step = "disc";
      st.round = 0;
      return `[[STAGE:analysis]]\n[[AS:${A}]]\n${L === "en" ? "Reading time is over. The floor is yours." : "閱讀時間到，請開始討論。"}\n[[AS:${names[0]}]]\n${TEAM_LINES[L][0](names[0])}`;
    case "disc": {
      st.round += 1;
      if (st.round <= 3) {
        const n = names[st.round % names.length];
        return `[[AS:${n}]]\n${TEAM_LINES[L][st.round % TEAM_LINES[L].length](n)}`;
      }
      st.step = "present";
      return `[[STAGE:synthesis]]\n[[AS:${A}]]\n${L === "en" ? "Time's up. Who would like to present the group's recommendation?" : "時間到。誰要代表小組報告建議？"}`;
    }
    case "present":
      st.step = "qa";
      return `[[STAGE:qa]]\n[[AS:${A}]]\n${L === "en" ? "Thank you. A question for you specifically: what was the biggest disagreement in the group, and how was it resolved?" : "謝謝。想特別問你：剛剛小組最大的分歧是什麼？最後怎麼解決的？"}`;
    default:
      st.step = "done";
      return `[[STAGE:closing]]\n[[AS:${A}]]\n${L === "en" ? "Thank you all, that's the end of the exercise." : "謝謝大家，今天的團體討論到此結束。"}\n[[END]]`;
  }
}

function fitOnly(session, input) {
  const st = session.demoState;
  const L = langFor(session, "fit");
  const qs = session.fitQuestions || [];
  switch (st.step) {
    case "start":
      st.step = "fit";
      st.q = 0;
      st.probe = 0;
      return `[[STAGE:opening]]\n${T.greet[L](session.persona, session.firm)}\n\n[[STAGE:fit]]\n${qs[0].question[L] || qs[0].question.en}`;
    case "fit": {
      const q = qs[st.q];
      const maxProbe = st.q === 0 ? 3 : 1;
      if (st.probe < Math.min(maxProbe, q.probes?.length || 0)) return q.probes[st.probe++];
      st.q += 1;
      st.probe = 0;
      if (st.q < Math.min(2, qs.length)) return qs[st.q].question[L] || qs[st.q].question.en;
      st.step = "qa";
      return `[[STAGE:qa]]\n${T.qa[L]}`;
    }
    default:
      st.step = "done";
      return `[[STAGE:closing]]\n${T.close[L]}\n[[END]]`;
  }
}

function sizingInterview(session, input) {
  const st = session.demoState;
  const c = session.case;
  const text = String(input.text || "");
  const L = langFor(session, "case");
  const say = (zh, en) => (L === "en" ? en : zh);
  switch (st.step) {
    case "start":
      st.step = "clarify";
      return `[[STAGE:opening]]\n${T.greet[langFor(session, "fit")](session.persona, session.firm)}\n\n${casePrompt(session)}`;
    case "clarify":
      if (input.kind === "timeup" || input.kind === "ready" || (!wantsTime(text) && !isQuestion(text))) {
        st.step = "assume";
        return `[[STAGE:structure]]\n${say("好，先不用算，帶我走一遍你的估算邏輯：你會怎麼拆？", "OK. Before any numbers, walk me through your logic. How would you break it down?")}`;
      }
      if (wantsTime(text)) return `${say("當然，給你一分鐘。", "Sure, take a minute.")}\n[[TIMER:60]]`;
      return `${say("好問題，你可以自己做一個合理的假設，告訴我是什麼就好。", "Good question. Make a reasonable assumption and tell me what it is.")}\n\n${T.clarifyMore[L]}`;
    case "assume":
      st.step = "challenge";
      return `[[STAGE:analysis]]\n${say("好，請把數字放進去，一步一步算給我聽。", "OK, now put numbers on each piece and walk me through the math.")}`;
    case "challenge":
      st.step = "answer";
      return say("你最沒把握的是哪一個假設？為什麼這樣抓？", "Which assumption are you least sure about, and why did you pick that number?");
    case "answer":
      st.step = "sanity";
      return `[[STAGE:synthesis]]\n${say("所以你的最終答案是多少？單位是什麼？", "So what's your final answer, and in what unit?")}`;
    case "sanity":
      st.step = "qa";
      return say("你會怎麼驗證這個數字合不合理？", "How would you sanity-check that number?");
    case "qa":
      st.step = "close";
      return `[[STAGE:qa]]\n${T.qa[langFor(session, "fit")]}`;
    default:
      st.step = "done";
      return `[[STAGE:closing]]\n${T.close[langFor(session, "fit")]}\n[[END]]`;
  }
}

export function nextReply(session, input) {
  const f = session.config.format;
  if (f === "written") return writtenCase(session, input);
  if (f === "group") return groupCase(session, input);
  if (f === "fit") return fitOnly(session, input);
  if (f === "market_sizing") return sizingInterview(session, input);
  return liveCase(session, input);
}

export function hint(session) {
  const tips = {
    opening: "先用一兩句話自然地打招呼，表現出對這次面試的興趣。",
    fit: "用「情境 → 你做了什麼 → 結果 → 學到什麼」講故事，記得說「我」而不是「我們」，並帶出具體數字。",
    prompt: "先複述題目與客戶目標，再問 2–3 個會改變你分析方向的釐清問題（目標、範圍、商業模式、時間）。",
    structure: "給出 3–4 個 MECE 的面向，每個面向下列 2–3 個這個客戶專屬的子問題，最後說你會先從哪裡開始、為什麼。",
    analysis: "讀圖先看標題、軸與單位，再講最重要的一個發現，最後一定要說出這對客戶代表什麼（so what）。算數前先講算式。",
    synthesis: "先講結論（明確的建議），再給三個有數字支撐的理由，最後補上主要風險與下一步。",
    qa: "問一個真誠、具體、和面試官個人經驗有關的問題。",
    closing: "面試結束了，到報告頁看看哪裡可以進步。",
  };
  return `（示範提示）${tips[session.stage] || tips.analysis}`;
}

// --------------------------------------------------------------- heuristic demo evaluation

export function evaluate(session) {
  const cand = session.transcript.filter((t) => t.role === "candidate" && t.text && t.text !== "（未作答）");
  const texts = cand.map((t) => t.text);
  const all = texts.join("\n");
  const words = all.length;
  const nums = (all.match(/\d[\d,.]*/g) || []).length;
  const structured = (all.match(/首先|第一|第二|第三|三個|兩個|面向|first|second|third|three|two areas|bucket/gi) || []).length;
  const soWhat = (all.match(/代表|意味|所以|因此|建議|recommend|means|implies|so what|therefore/gi) || []).length;
  const reachedSynthesis = session.stageLog.some((l) => l.stage === "synthesis");
  const clamp = (x) => Math.max(1, Math.min(5, Math.round(x * 2) / 2));
  const base = cand.length >= 4 ? 3 : 2;
  const dims = dimensionsFor(session.config).map((d) => {
    let score = base;
    if (["structuring", "story_structure", "insight_storyline", "leadership", "contribution"].includes(d.key)) score += structured > 2 ? 0.5 : -0.5;
    if (["quantitative"].includes(d.key)) score += nums > 4 ? 0.5 : -1;
    if (["communication", "qa_handling", "collaboration"].includes(d.key)) score += soWhat > 2 ? 0.5 : 0;
    if (["problem_solving", "business_judgment", "analysis", "personal_impact"].includes(d.key)) score += words > 800 ? 0.5 : -0.5;
    return {
      key: d.key,
      name: d.name,
      score: clamp(score),
      rationale: "示範模式依簡單訊號（回答次數、字數、數字、結構用語）估計分數，僅供體驗流程。連上 Claude API 後，AI 面試官會逐句閱讀你的回答並依顧問業評分標準詳細評分。",
      evidence: texts.slice(0, 1).map((q) => ({ quote: q.slice(0, 80), comment: "示範模式不做逐句評語。" })),
      improvement: "設定 API 金鑰後重新面試一次，取得具體建議。",
    };
  });
  const avg = dims.reduce((a, d) => a + d.score, 0) / dims.length;
  const c = session.case;
  const verdict = avg >= 4.3 ? "strong_pass" : avg >= 3.5 ? "pass" : avg >= 3 ? "borderline" : "fail";
  return {
    demo: true,
    overall: {
      score: Math.round(avg * 10) / 10,
      verdict,
      headline: "示範模式評估：這份報告只是流程示範，不代表真實表現。",
      summary: `你一共回答了 ${cand.length} 次、約 ${words} 字，提到 ${nums} 個數字${reachedSynthesis ? "，並走到總結階段" : "，但尚未走到總結階段"}。連上 Claude API 後，AI 面試官會根據完整對話、案例解答與各公司評分標準，給出逐項分數、關鍵時刻分析與數學核對。`,
    },
    dimensions: dims,
    stageReview: session.stageLog.map((l) => ({ stage: l.stage, assessment: "示範模式不評估各階段表現。", tip: hint({ ...session, stage: l.stage }).replace("（示範提示）", "") })),
    keyMoments: [],
    mathCheck: (c?.questions || [])
      .filter((q) => q.type === "math" && q.calculation)
      .map((q) => ({ question: q.ask, candidateAnswer: "（示範模式不自動核對）", correctAnswer: q.calculation, correct: false, unchecked: true, note: "可對照你的筆記自行檢查。" })),
    modelAnswer: c?.kind === "sizing"
      ? {
          structure: c.approach.map((s) => `- ${s}`).join("\n"),
          keyInsights: c.keyAssumptions,
          synthesis: `${c.referenceEstimate}\n${c.sanityCheck}`,
        }
      : c
      ? {
          structure: c.structureGuide.goodStructure.map((s) => `- ${s}`).join("\n"),
          keyInsights: c.questions.map((q) => q.insight).filter(Boolean),
          synthesis: `${c.recommendation.answer}\n${c.recommendation.reasons.map((r, i) => `${i + 1}. ${r}`).join("\n")}`,
        }
      : { structure: "- 情境（Situation）\n- 你的行動（Action，用「我」）\n- 結果（Result，量化）\n- 反思（Learning）", keyInsights: [], synthesis: "" },
    practicePlan: [
      { focus: "連上 Claude API 取得真實評分", drill: "full_case", why: "示範模式無法判斷內容品質。" },
      { focus: "心算速度", drill: "mental_math", why: "不需要 API 也能練習。" },
    ],
    interviewerNote: "Demo mode — no AI assessment was performed.",
    generatedAt: new Date().toISOString(),
  };
}
