import { api, getStatus } from "../api.js";
import { h, clear, toast, FORMAT, CASE_TYPE, LANG, dots } from "../util.js";
import { sttSupported } from "../speech.js";
import { openOnboarding } from "../onboarding.js";

const ALL_FORMATS = ["interviewer_led", "candidate_led", "written", "group", "fit", "async_video", "market_sizing"];
const SIZING = "market_sizing";
const SIZING_MINUTES = 15;

function segmented(options, value, onChange, label) {
  const wrap = h("div.segmented", { role: "group", "aria-label": label });
  for (const [v, text] of options) {
    wrap.append(h("button", { type: "button", "aria-pressed": String(v === value), onclick: () => onChange(v) }, text));
  }
  return wrap;
}

export async function render(root, params, query) {
  const [firms, cases, sizing, status] = await Promise.all([api("/api/firms"), api("/api/cases"), api("/api/drills/market_sizing"), getStatus().catch(() => ({}))]);
  // Estimation interviews draw from the market-sizing question bank instead of the case library.
  const sizingChoices = sizing.map((x) => ({ id: x.id, title: { zh: x.question.zh }, caseType: "market_sizing", difficulty: x.difficulty, formats: [SIZING] }));
  const byId = Object.fromEntries(firms.map((f) => [f.id, f]));
  const presetCase = query.case ? cases.find((c) => c.id === query.case) : null;
  let firm = byId[query.firm] || (presetCase && byId[presetCase.firmFit.find((id) => byId[id])]) || byId.mckinsey || firms[0];
  const state = {
    firmId: firm.id,
    format: null,
    caseId: presetCase ? presetCase.id : query.format === SIZING && sizingChoices.some((x) => x.id === query.case) ? query.case : "random",
    language: "zh",
    mode: "real",
    round: "first",
    difficultyStyle: 2,
    includeFit: firm.includeFitDefault,
    fitMinutes: firm.fitMinutesDefault,
    durationMin: firm.defaultDuration,
    voice: false,
  };
  const pickFormat = () => {
    const wanted = query.format && ALL_FORMATS.includes(query.format) ? query.format : null;
    if (presetCase) {
      if (wanted && presetCase.formats.includes(wanted)) return wanted;
      if (presetCase.formats.includes(firm.defaultFormat)) return firm.defaultFormat;
      return presetCase.formats[0];
    }
    return wanted || firm.defaultFormat;
  };
  state.format = pickFormat();
  if (state.format === SIZING) state.durationMin = SIZING_MINUTES;

  const page = h("div.page");
  root.append(page);
  const left = h("nav.firm-list", { "aria-label": "選擇公司" });
  const right = h("div");
  page.append(
    h("div.page-head", h("div", h("h1", "設定這場面試"), h("p", "選一家公司，系統會套用它的面試形式、面試官風格與評分重點。你也可以自由調整。"))),
    h("div.setup-grid", left, right),
  );

  const drawLeft = () => {
    clear(left);
    let group = null;
    for (const f of firms) {
      if (f.group !== group) {
        group = f.group;
        left.append(h("div.firm-group", group));
      }
      left.append(h("button.firm-btn", {
        type: "button",
        "aria-pressed": String(f.id === state.firmId),
        onclick: () => {
          firm = f;
          state.firmId = f.id;
          state.includeFit = f.includeFitDefault;
          state.fitMinutes = f.fitMinutesDefault;
          if (!presetCase || state.caseId === "random") state.format = f.defaultFormat;
          state.durationMin = state.format === SIZING ? SIZING_MINUTES : f.defaultDuration;
          drawLeft();
          drawRight();
        },
      }, f.name, h("small", f.nameZh)));
    }
  };

  const drawRight = () => {
    clear(right);
    const casesForFormat = state.format === SIZING ? sizingChoices : cases.filter((c) => c.formats.includes(state.format));
    if (state.caseId !== "random" && !casesForFormat.some((c) => c.id === state.caseId)) state.caseId = "random";
    const needsCase = !["fit", "async_video"].includes(state.format);
    const fitAllowed = ["interviewer_led", "candidate_led"].includes(state.format);

    right.append(
      h("section.sheet.firm-card",
        h("h2", firm.name),
        h("div.muted", `${firm.nameZh}　${firm.group}`),
        h("dl.firm-facts",
          h("dt", "流程"), h("dd", firm.process),
          h("dt", "在台情況"), h("dd", firm.taipei),
          h("dt", "面試語言"), h("dd", firm.language),
          h("dt", "準備重點"), h("dd", h("ul", { style: { margin: 0, paddingLeft: "18px" } }, firm.tips.map((t) => h("li", t)))),
        ),
        h("a.small", { href: "#/playbook/firms-overview" }, "看各公司面試方式的完整整理"),
      ),

      h("section.opt-block",
        h("h3", "面試形式"),
        h("div.format-cards", ALL_FORMATS.map((f) => h("button.format-card", {
          type: "button",
          "aria-pressed": String(f === state.format),
          onclick: () => {
            if ((f === SIZING) !== (state.format === SIZING)) state.durationMin = f === SIZING ? SIZING_MINUTES : firm.defaultDuration;
            state.format = f;
            drawRight();
          },
        }, h("strong", FORMAT[f].name, h("span.faint", { style: { display: "inline", marginLeft: "6px", fontSize: "12px" } }, FORMAT[f].en)), h("span", FORMAT[f].desc), firm.formats.includes(f) ? h("span.typical", `${firm.nameZh} 常見`) : null))),
      ),

      needsCase
        ? h("section.opt-block",
            h("h3", state.format === SIZING ? "題目" : "案例"),
            casesForFormat.length
              ? h("label.field", h("span", state.format === SIZING ? `估算題目（${casesForFormat.length}）` : `題庫中支援「${FORMAT[state.format].name}」的案例（${casesForFormat.length}）`),
                  h("select", { onchange: (e) => (state.caseId = e.target.value) },
                    h("option", { value: "random", selected: state.caseId === "random" }, "隨機抽一題（像真的面試一樣，事先不知道題目）"),
                    casesForFormat.map((c) => h("option", { value: c.id, selected: c.id === state.caseId }, state.format === SIZING ? `${c.title.zh}｜難度 ${c.difficulty}` : `${c.title.zh}｜${CASE_TYPE[c.caseType] || c.caseType}｜難度 ${c.difficulty}`))))
              : h("p.note.red", "題庫裡還沒有支援這個形式的案例。請到「題庫」請 AI 產生一個，或換一個形式。"),
          )
        : null,

      h("section.opt-block",
        h("h3", "面試條件"),
        h("div.opts-2",
          h("div.field", h("span.small.muted", { style: { display: "block", fontWeight: 600, marginBottom: "4px" } }, "面試語言"),
            segmented([["zh", "中文"], ["en", "English"], ["mixed", "中英混合"]], state.language, (v) => { state.language = v; drawRight(); }, "面試語言"),
            h("p.small.faint", state.language === "mixed" ? "行為題用中文、案子用英文，可能中途要求你換語言（台北辦公室常見）。" : state.language === "en" ? "全程英文，圖表也是英文。" : "以中文進行，夾雜顧問常用英文術語；圖表維持英文。")),
          h("div.field", h("span.small.muted", { style: { display: "block", fontWeight: 600, marginBottom: "4px" } }, "模式"),
            segmented([["real", "實戰"], ["practice", "練習"]], state.mode, (v) => { state.mode = v; drawRight(); }, "模式"),
            h("p.small.faint", state.mode === "practice" ? "可以按「提示」請教練給方向，面試官卡關時也會多給一點引導。" : "和真的面試一樣：沒有提示、面試官只給最少的引導。")),
          h("div.field", h("span.small.muted", { style: { display: "block", fontWeight: 600, marginBottom: "4px" } }, "輪次"),
            segmented([["first", "首輪"], ["final", "終輪（Partner）"]], state.round, (v) => { state.round = v; drawRight(); }, "輪次"),
            h("p.small.faint", state.round === "final" ? "更像對話、更重商業判斷，會丟出與你結論相反的新資訊、對正確答案也會挑戰。" : "Manager／Consultant 面試，流程較標準。")),
          h("div.field", h("span.small.muted", { style: { display: "block", fontWeight: 600, marginBottom: "4px" } }, "面試官風格"),
            segmented([[1, "友善"], [2, "中立"], [3, "嚴格"]], state.difficultyStyle, (v) => { state.difficultyStyle = v; drawRight(); }, "面試官風格")),
        ),
        h("div.opts-2", { style: { marginTop: "8px" } },
          h("label.field", h("span", "預計時長（分鐘）"), h("input", { type: "number", min: 15, max: 90, value: state.durationMin, oninput: (e) => (state.durationMin = Number(e.target.value)) })),
          fitAllowed
            ? h("div",
                h("label.check", h("input", { type: "checkbox", checked: state.includeFit, onchange: (e) => { state.includeFit = e.target.checked; drawRight(); } }), h("span", "先做個人經歷／fit 題（真實面試幾乎都有）")),
                state.includeFit ? h("label.field", h("span", "Fit 時間（分鐘）"), h("input", { type: "number", min: 5, max: 25, value: state.fitMinutes, oninput: (e) => (state.fitMinutes = Number(e.target.value)) })) : null)
            : h("div"),
        ),
        h("label.check",
          h("input", { type: "checkbox", checked: state.voice, disabled: !sttSupported, onchange: (e) => (state.voice = e.target.checked) }),
          h("span", "語音模式：用說的回答、面試官用語音唸出來", !sttSupported ? h("span.faint", "（此瀏覽器不支援語音辨識，請用 Chrome 或 Edge）") : null)),
      ),
    );

    const start = h("button.btn.primary.big", { type: "button", onclick: go }, "進入面試室");
    right.append(h("div.start-bar",
      start,
      status.apiReady
        ? h("span.small.muted", `AI 面試官：${status.model}`)
        : h("span.small.muted", "示範模式：面試官照固定腳本進行。", h("button.btn.small", { type: "button", style: { marginLeft: "8px" }, onclick: () => openOnboarding({ onDone: () => location.reload() }) }, "設定 API 金鑰")),
    ));
    if (needsCase && !casesForFormat.length) start.disabled = true;

    async function go() {
      start.disabled = true;
      start.textContent = "準備中⋯";
      try {
        const s = await api("/api/sessions", { method: "POST", body: state });
        if (state.voice) sessionStorage.setItem(`voice:${s.id}`, "1");
        location.hash = `#/room/${s.id}`;
      } catch (e) {
        toast(e.message, "error");
        start.disabled = false;
        start.textContent = "進入面試室";
      }
    }
  };

  drawLeft();
  drawRight();
}
