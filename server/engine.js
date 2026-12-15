// Interview session engine: creation, live turns (Claude or demo script), hints, evaluation.
import { newId, saveSession, getSession } from "./store.js";
import { allCases, getCase, getFirm, drillBank, sizingCase } from "./library.js";
import { getSettings } from "./config.js";
import { streamTurn, structuredCall, textCall, sanitizeAssistantContent, isApiReady, addUsage, friendlyError } from "./claude.js";
import { MarkerStream, splitMarkers } from "./markers.js";
import { buildInterviewerSystem, makePersona } from "./prompts/interviewer.js";
import { EvaluationSchema, buildEvaluatorSystem, buildEvaluatorUser } from "./prompts/evaluator.js";
import { buildCoachSystem, buildCoachUser } from "./prompts/support.js";
import { nowIso, nowMs, passTime } from "./clock.js";
import * as demo from "./demo.js";
import { historyInMarkers, withToolResults } from "./history.js";

export const FORMATS = ["interviewer_led", "candidate_led", "written", "group", "fit", "async_video", "market_sizing"];
const NO_CASE_FORMATS = ["fit", "async_video"];
const SIZING = "market_sizing"; // an estimation interview: one question from the market-sizing bank

function hash(str) {
  let h = 2166136261;
  for (const ch of str) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return h >>> 0;
}

