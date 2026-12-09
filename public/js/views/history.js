import { api } from "../api.js";
import { h, clear, toast, confirmDialog, fmtDate, mmss, FORMAT, VERDICT, CASE_TYPE, DRILL_NAMES } from "../util.js";
import { renderExhibit } from "../charts.js";

const DRILL_LINK = {
  mental_math: "#/drills/math", market_sizing: "#/drills/sizing", frameworks: "#/drills/frameworks",
  charts: "#/drills/charts", synthesis: "#/drills/synthesis", fit_stories: "#/drills/fit", full_case: "#/new",
};
const STATUS = { ready: "尚未開始", active: "未完成", completed: "已結束、未評分", evaluated: "已評分" };
const done = (s) => ["completed", "evaluated"].includes(s.status);

export async function render(root) {
  const page = h("div.page");
  root.append(page);
  let [sessions, drillLog] = await Promise.all([api("/api/sessions"), api("/api/drills/log").catch(() => [])]);
  const filt = { firm: "", format: "", status: "" };

  function draw() {
    const shown = sessions.filter((s) =>
      (!filt.firm || s.firmId === filt.firm) && (!filt.format || s.format === filt.format) && (!filt.status || s.status === filt.status));
    // AI-evaluated (not demo) interviews among the filtered ones, oldest first
    const evaluated = shown.filter((s) => s.overall != null && !s.demo && !s.evalDemo).sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
    const avg = evaluated.length ? evaluated.reduce((a, s) => a + s.overall, 0) / evaluated.length : null;
    const passes = evaluated.filter((s) => ["pass", "strong_pass"].includes(s.verdict)).length;
    const totalMin = shown.reduce((a, s) => a + (s.durationSec || 0), 0) / 60;
    const firmOpts = [...new Map(sessions.map((s) => [s.firmId, s.firmName])).entries()];

    clear(page,
      h("div.page-head",
        h("div", h("h1", "紀錄與進步"), h("p", "每一場面試的逐字對話、你的筆記與投影片、面試官回饋和評分報告，都存在你電腦的 data/ 資料夾，隨時可以回來看。示範模式的報告不列入分析。"))),
      h("div.filters",
        h("select", { "aria-label": "公司", onchange: (e) => { filt.firm = e.target.value; draw(); } }, h("option", { value: "" }, "所有公司"), firmOpts.map(([id, name]) => h("option", { value: id, selected: filt.firm === id }, name))),
        h("select", { "aria-label": "形式", onchange: (e) => { filt.format = e.target.value; draw(); } }, h("option", { value: "" }, "所有形式"), Object.entries(FORMAT).map(([k, v]) => h("option", { value: k, selected: filt.format === k }, v.name))),
        h("select", { "aria-label": "狀態", onchange: (e) => { filt.status = e.target.value; draw(); } }, h("option", { value: "" }, "所有狀態"), Object.entries(STATUS).map(([k, v]) => h("option", { value: k, selected: filt.status === k }, v)))),
      h("div.stat-row",
        stat("完成面試", `${shown.filter(done).length}`),
        stat("AI 評分平均", avg != null ? avg.toFixed(2) : "—"),
        stat("通過率", evaluated.length ? `${Math.round((passes / evaluated.length) * 100)}%` : "—"),
        stat("累計面試時間", `${Math.round(totalMin)} 分`)),
      analysis(evaluated, page),
      h("section", { style: { marginTop: "26px" } },
        h("h2", `所有面試（${shown.length}）`),
        h("p.small.muted", "「報告」看分數、面試官回饋、關鍵時刻與示範解答；「對話」重看整場逐字對話、圖表與你當時的回答。標成「未完成」的面試不計分，再次進入會視為沒開始過、從頭重新開始。"),
        shown.length
          ? h("div.rows", shown.map((s) => h("div.row",
              h("div",
                h("div.title", s.caseTitle?.zh || FORMAT[s.format]?.name),
                s.headline && !s.evalDemo ? h("div.small.muted", { style: { margin: "2px 0 4px", maxWidth: "90ch" } }, s.headline) : null,
                h("div.meta",
                  h("span.chip", s.firmName), h("span.chip", FORMAT[s.format]?.name), s.caseType ? h("span.chip", CASE_TYPE[s.caseType]) : null,
                  s.unfinished ? h("span.chip.red", { title: "開始後沒有完成。再次進入會視為沒開始過、從頭重新開始。" }, "未完成") : null,
                  s.demo ? h("span.chip.hl", "示範") : null,
                  s.mode === "practice" ? h("span.chip", `練習${s.hintsUsed ? `・提示 ${s.hintsUsed} 次` : ""}`) : null,
                  h("span.small.faint", `${fmtDate(s.createdAt)}${s.durationSec ? `・${mmss(s.durationSec)}` : ""}`),
                  !s.unfinished ? h("span.small.faint", STATUS[s.status]) : null,
                  s.restarts ? h("span.small.faint", `重新開始過 ${s.restarts} 次`) : null)),
              h("div.btn-row",
                s.overall != null ? h("span.chip.ink", `${s.overall.toFixed(1)}／5 ${VERDICT[s.verdict] || ""}`) : null,
                done(s) ? h("a.btn.small", { href: `#/report/${s.id}` }, "報告") : null,
                done(s) && s.format !== "async_video" ? h("a.btn.small", { href: `#/room/${s.id}` }, "對話") : null,
                !done(s) ? h("a.btn.small.primary", { href: `#/room/${s.id}`, title: s.unfinished ? "從頭重新開始這場面試" : "" }, s.unfinished ? "重新開始" : "開始") : null,
                h("button.btn.small.ghost", { type: "button", onclick: () => remove(s) }, "刪除")))))
          : h("div.empty", sessions.length ? "沒有符合篩選條件的面試。" : "還沒有面試紀錄。", sessions.length ? null : h("div", { style: { marginTop: "10px" } }, h("a.btn.primary", { href: "#/new" }, "開始第一場")))),
      h("section", { style: { marginTop: "26px" } },
        h("h2", "專項訓練紀錄"),
        drillLog.length
          ? h("table.data", h("thead", h("tr", h("th", "時間"), h("th", "項目"), h("th.n", "分數"))),
              h("tbody", drillLog.slice(0, 40).map((l) => h("tr", h("td", fmtDate(l.at)), h("td", DRILL_NAMES[l.kind] || l.kind), h("td.n", l.score ?? "—")))))
          : h("p.muted", "還沒有專項訓練紀錄。")),
    );
  }

  async function remove(s) {
    const ok = await confirmDialog({ title: "刪除這場面試？", message: "這場面試的對話、筆記和評分報告會一起刪除，無法復原。", confirmText: "刪除", danger: true });
    if (!ok) return;
    try {
      await api(`/api/sessions/${s.id}`, { method: "DELETE" });
      sessions = sessions.filter((x) => x.id !== s.id);
      draw();
      toast("已刪除");
    } catch (e) {
      toast(e.message, "error");
    }
  }
  draw();
}

