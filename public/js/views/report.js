import { api, stream } from "../api.js";
import { h, clear, md, toast, mmss, fmtDate, FORMAT, LANG, VERDICT, CASE_TYPE, DRILL_NAMES, stageLabel } from "../util.js";
import { renderExhibit, PALETTE } from "../charts.js";

const DRILL_LINK = {
  mental_math: "#/drills/math", market_sizing: "#/drills/sizing", frameworks: "#/drills/frameworks",
  charts: "#/drills/charts", synthesis: "#/drills/synthesis", fit_stories: "#/drills/fit", full_case: "#/new",
};
const STAGE_COLORS = { opening: "#7a869c", fit: PALETTE[6], prompt: PALETTE[0], structure: PALETTE[2], analysis: PALETTE[1], synthesis: PALETTE[7], qa: PALETTE[5], closing: "#7a869c" };

export async function render(root, [id]) {
  const page = h("div.page");
  root.append(page);
  let session = await api(`/api/sessions/${id}`);
  let ctrl = null;

  const header = () => h("div.page-head",
    h("div",
      h("div.small.muted", `${session.firm.name}・${FORMAT[session.config.format].name}・${LANG[session.config.language]}・${fmtDate(session.createdAt)}`),
      h("h1", session.caseInfo?.title?.zh || session.review?.title?.zh || `${FORMAT[session.config.format].name}評分報告`)),
    h("div.btn-row",
      session.config.format !== "async_video" && ["completed", "evaluated"].includes(session.status) ? h("a.btn", { href: `#/room/${id}` }, "看面試紀錄") : null,
      h("button.btn", { type: "button", onclick: () => window.print() }, "列印／存 PDF"),
      h("a.btn.primary", { href: `#/new?firm=${session.firm.id}&format=${session.config.format}` }, "再練一場")));

  async function evaluate() {
    const progress = h("p.muted", "面試官正在整理筆記⋯");
    clear(page, header(), h("div.sheet", h("h2", "評分中"), progress,
      h("p.small.faint", session.demo ? "示範模式：產生示範報告。" : "AI 會逐句閱讀對話、對照案例解答與該公司的評分重點，通常需要 30–90 秒。")));
    ctrl = new AbortController();
    try {
      await stream(`/api/sessions/${id}/evaluate`, {}, (evt) => {
        if (evt.type === "progress") progress.textContent = evt.stage === "revising" ? "面試官正在核對並修正回饋表⋯" : `面試官正在寫回饋表⋯（已寫約 ${evt.chars || 0} 字元）`;
        if (evt.type === "done") session = evt.session;
        if (evt.type === "error") throw new Error(evt.message);
      }, ctrl.signal);
      draw();
    } catch (e) {
      if (e.name === "AbortError") return;
      clear(page, header(), h("div.note.red", e.message), h("div.btn-row", { style: { marginTop: "14px" } }, h("button.btn.primary", { type: "button", onclick: evaluate }, "再試一次")));
    }
  }

  function draw() {
    clear(page, header());
    const ev = session.evaluation;
    if (!ev) {
      if (!["completed", "evaluated"].includes(session.status)) {
        page.append(h("div.empty",
          session.unfinished ? "這場面試沒有完成，所以不會評分。再次進入會視為沒開始過，從頭重新開始。" : "這場面試還沒有開始。",
          h("div.btn-row", { style: { justifyContent: "center", marginTop: "12px" } }, h("a.btn.primary", { href: `#/room/${id}` }, session.unfinished ? "從頭重新開始" : "開始面試"))));
        return;
      }
      evaluate();
      return;
    }
    if (ev.demo) page.append(h("p.note", "這是示範模式產生的報告，只用簡單規則估分，不代表真實表現。到「設定」貼上 Claude API 金鑰後，再面試一次就會得到 AI 的完整評分。"));

    // ---- verdict
    page.append(h("section.report-head",
      h("div",
        h("h2", { style: { fontSize: "26px" } }, ev.overall.headline),
        h("p", ev.overall.summary),
        h("p.small.faint", `面試官：${session.persona.name}（${session.persona.title}）${session.hintsUsed ? `・使用提示 ${session.hintsUsed} 次` : ""}${session.config.round === "final" ? "・終輪" : "・首輪"}`)),
      h(`div.stamp.${ev.overall.verdict}`, { role: "img", "aria-label": `總分 ${ev.overall.score}，${VERDICT[ev.overall.verdict]}` },
        h("div.score", ev.overall.score.toFixed(1), h("small", "/5")),
        h("div.verdict", VERDICT[ev.overall.verdict] || ev.overall.verdict))));

    // ---- dimensions
    page.append(h("section.report-section",
      h("h2", "各項評分"),
      ev.dimensions.map((d) => h("details.dim",
        h("summary",
          h("strong", d.name),
          h("span.bar", { "aria-hidden": "true" }, h("i", { style: { width: `${(d.score / 5) * 100}%` } })),
          h("span.sc", d.score.toFixed(1))),
        h("div.detail",
          h("p", d.rationale),
          d.evidence?.map((e) => h("div.quote", h("b", `「${e.quote}」`), " ", e.comment)),
          h("p.note.blue", { style: { marginTop: "8px" } }, h("strong", "下一步："), d.improvement)))),
      h("p.small.faint", "點每一項看理由、你說過的話與改進建議。1 = 明顯低於標準、3 = 邊緣、4 = 達到 MBB 標準、5 = 傑出。")));

    // ---- timeline
    const log = session.stageLog || [];
    if (log.length) {
      const end = session.endedAt ? new Date(session.endedAt) : new Date();
      const rows = log.map((l, i) => ({ stage: l.stage, sec: Math.max(0, ((i + 1 < log.length ? new Date(log[i + 1].at) : end) - new Date(l.at)) / 1000) }));
      const total = rows.reduce((a, r) => a + r.sec, 0) || 1;
      page.append(h("section.report-section",
        h("h2", "時間分配"),
        h("div.timeline", rows.map((r) => h("div", { style: { flex: `${r.sec} 0 0`, background: STAGE_COLORS[r.stage] || "#7a869c" }, title: `${stageLabel(r.stage, session.config.format)} ${mmss(r.sec)}` }, r.sec / total > 0.08 ? stageLabel(r.stage, session.config.format) : ""))),
        h("div.small.muted", rows.map((r) => `${stageLabel(r.stage, session.config.format)} ${mmss(r.sec)}`).join("　")),
        ev.stageReview?.length
          ? h("table.data", { style: { marginTop: "14px" } },
              h("thead", h("tr", h("th", "階段"), h("th", "面試官評語"), h("th", "建議"))),
              h("tbody", ev.stageReview.map((r) => h("tr", h("td", { style: { whiteSpace: "nowrap" } }, r.stage), h("td", r.assessment), h("td", r.tip)))))
          : null));
    }

    // ---- key moments
    if (ev.keyMoments?.length) {
      page.append(h("section.report-section",
        h("h2", "關鍵時刻"),
        h("p.small.muted", "左邊是當下發生的事，右邊是頂尖考生會怎麼說。"),
        ev.keyMoments.map((m) => h(`div.moment.${m.type}`,
          h("div.said", h("span.lab", m.type === "strength" ? "做得好" : m.type === "mistake" ? "失誤" : "錯過的機會"), h("div", `「${m.quote}」`), h("p.small.muted", { style: { marginTop: "6px", marginBottom: 0 } }, m.whatHappened)),
          h("div.better", h("span.lab", m.type === "strength" ? "為什麼有效" : "更好的說法"), h("div", m.betterVersion))))));
    }

    // ---- math
    if (ev.mathCheck?.length) {
      page.append(h("section.report-section",
        h("h2", "數學核對"),
        h("table.data",
          h("thead", h("tr", h("th", "題目"), h("th", "你的答案"), h("th", "正確答案"), h("th", "結果"), h("th", "說明"))),
          h("tbody", ev.mathCheck.map((m) => h("tr",
            h("td", m.question), h("td", m.candidateAnswer), h("td", m.correctAnswer),
            h("td", m.unchecked ? h("span.chip", "未核對") : m.correct ? h("span.chip.ok", "正確") : h("span.chip.red", "有誤")),
            h("td", m.note)))))));
    }

    // ---- model answer
    page.append(h("section.report-section",
      h("h2", "示範解答"),
      h("h3", "架構"),
      h("pre.outline", ev.modelAnswer.structure),
      ev.modelAnswer.keyInsights?.length ? [h("h3", { style: { marginTop: "16px" } }, "關鍵洞察"), h("ul", ev.modelAnswer.keyInsights.map((k) => h("li", k)))] : null,
      ev.modelAnswer.synthesis ? [h("h3", { style: { marginTop: "16px" } }, "示範總結"), h("div.note.blue", md(ev.modelAnswer.synthesis))] : null));

    // ---- practice plan + interviewer note
    page.append(h("section.report-section",
      h("h2", "接下來練什麼"),
      h("div.rows", (ev.practicePlan || []).map((p) => h("div.row",
        h("div", h("div.title", p.focus), h("div.muted.small", p.why)),
        h("a.btn.small", { href: DRILL_LINK[p.drill] || "#/drills" }, `練習：${DRILL_NAMES[p.drill] || p.drill}`)))),
      ev.interviewerNote ? [h("h3", { style: { marginTop: "22px" } }, "面試官內部回饋表"), h("div.form-note", ev.interviewerNote)] : null));

    // ---- transcript + case guide
    const tr = session.transcript.filter((t) => ["interviewer", "candidate", "event"].includes(t.role));
    page.append(h("section.report-section",
      h("h2", "完整紀錄"),
      h("details.fold", h("summary", `對話逐字稿（${tr.length} 段）`),
        h("div", tr.map((t) => t.role === "event"
          ? h("p.small.faint", `— ${t.text} —`)
          : h("p", h("strong", t.role === "candidate" ? "你：" : `${(t.segments?.[0]?.speaker) || session.persona.name}：`), t.role === "candidate" ? t.text : (t.segments?.length ? t.segments.map((s) => `${s.speaker !== t.segments[0].speaker ? `［${s.speaker}］` : ""}${s.text}`).join("\n") : t.text))))),
      session.pad?.notes ? h("details.fold", h("summary", "你的筆記"), h("div", h("pre.outline", session.pad.notes))) : null,
      session.pad?.slides?.length ? h("details.fold", h("summary", "你的投影片"), h("div", session.pad.slides.map((s, i) => h("div", { style: { marginBottom: "10px" } }, h("strong", `Slide ${i + 1}：${s.title}`), h("pre.outline", s.bullets))))) : null,
      session.review ? caseGuide(session.review) : null,
      session.usage?.input_tokens ? h("p.small.faint", { style: { marginTop: "12px" } }, `這場面試的 API 用量：輸入 ${session.usage.input_tokens.toLocaleString()}（快取讀取 ${(session.usage.cache_read_input_tokens || 0).toLocaleString()}）、輸出 ${session.usage.output_tokens.toLocaleString()} tokens。`) : null));

    page.append(h("div.btn-row", { style: { marginTop: "28px" } },
      h("button.btn", { type: "button", onclick: () => { session = { ...session, evaluation: null }; evaluate(); } }, session.demo ? "重新產生示範報告" : "重新評分")));
  }

  draw();
  return () => ctrl?.abort();
}