function seededShuffle(arr, seed) {
  const a = [...arr];
  let s = seed || 1;
  for (let i = a.length - 1; i > 0; i--) {
    s = Math.imul(s ^ (s >>> 15), 2246822507) >>> 0;
    const j = s % (i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

const FALLBACK_FIT = [
  { id: "f1", category: "why_consulting", question: { zh: "為什麼想做顧問？", en: "Why consulting?" }, probes: ["Why now?", "What else are you considering?"] },
  { id: "f2", category: "leadership", question: { zh: "談一個你帶領團隊克服困難的經驗。", en: "Tell me about a time you led a team through a difficult situation." }, probes: ["What exactly did you do?", "What did the others say?", "What would you do differently?"] },
  { id: "f3", category: "pei_personal_impact", question: { zh: "談一次你說服一個原本反對你的人的經驗。", en: "Tell me about a time you convinced someone who initially disagreed with you." }, probes: ["What did they say exactly?", "Why did you choose that approach?", "How did you feel?"] },
];

function pickFitQuestions(firm, sessionId) {
  const bank = drillBank("fit_questions");
  const all = bank.length ? bank : FALLBACK_FIT;
  let prefs;
  if (firm.id === "mckinsey") prefs = ["pei_"];
  else if (firm.group === "外商策略職") prefs = ["amazon_lp", "leadership", "teamwork", "motivation", "resume"];
  else prefs = ["why_", "leadership", "teamwork", "failure", "strengths", "resume", "motivation", "pei_"];
  const matched = all.filter((q) => prefs.some((p) => String(q.category).startsWith(p)));
  const pool = matched.length >= 4 ? matched : all;
  return seededShuffle(pool, hash(sessionId)).slice(0, 6);
}

function pickCase(format, firm, caseId, excludeId = null) {
  if (caseId && caseId !== "random") {
    const c = getCase(caseId);
    if (!c) throw new Error("找不到指定的案例。");
    if (!c.formats.includes(format)) throw new Error("這個案例不支援所選的面試形式，請換一個案例或形式。");
    return c;
  }
  const candidates = allCases().filter((c) => c.formats.includes(format));
  if (!candidates.length) throw new Error("題庫裡沒有支援這個形式的案例，請先到「題庫」用 AI 產生一個。");
  const fresh = candidates.length > 1 ? candidates.filter((c) => c.id !== excludeId) : candidates;
  const preferred = fresh.filter((c) => c.firmFit.includes(firm.id));
  const pool = preferred.length ? preferred : fresh;
  return pool[Math.floor(Math.random() * pool.length)];
}

function pickSizing(questionId, excludeId = null) {
  const bank = drillBank("market_sizing");
  if (questionId && questionId !== "random") {
    const item = bank.find((x) => x.id === questionId);
    if (!item) throw new Error("找不到指定的估算題目。");
    return sizingCase(item);
  }
  if (!bank.length) throw new Error("估算題庫是空的。");
  const pool = bank.length > 1 ? bank.filter((x) => x.id !== excludeId) : bank;
  return sizingCase(pool[Math.floor(Math.random() * pool.length)]);
}

function pickFor(format, firm, caseId, excludeId = null) {
  if (format === SIZING) return pickSizing(caseId, excludeId);
  return NO_CASE_FORMATS.includes(format) ? null : pickCase(format, firm, caseId, excludeId);
}

export function createSession(input) {
  const settings = getSettings();
  const firm = getFirm(input.firmId);
  const format = FORMATS.includes(input.format) ? input.format : firm.defaultFormat;
  const id = newId("s");
  const c = pickFor(format, firm, input.caseId);
  const allowsFit = ["interviewer_led", "candidate_led"].includes(format);
  const config = {
    format,
    firmId: firm.id,
    caseId: c?.id || null,
    caseChosen: Boolean(input.caseId && input.caseId !== "random"),
    language: ["zh", "en", "mixed"].includes(input.language) ? input.language : "zh",
    mode: input.mode === "practice" ? "practice" : "real",
    includeFit: allowsFit ? Boolean(input.includeFit) : false,
    fitMinutes: Math.min(25, Math.max(5, Number(input.fitMinutes) || firm.fitMinutesDefault || 10)),
    durationMin: Math.min(90, Math.max(15, Number(input.durationMin) || (format === SIZING ? 15 : firm.defaultDuration) || 45)),
    round: input.round === "final" ? "final" : "first",
    difficultyStyle: [1, 2, 3].includes(Number(input.difficultyStyle)) ? Number(input.difficultyStyle) : 2,
    candidateName: settings.candidateName || "",
    voice: Boolean(input.voice),
  };
  const persona = makePersona(id, firm, config);
  const now = new Date().toISOString();
  const session = {
    id,
    createdAt: now,
    status: "ready",
    demo: !isApiReady(),
    config,
    firm,
    persona,
    case: c ? JSON.parse(JSON.stringify(c)) : null,
    fitQuestions: pickFitQuestions(firm, id),
    restarts: 0,
  };
  resetProgress(session);
  if (format === "async_video") session.asyncQuestions = buildAsyncQuestions(session);
  if (session.case?._source) delete session.case._source;
  return saveSession(session);
}

// Everything that a run of the interview produces; cleared when a session (re)starts from zero.
function resetProgress(session) {
  const format = session.config.format;
  Object.assign(session, {
    status: "ready",
    apiMessages: [],
    transcript: [],
    stage: "opening",
    stageLog: [],
    exhibitsShown: [],
    phase: format === "written" || format === "group" ? "intro" : format === "async_video" ? "recording" : null,
    pad: { notes: "", slides: [] },
    usage: {},
    hintsUsed: 0,
    timeNotices: [],
    startedAt: null,
    endedAt: null,
    clockStart: null,
    evaluation: null,
    busy: false,
    demoState: { step: "start", q: 0, probe: 0, round: 0 },
    simOffsetMs: 0,
    turnLog: [], // one row per AI reply: which model answered, how fast, how many tokens
  });
}

/** A session that was started but never finished. */
export function isUnfinished(s) {
  return s.status === "active";
}

/**
 * Unfinished interviews are treated as never started: opening one again resets it to the very
 * beginning. A randomly drawn case is replaced by a different one (the candidate has already
 * heard the old prompt); a case the candidate picked is kept.
 */
export function restartSession(sessionId) {
  const session = getSession(sessionId);
  if (!session) throw new Error("找不到這場面試。");
  if (["completed", "evaluated"].includes(session.status)) throw new Error("這場面試已經結束，不能重新開始。");
  if (session.case && !session.config.caseChosen) {
    try {
      const c = pickFor(session.config.format, session.firm, null, session.case.id);
      session.case = JSON.parse(JSON.stringify(c));
      delete session.case._source;
      session.config.caseId = c.id;
    } catch {
      /* keep the current case if no other case supports this format */
    }
  }
  resetProgress(session);
  session.persona = makePersona(session.id, session.firm, session.config);
  session.demo = !isApiReady(); // a demo-mode session becomes an AI interview once the API is connected
  session.restarts = (session.restarts || 0) + 1;
  session.lastRestartAt = new Date().toISOString();
  return publicSession(saveSession(session));
}

function buildAsyncQuestions(session) {
  const lang = session.config.language === "en" ? "en" : "zh";
  const qs = session.fitQuestions.slice(0, 4).map((q, i) => ({
    id: `v${i + 1}`,
    text: q.question[lang] || q.question.en,
    category: q.category,
    prepSec: 30,
    answerSec: 120,
  }));
  const sizing = drillBank("market_sizing");
  if (sizing.length) {
    const s = sizing[hash(session.id) % sizing.length];
    qs.push({ id: `v${qs.length + 1}`, text: s.question[lang] || s.question.en, category: "mini_case", prepSec: 60, answerSec: 180 });
  }
  return qs;
}

// ------------------------------------------------------------------ public view

function exhibitById(c, id) {
  return c?.exhibits?.find((e) => e.id === id) || null;
}

export function publicSession(s) {
  const done = ["completed", "evaluated"].includes(s.status);
  const c = s.case;
  const view = {
    id: s.id,
    status: s.status,
    unfinished: isUnfinished(s),
    restarts: s.restarts || 0,
    demo: s.demo,
    createdAt: s.createdAt,
    startedAt: s.startedAt,
    endedAt: s.endedAt,
    clockStart: s.clockStart,
    config: s.config,
    firm: { id: s.firm.id, name: s.firm.name, nameZh: s.firm.nameZh, group: s.firm.group, calculatorAllowed: s.firm.calculatorAllowed },
    persona: { ...s.persona, title: s.persona?.title || "Interviewer", office: s.persona?.office || "", background: s.persona?.background || "" },
    stage: s.stage,
    stageLog: s.stageLog,
    phase: s.phase,
    hintsUsed: s.hintsUsed,
    transcript: s.transcript.filter((t) => !t.hidden),
    exhibits: s.exhibitsShown.map((id) => exhibitById(c, id)).filter(Boolean),
    pad: s.pad,
    usage: s.usage,
    evaluation: s.evaluation,
    caseInfo: c
      ? {
          id: c.id,
          title: s.config.caseChosen || done ? c.title : null,
          caseType: s.config.caseChosen || done ? c.caseType : null,
          calculatorAllowed: Boolean(c.calculatorAllowed || s.firm.calculatorAllowed),
        }
      : null,
    asyncQuestions: s.asyncQuestions || null,
    pack: null,
    review: done && c ? c : null,
  };
  if (c?.writtenCase && s.config.format === "written" && s.phase && s.phase !== "intro") {
    view.pack = {
      kind: "written",
      background: c.writtenCase.background,
      deliverable: c.writtenCase.deliverable,
      prepMinutes: c.writtenCase.prepMinutes,
      exhibits: c.writtenCase.exhibitIds.map((id) => exhibitById(c, id)).filter(Boolean),
    };
  }
  if (c?.groupCase && s.config.format === "group" && s.phase && s.phase !== "intro") {
    view.pack = {
      kind: "group",
      background: c.groupCase.brief,
      deliverable: c.groupCase.task,
      readMinutes: c.groupCase.readMinutes,
      discussionMinutes: c.groupCase.discussionMinutes,
      teammates: c.groupCase.teammates.map((t) => t.name),
      exhibits: c.groupCase.exhibitIds.map((id) => exhibitById(c, id)).filter(Boolean),
    };
  }
  return view;
}

// ------------------------------------------------------------------ turns

function candidateContent(input, session) {
  const text = String(input.text || "").trim();
  switch (input.kind) {
    case "start":
      return { content: "[The candidate has joined the video call and is ready to begin.]", event: null, hidden: true };
    case "notes": {
      const notes = String(input.notes || session.pad.notes || "").trim().slice(0, 6000);
      return {
        content: `[The candidate turns their notepad toward you so you can see what they wrote:]\n${notes}\n\n${text}`.trim(),
        display: text || "（展示了筆記）",
        attachment: notes,
      };
    }
    case "timeup":
      return { content: `[The candidate's thinking time is over.]${text ? `\n${text}` : ""}`, event: "思考時間結束", display: text };
    case "ready":
      return { content: `[The candidate signals they have finished thinking and are ready.]${text ? `\n${text}` : ""}`, event: "考生表示準備好了", display: text };
    case "silence":
      return { content: "[The candidate stays silent this turn and lets the others talk.]", event: "你選擇先聆聽", display: "" };
    case "reading_done":
      return { content: "[reading time is over]", event: "閱讀時間結束，開始討論", display: text };
    case "slides": {
      const slides = (input.slides || session.pad.slides || []).slice(0, 8);
      const deck = slides.map((sl, i) => `Slide ${i + 1} — ${sl.title || "(untitled)"}\n${(sl.bullets || "").trim()}`).join("\n\n");
      return {
        content: `[The candidate's preparation time is over. They hand in their slides:]\n${deck}\n\n[The candidate's spoken presentation:]\n${text || "(none yet — ask them to walk you through it)"}`,
        event: "繳交投影片，進入簡報",
        display: text,
      };
    }
    default:
      return { content: text, display: text };
  }
}

function elapsedSec(session) {
  const start = session.clockStart || session.startedAt;
  return start ? (nowMs(session) - new Date(start)) / 1000 : 0;
}

function timeNotice(session) {
  const { config } = session;
  if (!session.clockStart) return null;
  const el = elapsedSec(session);
  const planned = config.durationMin * 60;
  const mmss = `${Math.floor(el / 60)}:${String(Math.floor(el % 60)).padStart(2, "0")}`;
  const notes = [];
  const once = (key, text) => {
    if (!session.timeNotices.includes(key)) {
      session.timeNotices.push(key);
      notes.push(text);
    }
  };
  if (config.includeFit && ["opening", "fit"].includes(session.stage) && el > (config.fitMinutes + 2) * 60) {
    once("fit_over", `[Clock] ${mmss} elapsed. The fit portion has run about ${Math.round(el / 60)} minutes; wrap it up and move to the case now.`);
  }
  if (config.format === "group" && session.case?.groupCase && session.stage === "analysis") {
    const startDisc = [...session.stageLog].reverse().find((l) => l.stage === "analysis");
    if (startDisc && (nowMs(session) - new Date(startDisc.at)) / 1000 > session.case.groupCase.discussionMinutes * 60) {
      once("group_disc_over", `[Clock] The ${session.case.groupCase.discussionMinutes}-minute discussion time is up. The assessor should call time and ask the group to present.`);
    }
  }
  const ratio = el / planned;
  if (ratio >= 1.15) once("t115", `[Clock] ${mmss} elapsed of ${config.durationMin} planned minutes. Over time — close the interview now.`);
  else if (ratio >= 1.0) once("t100", `[Clock] ${mmss} elapsed of ${config.durationMin} planned minutes. Time is up: get the recommendation if not done, allow at most one candidate question, then close.`);
  else if (ratio >= 0.9) once("t90", `[Clock] ${mmss} elapsed of ${config.durationMin} planned minutes. Move to the synthesis now if not already there.`);
  else if (ratio >= 0.75) once("t75", `[Clock] ${mmss} elapsed of ${config.durationMin} planned minutes (current segment: ${session.stage}). Start steering toward the synthesis.`);
  return notes.length ? notes.join("\n") : null;
}

function setStage(session, stage) {
  if (session.stage === stage && session.stageLog.length) return;
  session.stage = stage;
  session.stageLog.push({ stage, at: nowIso(session) });
}

/**
 * Runs one turn and streams events through `emit(evt)`.
 * Returns when the interviewer's reply is complete.
 */
export async function runTurn(sessionId, input, emit, signal) {
  const session = getSession(sessionId);
  if (!session) throw new Error("找不到這場面試。");
  if (["completed", "evaluated"].includes(session.status)) throw new Error("這場面試已經結束。");
  if (session.busy) throw new Error("面試官還在回覆上一則訊息。");

  // Everything a failed turn must put back (a failed opening turn leaves the session un-started).
  const before = {
    startedAt: session.startedAt, status: session.status, clockStart: session.clockStart, stage: session.stage,
    stageLog: session.stageLog.length, phase: session.phase, exhibitsShown: session.exhibitsShown.length,
    timeNotices: session.timeNotices.length, demoState: JSON.stringify(session.demoState || {}), simOffsetMs: session.simOffsetMs,
  };
  passTime(session, input.simSeconds);
  if (input.kind === "start") {
    if (session.startedAt) throw new Error("面試已經開始了。");
    session.startedAt = nowIso(session);
    session.status = "active";
    if (!["written"].includes(session.config.format)) session.clockStart = session.startedAt;
    setStage(session, "opening");
  }
  if (input.notesSnapshot != null) session.pad.notes = String(input.notesSnapshot).slice(0, 20000);
  if (input.kind === "slides" && Array.isArray(input.slides)) session.pad.slides = input.slides.slice(0, 8);

  const cand = candidateContent(input, session);
  const transcriptBefore = session.transcript.length;
  const apiBefore = session.apiMessages.length;
  const now = nowIso(session);

  if (cand.event) session.transcript.push({ id: `t${session.transcript.length}`, role: "event", text: cand.event, ts: now });
  if (cand.display || (!cand.event && !cand.hidden)) {
    session.transcript.push({ id: `t${session.transcript.length}`, role: "candidate", text: cand.display ?? cand.content, attachment: cand.attachment || null, ts: now, stage: session.stage });
  }
  if (cand.hidden) session.transcript.push({ id: `t${session.transcript.length}`, role: "event", text: "面試開始", ts: now, hidden: true });

  session.apiMessages.push({ role: "user", content: withToolResults(session.apiMessages, cand.content) });

  if (input.kind === "slides") {
    session.phase = "present";
    session.clockStart = now;
    emit({ type: "phase", phase: "present" });
  }
  if (input.kind === "reading_done" && session.config.format === "group") {
    session.phase = "discussion";
    emit({ type: "phase", phase: "discussion" });
  }

  const notice = session.demo ? null : timeNotice(session);
  if (notice) {
    session.apiMessages.push({ role: "system", content: notice });
    session.transcript.push({ id: `t${session.transcript.length}`, role: "system", text: notice, ts: now, hidden: true });
  }

  session.busy = true;
  const reply = {
    id: `t${session.transcript.length}`,
    role: "interviewer",
    text: "",
    segments: [],
    exhibits: [],
    ts: nowIso(session),
    stage: session.stage,
  };
  const defaultSpeaker = session.persona.name;
  let current = null;
  const ensureSegment = (speaker) => {
    if (!current || (speaker && current.speaker !== speaker)) {
      current = { speaker: speaker || defaultSpeaker, text: "" };
      reply.segments.push(current);
    }
    return current;
  };

  const onText = (t) => {
    ensureSegment(current?.speaker).text += t;
    reply.text += t;
    emit({ type: "text", text: t, speaker: current.speaker });
  };
  let ended = false;
  const onAction = (a) => {
    if (a.type === "speaker") {
      current = null;
      ensureSegment(a.name);
      emit({ type: "speaker", name: a.name });
    } else if (a.type === "stage") {
      setStage(session, a.stage);
      reply.stage = a.stage;
      emit({ type: "stage", stage: a.stage });
      if (session.config.format === "written" && a.stage === "prompt" && session.phase === "intro") {
        session.phase = "prep";
        emit({ type: "phase", phase: "prep", pack: publicSession(session).pack });
      }
      if (session.config.format === "group" && a.stage === "prompt" && session.phase === "intro") {
        session.phase = "reading";
        emit({ type: "phase", phase: "reading", pack: publicSession(session).pack });
      }
    } else if (a.type === "exhibit") {
      const ex = exhibitById(session.case, a.id);
      if (ex && !session.exhibitsShown.includes(ex.id)) {
        session.exhibitsShown.push(ex.id);
        reply.exhibits.push(ex.id);
        emit({ type: "exhibit", exhibit: ex });
      }
    } else if (a.type === "timer") {
      emit({ type: "timer", seconds: a.seconds });
    } else if (a.type === "end") {
      ended = true;
    }
  };

  emit({ type: "start", speaker: defaultSpeaker, demo: session.demo });
  try {
    const ms = new MarkerStream(onText, onAction);
    if (session.demo) {
      const script = demo.nextReply(session, input);
      await demo.streamText(script, (t) => ms.push(t), signal);
      ms.flush();
      session.apiMessages.push({ role: "assistant", content: script });
    } else {
      const fitQuestions = session.fitQuestions || [];
      const system = buildInterviewerSystem(session, fitQuestions);
      const askedAt = performance.now();
      let firstTextMs = null;
      const message = await streamTurn({
        system,
        messages: historyInMarkers(session.apiMessages, defaultSpeaker),
        onText: (t) => {
          firstTextMs ??= Math.round(performance.now() - askedAt);
          ms.push(t);
        },
        signal,
      });
      ms.flush();
      session.usage = addUsage(session.usage, message.usage);
      if (message.stop_reason === "refusal") {
        throw new Error("Claude 拒絕回覆這一則（refusal）。請換個說法再送出一次。");
      }
      session.apiMessages.push({ role: "assistant", content: sanitizeAssistantContent(message.content) });
      (session.turnLog ??= []).push({ model: message.model, stopReason: message.stop_reason, firstTextMs, totalMs: Math.round(performance.now() - askedAt), usage: message.usage });
    }
  } catch (e) {
    // roll back this turn so the conversation stays valid; the client restores the input
    session.transcript.length = transcriptBefore;
    session.apiMessages.length = apiBefore;
    Object.assign(session, { startedAt: before.startedAt, status: before.status, clockStart: before.clockStart, stage: before.stage, phase: before.phase, simOffsetMs: before.simOffsetMs });
    session.stageLog.length = before.stageLog;
    session.exhibitsShown.length = before.exhibitsShown;
    session.timeNotices.length = before.timeNotices;
    session.demoState = JSON.parse(before.demoState);
    session.busy = false;
    saveSession(session);
    throw new Error(friendlyError(e));
  }

  reply.text = reply.text.trim();
  reply.segments = reply.segments.map((s) => ({ ...s, text: s.text.trim() })).filter((s) => s.text);
  if (reply.text || reply.exhibits.length) session.transcript.push(reply);
  session.busy = false;
  if (ended) {
    session.status = "completed";
    session.endedAt = nowIso(session);
    setStage(session, "closing");
    emit({ type: "end" });
  }
  saveSession(session);
  emit({ type: "done", session: publicSession(session) });
}

export function endSession(sessionId, notes) {
  const session = getSession(sessionId);
  if (!session) throw new Error("找不到這場面試。");
  if (notes != null) session.pad.notes = String(notes).slice(0, 20000);
  if (!["completed", "evaluated"].includes(session.status)) {
    session.status = "completed";
    session.endedAt = nowIso(session);
    session.transcript.push({ id: `t${session.transcript.length}`, role: "event", text: "考生結束了面試", ts: session.endedAt });
  }
  session.busy = false;
  return publicSession(saveSession(session));
}

export function saveNotes(sessionId, { notes, slides }) {
  const session = getSession(sessionId);
  if (!session) throw new Error("找不到這場面試。");
  if (typeof notes === "string") session.pad.notes = notes.slice(0, 20000);
  if (Array.isArray(slides)) session.pad.slides = slides.slice(0, 8).map((s) => ({ title: String(s.title || "").slice(0, 300), bullets: String(s.bullets || "").slice(0, 3000) }));
  saveSession(session);
  return { ok: true };
}

export function submitAsyncAnswers(sessionId, answers) {
  const session = getSession(sessionId);
  if (!session) throw new Error("找不到這場面試。");
  const qs = session.asyncQuestions || [];
  const start = new Date(Date.now() - 1000 * 60 * qs.length * 3);
  session.startedAt = session.startedAt || start.toISOString();
  let t = new Date(session.startedAt).getTime();
  session.transcript = [];
  for (const q of qs) {
    const a = (answers || []).find((x) => x.id === q.id);
    session.transcript.push({ id: `t${session.transcript.length}`, role: "interviewer", text: q.text, segments: [{ speaker: "Video prompt", text: q.text }], ts: new Date(t).toISOString(), exhibits: [] });
    t += (q.prepSec || 30) * 1000;
    session.transcript.push({ id: `t${session.transcript.length}`, role: "candidate", text: String(a?.text || "（未作答）").slice(0, 8000), ts: new Date(t).toISOString(), durationSec: a?.durationSec ?? null });
    t += (a?.durationSec || 60) * 1000;
  }
  session.status = "completed";
  session.endedAt = new Date(t).toISOString();
  return publicSession(saveSession(session));
}

// ------------------------------------------------------------------ hint & evaluation

export async function getHint(sessionId) {
  const session = getSession(sessionId);
  if (!session) throw new Error("找不到這場面試。");
  if (session.config.mode !== "practice") throw new Error("實戰模式不提供提示。");
  let hint;
  if (session.demo) {
    hint = demo.hint(session);
  } else {
    try {
      const r = await textCall({ system: buildCoachSystem(), user: buildCoachUser(session), effort: getSettings().coachEffort, maxTokens: 4000 });
      hint = r.text;
      session.usage = addUsage(session.usage, r.usage);
    } catch (e) {
      throw new Error(friendlyError(e));
    }
  }
  session.hintsUsed += 1;
  session.transcript.push({ id: `t${session.transcript.length}`, role: "hint", text: hint, ts: nowIso(session) });
  saveSession(session);
  return { hint, session: publicSession(session) };
}

export async function evaluateSession(sessionId, onProgress) {
  const session = getSession(sessionId);
  if (!session) throw new Error("找不到這場面試。");
  if (!session.endedAt) {
    session.status = "completed";
    session.endedAt = nowIso(session);
  }
  let evaluation;
  if (session.demo) {
    evaluation = demo.evaluate(session);
  } else {
    try {
      const r = await structuredCall({
        system: buildEvaluatorSystem(),
        user: buildEvaluatorUser(session, session.hintsUsed),
        schema: EvaluationSchema,
        effort: getSettings().evaluatorEffort,
        maxTokens: 32000,
        onProgress,
      });
      evaluation = { ...r.data, model: r.model, generatedAt: new Date().toISOString() };
      session.usage = addUsage(session.usage, r.usage);
    } catch (e) {
      throw new Error(friendlyError(e));
    }
  }
  session.evaluation = evaluation;
  session.status = "evaluated";
  saveSession(session);
  return publicSession(session);
}

export { splitMarkers };
