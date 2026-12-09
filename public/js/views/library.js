import { api, stream, getStatus } from "../api.js";
import { h, clear, toast, modal, confirmDialog, dots, FORMAT, CASE_TYPE } from "../util.js";
import { openOnboarding } from "../onboarding.js";
import { caseGuide } from "./report.js";

export async function render(root) {
  const page = h("div.page");
  root.append(page);
  let [cases, firms, status] = await Promise.all([api("/api/cases"), api("/api/firms"), getStatus().catch(() => ({}))]);
  const firmName = Object.fromEntries(firms.map((f) => [f.id, f.nameZh || f.name]));
  const filt = { q: "", type: "", format: "", diff: "", firm: "" };

  const list = h("div");
  const filters = h("div.filters",
    h("input", { type: "search", placeholder: "搜尋案例、產業⋯", "aria-label": "搜尋", oninput: (e) => { filt.q = e.target.value.trim().toLowerCase(); draw(); } }),
    h("select", { "aria-label": "案型", onchange: (e) => { filt.type = e.target.value; draw(); } }, h("option", { value: "" }, "所有案型"), Object.entries(CASE_TYPE).map(([k, v]) => h("option", { value: k }, v))),
    h("select", { "aria-label": "形式", onchange: (e) => { filt.format = e.target.value; draw(); } }, h("option", { value: "" }, "所有形式"), ["interviewer_led", "candidate_led", "written", "group"].map((k) => h("option", { value: k }, FORMAT[k].name))),
    h("select", { "aria-label": "難度", onchange: (e) => { filt.diff = e.target.value; draw(); } }, h("option", { value: "" }, "所有難度"), [1, 2, 3].map((d) => h("option", { value: d }, `難度 ${d}`))),
    h("select", { "aria-label": "公司風格", onchange: (e) => { filt.firm = e.target.value; draw(); } }, h("option", { value: "" }, "所有公司風格"), firms.map((f) => h("option", { value: f.id }, f.name))),
  );

  page.append(
    h("div.page-head",
      h("div", h("h1", "題庫"), h("p", "每個案例都附完整的面試官手冊：釐清資訊、圖表、題目、計算與理想建議。面試時 AI 面試官依手冊帶案，但不會把答案說出來。")),
      h("button.btn.primary", { type: "button", onclick: openGenerator }, "用 AI 產生新案例")),
    filters,
    list,
  );

  function draw() {
    const shown = cases.filter((c) =>
      (!filt.q || `${c.title.zh} ${c.title.en} ${c.industry} ${c.summary.zh}`.toLowerCase().includes(filt.q)) &&
      (!filt.type || c.caseType === filt.type) &&
      (!filt.format || c.formats.includes(filt.format)) &&
      (!filt.diff || String(c.difficulty) === filt.diff) &&
      (!filt.firm || c.firmFit.includes(filt.firm)));
    clear(list,
      h("p.small.muted", `${shown.length} 個案例`),
      shown.length
        ? h("div.rows", shown.map((c) => h("div.row",
            h("div",
              h("div.title", c.title.zh, h("span.faint", { style: { fontWeight: 500, fontSize: "13px", marginLeft: "8px" } }, c.title.en)),
              h("div.small.muted", { style: { margin: "2px 0 4px", maxWidth: "80ch" } }, c.summary.zh),
              h("div.meta",
                h("span.chip.ink", CASE_TYPE[c.caseType] || c.caseType),
                h("span.chip", c.industry),
                h("span.chip", c.region),
                dots(c.difficulty),
                h("span.small.faint", `約 ${c.estimatedMinutes} 分鐘・${c.exhibitCount} 張圖表`),
                c.calculatorAllowed ? h("span.chip", "可用計算機") : null,
                c.source === "generated" ? h("span.chip.hl", "AI 產生") : null),
              h("div.meta", c.formats.map((f) => h("span.small.muted", FORMAT[f].name)), h("span.small.faint", `｜常見於 ${c.firmFit.map((f) => firmName[f] || f).slice(0, 5).join("、")}`))),
            h("div.btn-row",
              h("a.btn.small.primary", { href: `#/new?case=${c.id}` }, "用這題面試"),
              h("button.btn.small", { type: "button", onclick: () => showGuide(c) }, "看解答"),
              c.source === "generated" ? h("button.btn.small.ghost", { type: "button", onclick: () => remove(c) }, "刪除") : null))))
        : h("div.empty", "沒有符合條件的案例。"));
  }

  async function showGuide(c) {
    const ok = await confirmDialog({
      title: "要先看解答嗎？",
      message: "看過解答再面試，就很難模擬真實情況。建議先用這題面試一次，結束後報告裡也會附上完整解答。",
      confirmText: "我要看解答",
      cancelText: "先不要",
    });
    if (!ok) return;
    const g = await api(`/api/cases/${c.id}/guide`);
    const det = caseGuide(g);
    det.open = true;
    const close = modal([det, h("div.dialog-actions", h("a.btn.primary", { href: `#/new?case=${c.id}`, onclick: () => close() }, "用這題面試"))], { wide: true, title: g.title.zh });
  }

  async function remove(c) {
    const ok = await confirmDialog({ title: "刪除這個案例？", message: `「${c.title.zh}」會從題庫移除，無法復原。用這題做過的面試紀錄不受影響。`, confirmText: "刪除", danger: true });
    if (!ok) return;
    try {
      await api(`/api/cases/${c.id}`, { method: "DELETE" });
      cases = cases.filter((x) => x.id !== c.id);
      draw();
      toast("已刪除");
    } catch (e) {
      toast(e.message, "error");
    }
  }

  function openGenerator() {
    if (!status.apiReady) {
      const close = modal([
        h("p", "AI 產生案例需要連上你的 Claude API。設定一次之後就會一直有效。"),
        h("div.dialog-actions", h("button.btn", { type: "button", onclick: () => close() }, "之後再說"), h("button.btn.primary", { type: "button", onclick: () => { close(); openOnboarding({ step: 1 }); } }, "設定 API 金鑰")),
      ], { title: "需要連上 Claude" });
      return;
    }
    const req = { caseType: "", industry: "", region: "Taiwan", difficulty: 2, formats: ["candidate_led", "interviewer_led"], firmId: "", calculatorAllowed: false, notes: "" };
    const progress = h("p.small.muted");
    const go = h("button.btn.primary", { type: "button", onclick: async () => {
      go.disabled = true;
      progress.textContent = "AI 正在撰寫案例與面試官手冊（含圖表、計算與解答），通常需要 2–5 分鐘，可以先去做別的練習⋯";
      try {
        let made = null;
        await stream("/api/cases/generate", req, (evt) => {
          if (evt.type === "progress") progress.textContent = `${evt.stage === "repairing" ? "修正格式中" : "撰寫中"}⋯ 已產生約 ${evt.chars || 0} 字元`;
          if (evt.type === "done") made = evt.case;
          if (evt.type === "error") throw new Error(evt.message);
        });
        cases = await api("/api/cases");
        draw();
        close();
        toast(`已新增案例：${made.title.zh}`);
      } catch (e) {
        progress.textContent = "";
        toast(e.message, "error");
        go.disabled = false;
      }
    } }, "產生案例");
    const close = modal([
      h("p.muted", "AI 會依你的條件寫出完整的面試官手冊並自動檢查格式，存進題庫後就能用來面試。"),
      h("div.opts-2",
        h("label.field", h("span", "案型"), h("select", { onchange: (e) => (req.caseType = e.target.value) }, h("option", { value: "" }, "讓 AI 決定"), Object.entries(CASE_TYPE).map(([k, v]) => h("option", { value: k }, v)))),
        h("label.field", h("span", "產業或主題"), h("input", { type: "text", placeholder: "例：台灣連鎖健身房、半導體設備、數位銀行", oninput: (e) => (req.industry = e.target.value) })),
        h("label.field", h("span", "地區"), h("input", { type: "text", value: req.region, oninput: (e) => (req.region = e.target.value) })),
        h("label.field", h("span", "難度"), h("select", { onchange: (e) => (req.difficulty = Number(e.target.value)) }, [1, 2, 3].map((d) => h("option", { value: d, selected: d === 2 }, `難度 ${d}`)))),
        h("label.field", h("span", "公司風格"), h("select", { onchange: (e) => (req.firmId = e.target.value) }, h("option", { value: "" }, "不指定"), firms.map((f) => h("option", { value: f.id }, f.name)))),
        h("label.field", h("span", "支援形式"), h("select", { onchange: (e) => (req.formats = e.target.value.split(",")) },
          h("option", { value: "candidate_led,interviewer_led" }, "考生主導＋面試官主導"),
          h("option", { value: "candidate_led,interviewer_led,written" }, "＋書面案例"),
          h("option", { value: "candidate_led,group" }, "考生主導＋團體案例"))),
      ),
      h("label.check", h("input", { type: "checkbox", onchange: (e) => (req.calculatorAllowed = e.target.checked) }), h("span", "數據型案例（允許計算機、包含表格，Mastercard／BizOps 風格）")),
      h("label.field", h("span", "其他要求（可留白）"), h("textarea", { rows: 3, placeholder: "例：希望有一題 test vs control 的實驗設計；以英文出題", oninput: (e) => (req.notes = e.target.value) })),
      progress,
      h("div.dialog-actions", h("button.btn", { type: "button", onclick: () => close() }, "取消"), go),
    ], { title: "用 AI 產生新案例" });
  }

  draw();
}