function sizingGuide(c) {
  return h("details.fold",
    h("summary", "參考解法"),
    h("div",
      h("h4", "題目"), h("p", c.promptZh), h("p.small.muted", c.prompt),
      h("h4", "參考做法"), h("ol", c.approach.map((x) => h("li", x))),
      h("h4", "關鍵假設"), h("ul", c.keyAssumptions.map((x) => h("li", x))),
      h("p", h("strong", "參考估計："), c.referenceEstimate),
      h("p", h("strong", "Sanity check："), c.sanityCheck),
      h("p.small.faint", "估算題沒有標準答案：數量級對、假設合理、邏輯清楚，比數字剛好接近參考值更重要。")));
}

export function caseGuide(c) {
  if (c.kind === "sizing") return sizingGuide(c);
  const width = Math.min(760, (document.querySelector(".page")?.clientWidth || 800) - 80);
  return h("details.fold",
    h("summary", "案例完整解答（面試官手冊）"),
    h("div",
      h("p.small.muted", `${CASE_TYPE[c.caseType] || c.caseType}・${c.industry}・${c.region}`),
      h("h4", "題目"), h("p", c.promptZh), h("p.small.muted", c.prompt),
      h("h4", "客戶真正的問題"), h("p", c.objective),
      h("h4", "釐清問題時可得到的資訊"), h("ul", c.clarifications.map((x) => h("li", h("strong", `${x.topic}：`), x.answer))),
      h("h4", "可提供的事實"), h("ul", c.facts.map((x) => h("li", h("strong", `${x.topic}：`), x.detail))),
      h("h4", "好的架構"), h("ul", c.structureGuide.goodStructure.map((x) => h("li", x))),
      h("h4", "題目與解答"),
      c.questions.map((q, i) => h("div", { style: { borderLeft: "3px solid var(--rule)", paddingLeft: "12px", margin: "12px 0" } },
        h("p", h("strong", `Q${i + 1}（${q.type}）`), " ", q.ask),
        q.dataToGive ? h("p.small", h("strong", "提供數據："), q.dataToGive) : null,
        q.exhibitId ? renderExhibit(c.exhibits.find((e) => e.id === q.exhibitId), { width }) : null,
        h("p.small", h("strong", "好答案："), q.expectedAnswer),
        q.calculation ? h("p.small", h("strong", "計算："), q.calculation) : null,
        h("p.small", h("strong", "洞察："), q.insight))),
      h("h4", "理想建議"), h("p", c.recommendation.answer),
      h("ul", c.recommendation.reasons.map((r) => h("li", r))),
      h("p.small", h("strong", "風險："), c.recommendation.risks.join("；")),
      h("p.small", h("strong", "下一步："), c.recommendation.nextSteps.join("；")),
      h("h4", "常見錯誤"), h("ul", c.commonMistakes.map((m) => h("li", m)))));
}