// Cross-interview performance analysis from the AI evaluations.
function analysis(evaluated, page) {
  if (!evaluated.length) {
    return h("section", h("h2", "表現分析"), h("div.empty", "完成一場由 AI 評分的面試後，這裡會整理你的分數變化、強項與弱項，以及反覆出現的改進重點。"));
  }
  const dims = {};
  for (const s of evaluated) for (const d of s.dimensions) (dims[d.name] = dims[d.name] || []).push(d.score);
  const rows = Object.entries(dims).map(([name, arr]) => ({
    name, arr, avg: arr.reduce((a, b) => a + b, 0) / arr.length, latest: arr[arr.length - 1], change: arr.length > 1 ? arr[arr.length - 1] - arr[0] : null,
  }));
  const sorted = [...rows].sort((a, b) => b.avg - a.avg);
  const strongest = sorted[0];
  const weakest = sorted[sorted.length - 1];

  const drillCount = {};
  for (const s of evaluated) for (const p of s.practicePlan) drillCount[p.drill] = (drillCount[p.drill] || 0) + 1;
  const drills = Object.entries(drillCount).sort((a, b) => b[1] - a[1]);
  const recent = [...evaluated].reverse().slice(0, 5);

  return h("section", { style: { marginTop: "8px" } },
    h("h2", "表現分析"),
    evaluated.length >= 2
      ? renderExhibit({
          title: "Overall score by interview", kind: "line", unit: "score (1–5)",
          categories: evaluated.map((s, i) => `#${i + 1}`),
          series: [{ name: "Overall", values: evaluated.map((s) => s.overall) }],
          source: "Case Room AI evaluations",
        }, { width: Math.min(1100, page.clientWidth || 900), index: null })
      : null,
    rows.length > 1
      ? h("p", h("strong", "最強："), `${strongest.name}（平均 ${strongest.avg.toFixed(1)}）`, "　", h("strong", "最需要加強："), `${weakest.name}（平均 ${weakest.avg.toFixed(1)}）`)
      : null,
    h("table.data",
      h("thead", h("tr", h("th", "能力"), h("th.n", "平均"), h("th.n", "最近一次"), h("th.n", "第一次 → 最近"), h("th.n", "場次"))),
      h("tbody", sorted.map((r) => h("tr",
        h("td", r.name), h("td.n", r.avg.toFixed(2)), h("td.n", r.latest.toFixed(1)),
        h("td.n", r.change == null ? "—" : h("span", { style: { color: r.change > 0 ? "var(--ok)" : r.change < 0 ? "var(--redpen)" : "" } }, `${r.change > 0 ? "↑ +" : r.change < 0 ? "↓ " : ""}${r.change.toFixed(1)}`)),
        h("td.n", r.arr.length))))),
    drills.length
      ? h("div", { style: { marginTop: "18px" } },
          h("h3", "面試官最常建議你練的項目"),
          h("div.btn-row", drills.map(([k, n]) => h("a.btn.small", { href: DRILL_LINK[k] || "#/drills" }, `${DRILL_NAMES[k] || k}（${n} 次）`))))
      : null,
    h("div", { style: { marginTop: "18px" } },
      h("h3", "最近幾場最該改進的地方"),
      h("div.rows", recent.map((s) => {
        const low = [...s.dimensions].sort((a, b) => a.score - b.score)[0];
        return h("div.row",
          h("div",
            h("div.small.muted", `${fmtDate(s.createdAt)}・${s.firmName}・${s.caseTitle?.zh || FORMAT[s.format]?.name}`),
            low ? h("div", h("strong", `${low.name}（${low.score.toFixed(1)}）：`), low.improvement || "") : null),
          h("a.btn.small", { href: `#/report/${s.id}` }, "看報告"));
      }))));
}

function stat(label, value) {
  return h("div.stat", h("div.label", label), h("div.value", value));
}
