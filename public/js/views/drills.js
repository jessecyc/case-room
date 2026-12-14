import { api, getStatus } from "../api.js";
import { h, clear, md, toast, mmss, fmtDate, DRILL_NAMES, CASE_TYPE } from "../util.js";
import { renderExhibit } from "../charts.js";
import { sttSupported, createRecognizer } from "../speech.js";

const TABS = [
  ["math", "心算", "mental_math"],
  ["sizing", "市場估算", "market_sizing"],
  ["frameworks", "架構練習", "frameworks"],
  ["charts", "圖表判讀", "charts"],
  ["synthesis", "總結練習", "synthesis"],
  ["fit", "行為故事", "fit_stories"],
];

export async function render(root, [tab]) {
  const cur = TABS.find((t) => t[0] === tab) || TABS[0];
  const status = await getStatus().catch(() => ({}));
  const page = h("div.page");
  root.append(page);
  const area = h("div");
  page.append(
    h("div.page-head", h("div", h("h1", "專項訓練"), h("p", "把面試拆成單項反覆練。心算不需要 API；其他項目連上 Claude 後會由 AI 教練評分，示範模式則顯示參考答案讓你自我檢查。"))),
    h("div.segmented.drill-tabs", { role: "tablist" }, TABS.map(([k, label]) => h("button", { type: "button", "aria-pressed": String(k === cur[0]), onclick: () => (location.hash = `#/drills/${k}`) }, label))),
    area,
  );
  const cleanup = [];
  if (cur[0] === "math") cleanup.push(mathDrill(area));
  else await textDrill(area, cur[2], status, cleanup);
  return () => cleanup.forEach((f) => f && f());
}

// ============================================================== mental math (local)

function parseAnswer(raw) {
  let s = String(raw).trim().replace(/,/g, "").replace(/\s+/g, "");
  if (!s) return NaN;
  let mult = 1;
  const pct = s.endsWith("%");
  if (pct) s = s.slice(0, -1);
  const suffix = s.match(/(k|m|b|bn|萬|億|千|百萬)$/i);
  if (suffix) {
    mult = { k: 1e3, m: 1e6, b: 1e9, bn: 1e9, 萬: 1e4, 億: 1e8, 千: 1e3, 百萬: 1e6 }[suffix[1].toLowerCase()] || 1;
    s = s.slice(0, -suffix[1].length);
  }
  const v = Number(s);
  return Number.isNaN(v) ? NaN : v * mult;
}

const rnd = (a, b) => a + Math.floor(Math.random() * (b - a + 1));
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

function makeQuestion() {
  const kind = pick(["mul", "pct", "big", "div", "growth", "breakeven", "frac", "margin", "cagr"]);
  switch (kind) {
    case "mul": {
      const a = rnd(12, 98);
      const b = rnd(12, 98);
      return { q: `${a} × ${b}`, a: a * b, tol: 0, hint: `${a}×${b} = ${a}×${Math.floor(b / 10) * 10} + ${a}×${b % 10}` };
    }
    case "pct": {
      const p = pick([5, 12.5, 15, 18, 25, 35, 45, 62.5, 75]);
      const n = rnd(12, 96) * 100;
      return { q: `${p}% × ${n.toLocaleString()}`, a: (p / 100) * n, tol: 0.001, hint: "先算 10%、5%、1%，再組合" };
    }
    case "big": {
      const a = pick([1.5, 2.4, 3.5, 4.5, 6, 7.5, 12, 25]);
      const b = pick([300, 450, 800, 1200, 2500, 40]);
      return { q: `${a} 百萬 × ${b.toLocaleString()}`, a: a * 1e6 * b, tol: 0.01, unit: "可輸入 1.35B、13.5億 等", hint: "把零拿出來另外算：先算數字，再數位數" };
    }
    case "div": {
      const d = pick([0.4, 0.6, 0.8, 1.5, 2.5, 12, 15, 25]);
      const ans = rnd(12, 120) * (d < 1 ? 10 : 1);
      return { q: `${(ans * d).toLocaleString()} ÷ ${d}`, a: ans, tol: 0.001, hint: "除以小數 = 乘以倒數" };
    }
    case "growth": {
      const base = pick([80, 120, 200, 250, 400]);
      const g1 = pick([10, 15, 20, 25]);
      const g2 = pick([-10, 5, 10, 20]);
      return { q: `${base} 先成長 ${g1}%，再${g2 >= 0 ? "成長" : "下滑"} ${Math.abs(g2)}%`, a: base * (1 + g1 / 100) * (1 + g2 / 100), tol: 0.005, hint: "連乘兩個倍數" };
    }
    case "breakeven": {
      const fixed = pick([1.2, 2.4, 3.6, 6, 9]) * 1e6;
      const price = pick([150, 200, 250, 400]);
      const vc = price - pick([30, 40, 50, 60, 80]);
      return { q: `固定成本 ${(fixed / 1e6).toLocaleString()} 百萬、售價 ${price}、單位變動成本 ${vc}，損益兩平量？`, a: fixed / (price - vc), tol: 0.01, hint: "固定成本 ÷ 單位邊際貢獻" };
    }
    case "frac": {
      const [n, d] = pick([[1, 8], [3, 8], [5, 8], [1, 6], [5, 6], [1, 12], [2, 3], [7, 8], [1, 7], [3, 16]]);
      return { q: `${n}/${d} = ? %`, a: (n / d) * 100, tol: 0.01, pct: true, hint: "熟記 1/8 = 12.5%、1/6 ≈ 16.7%、1/7 ≈ 14.3%" };
    }
    case "margin": {
      const rev = rnd(20, 90) * 10;
      const m = pick([8, 12, 15, 20, 24, 30]);
      const cost = rev * (1 - m / 100);
      return { q: `營收 ${rev.toLocaleString()}、成本 ${cost.toLocaleString()}，利潤率？`, a: m, tol: 0.01, pct: true, hint: "(營收 − 成本) ÷ 營收" };
    }
    default: {
      const years = pick([3, 4, 5]);
      const mult = pick([1.5, 2, 1.3, 1.8]);
      return { q: `${years} 年從 100 成長到 ${100 * mult}，CAGR 約多少 %？`, a: (mult ** (1 / years) - 1) * 100, tol: 0.08, pct: true, hint: "72 法則或 (1+g)^n 近似；容許 ±8% 相對誤差" };
    }
  }
}

function mathDrill(area) {
  const N = 10;
  let qs = [];
  let i = 0;
  let results = [];
  let t0 = 0;
  let int = null;
  const qEl = h("div.math-q");
  const timeEl = h("span.small.muted");
  const fb = h("div.math-feedback", { "aria-live": "polite" });
  const input = h("input.math-input", { type: "text", inputmode: "decimal", placeholder: "答案", "aria-label": "答案", onkeydown: (e) => e.key === "Enter" && submit() });
  const box = h("div.sheet");
  const side = h("aside");
  area.append(h("div.drill-area", box, side));

  const intro = () => clear(box,
    h("h2", "10 題心算"),
    h("p.muted", "MBB 面試不能用計算機。練習把零拿出來、百分比拆解、損益兩平與成長率。可以輸入 1.35B、13.5億、37.5% 這種格式。"),
    h("button.btn.primary.big", { type: "button", onclick: start }, "開始"));

  function start() {
    qs = Array.from({ length: N }, makeQuestion);
    i = 0;
    results = [];
    show();
  }
  function show() {
    const q = qs[i];
    clear(box, h("div.small.muted", `第 ${i + 1} / ${N} 題`), qEl, q.unit ? h("p.small.faint", q.unit) : null, h("div.btn-row", input, h("button.btn.primary", { type: "button", onclick: submit }, "確定"), h("button.btn.ghost", { type: "button", onclick: () => submit(true) }, "跳過")), fb, timeEl);
    qEl.textContent = q.q;
    fb.textContent = "";
    fb.className = "math-feedback";
    input.value = "";
    input.focus();
    t0 = Date.now();
    clearInterval(int);
    int = setInterval(() => (timeEl.textContent = `${((Date.now() - t0) / 1000).toFixed(0)} 秒`), 500);
  }
  function submit(skip = false) {
    const q = qs[i];
    const v = skip ? NaN : parseAnswer(input.value);
    const ok = !Number.isNaN(v) && (q.tol === 0 ? Math.abs(v - q.a) < 1e-9 : Math.abs(v - q.a) <= Math.abs(q.a) * q.tol + 1e-9);
    const sec = (Date.now() - t0) / 1000;
    results.push({ q: q.q, ok, sec, answer: q.a, given: input.value });
    fb.className = `math-feedback ${ok ? "ok" : "no"}`;
    fb.textContent = ok ? `正確（${sec.toFixed(1)} 秒）` : `正確答案：${(+q.a.toFixed(2)).toLocaleString()}${q.pct ? "%" : ""}　技巧：${q.hint}`;
    clearInterval(int);
    setTimeout(() => {
      i += 1;
      if (i < N) show();
      else done();
    }, ok ? 700 : 2600);
  }
  function done() {
    const correct = results.filter((r) => r.ok).length;
    const avg = results.reduce((a, r) => a + r.sec, 0) / results.length;
    api("/api/drills/log", { method: "POST", body: { kind: "mental_math", score: Math.round((correct / N) * 50) / 10, detail: { correct, avgSec: Math.round(avg) } } }).catch(() => {});
    clear(box,
      h("h2", `答對 ${correct} / ${N}`),
      h("p.muted", `平均每題 ${avg.toFixed(1)} 秒。面試中的計算題，目標是 30 秒內講出算式並算出答案。`),
      h("table.data", h("thead", h("tr", h("th", "題目"), h("th", "你的答案"), h("th.n", "正確答案"), h("th.n", "秒"))),
        h("tbody", results.map((r) => h("tr", h("td", r.q), h("td", { style: { color: r.ok ? "var(--ok)" : "var(--redpen)" } }, r.given || "—"), h("td.n", (+r.answer.toFixed(2)).toLocaleString()), h("td.n", r.sec.toFixed(1)))))),
      h("div.btn-row", { style: { marginTop: "16px" } }, h("button.btn.primary", { type: "button", onclick: start }, "再來 10 題")));
    loadLog();
  }
  async function loadLog() {
    const log = (await api("/api/drills/log").catch(() => [])).filter((l) => l.kind === "mental_math").slice(0, 8);
    clear(side, h("h3", "最近成績"), log.length ? h("ul", { style: { paddingLeft: "18px" } }, log.map((l) => h("li.small", `${fmtDate(l.at)}：${l.detail?.correct ?? "?"}/10，平均 ${l.detail?.avgSec ?? "?"} 秒`))) : h("p.small.muted", "還沒有紀錄。"),
      h("h3", { style: { marginTop: "18px" } }, "常用技巧"),
      h("ul.small", { style: { paddingLeft: "18px" } },
        h("li", "把零拿出來：3.5M × 400 = 3.5 × 4 × 10⁸ = 14 億"),
        h("li", "百分比拆解：35% = 25% + 10%"),
        h("li", "72 法則：年成長 8% 約 9 年翻倍"),
        h("li", "損益兩平 = 固定成本 ÷（單價 − 單位變動成本）"),
        h("li", "先講算式、再算、最後講含意")));
  }
  intro();
  loadLog();
  return () => clearInterval(int);
}

// ============================================================== AI-graded text drills

const CONFIG = {
  market_sizing: {
    bank: "market_sizing", suggestSec: 300,
    label: (x) => x.question.zh,
    prompt: (x) => [h("p.small.muted", `難度 ${x.difficulty}`), h("div.video-q", { style: { fontSize: "22px" } }, x.question.zh), h("p.small.faint", x.question.en)],
    promptText: (x) => `${x.question.en}\n${x.question.zh}`,
    placeholder: "1. 釐清範圍與單位\n2. 估算邏輯（top-down 或 bottom-up，分群）\n3. 假設與數字\n4. 計算\n5. 最終答案 + sanity check（用另一種方法驗證）",
    reference: (r) => [h("h4", "參考做法"), h("ol", r.approach.map((a) => h("li", a))), h("h4", "關鍵假設"), h("ul", r.keyAssumptions.map((a) => h("li", a))), h("p", h("strong", "參考估計："), r.referenceEstimate), h("p", h("strong", "Sanity check："), r.sanityCheck)],
  },
  frameworks: {
    bank: "frameworks", suggestSec: 120,
    label: (x) => `${CASE_TYPE[x.caseType] || x.caseType}｜${x.prompt.zh.slice(0, 40)}⋯`,
    prompt: (x) => [h("span.chip.ink", CASE_TYPE[x.caseType] || x.caseType), h("div.video-q", { style: { fontSize: "20px" } }, x.prompt.zh), h("p.small.faint", x.prompt.en)],
    promptText: (x) => `${x.prompt.en}\n${x.prompt.zh}`,
    placeholder: "寫下你會怎麼拆這個問題：\n- 面向 1：子問題…\n- 面向 2：…\n- 面向 3：…\n先從哪裡開始？為什麼？（你的假設）",
    reference: (r) => [h("h4", "參考架構"), h("ul", r.idealStructure.map((a) => h("li", a))), h("h4", "客製化提示"), h("ul", r.tailoringTips.map((a) => h("li", a))), h("h4", "常見遺漏"), h("ul", r.commonMisses.map((a) => h("li", a)))],
  },
  synthesis: {
    bank: "synthesis", suggestSec: 60,
    label: (x) => x.situation.zh.slice(0, 50),
    prompt: (x) => [h("p", h("strong", "情境："), x.situation.zh), h("p.small.faint", x.situation.en), h("h4", "你已經發現的事實"), h("ul", x.findings.map((f) => h("li", f))), h("p.note", "CEO 剛走進來，只有一分鐘。給出你的建議。")],
    promptText: (x) => `Situation: ${x.situation.en}\nFindings:\n- ${x.findings.join("\n- ")}\nThe CEO walks in. Give your recommendation in under 60 seconds.`,
    placeholder: "結論先講（明確的建議）→ 三個有數字的理由 → 主要風險 → 下一步",
    voice: true,
    reference: (r) => [h("h4", "示範總結"), h("div.note.blue", md(r.modelSynthesis)), h("h4", "評分重點"), h("ul", r.rubricNotes.map((a) => h("li", a)))],
  },
  fit_stories: {
    bank: "fit_questions", suggestSec: 180,
    label: (x) => `${x.question.zh}（${x.category}）`,
    prompt: (x) => [h("span.chip", x.category), h("div.video-q", { style: { fontSize: "21px" } }, x.question.zh), h("p.small.faint", x.question.en), h("p.small.muted", `面試官想看：${x.whatTheyAssess}`)],
    promptText: (x) => `${x.question.en}\n(${x.question.zh})\nWhat they assess: ${x.whatTheyAssess}`,
    placeholder: "情境（一兩句）→ 你遇到的困難 → 你「本人」做了什麼、說了什麼 → 結果（數字）→ 學到什麼",
    voice: true,
    reference: (r) => [h("h4", "面試官會這樣追問"), h("ul", r.probes.map((a) => h("li", a))), h("p", h("strong", "評估重點："), r.whatTheyAssess)],
  },
  charts: {
    suggestSec: 120,
    label: (x) => `${x.caseTitle.zh}：${x.exhibit.title}`,
    prompt: (x) => [h("p.small.muted", x.context.zh), renderExhibit(x.exhibit, { width: 700 }), h("p", h("strong", "面試官問："), x.question)],
    promptText: (x) => `Context: ${x.context.en}\nExhibit: ${x.exhibit.title}\nQuestion: ${x.question}`,
    placeholder: "1. 這張圖在講什麼（標題、軸、單位）\n2. 最重要的發現\n3. 需要的計算\n4. 對客戶的意義（so what）\n5. 下一步想看什麼",
    reference: (r) => [r.expectedAnswer ? [h("h4", "好答案"), h("p", r.expectedAnswer)] : null, r.calculation ? [h("h4", "計算"), h("p", r.calculation)] : null, r.insight ? [h("h4", "洞察"), h("p", r.insight)] : null],
  },
};

async function textDrill(area, kind, status, cleanup) {
  const cfg = CONFIG[kind];
  const items = kind === "charts" ? await api("/api/drills/charts") : await api(`/api/drills/${cfg.bank}`);
  if (!items.length) {
    area.append(h("div.empty", "題庫還沒準備好。"));
    return;
  }
  let idx = Math.floor(Math.random() * items.length);
  const main = h("div.sheet");
  const side = h("aside");
  area.append(h("div.drill-area", main, side));
  let int = null;
  let rec = null;
  cleanup.push(() => {
    clearInterval(int);
    rec?.stop();
  });

  const select = h("select", { "aria-label": "選擇題目", onchange: (e) => { idx = Number(e.target.value); draw(); } },
    items.map((x, i) => h("option", { value: i }, cfg.label(x).slice(0, 80))));

  function draw() {
    select.value = String(idx);
    const item = items[idx];
    const ta = h("textarea", { rows: 10, placeholder: cfg.placeholder });
    const timer = h("span.num.small.muted");
    const out = h("div.grade-box");
    const t0 = Date.now();
    clearInterval(int);
    int = setInterval(() => {
      const el = (Date.now() - t0) / 1000;
      timer.textContent = `${mmss(el)}（建議 ${mmss(cfg.suggestSec)} 內）`;
      timer.style.color = el > cfg.suggestSec ? "var(--redpen)" : "";
    }, 500);
    let micBtn = null;
    if (cfg.voice && sttSupported) {
      let base = "";
      micBtn = h("button.btn.small.mic", { type: "button", onclick: () => {
        if (!rec) rec = createRecognizer({ lang: "zh-TW", onText: (f, i) => { if (f) base = `${base} ${f}`.trim(); ta.value = `${base}${i ? ` ${i}` : ""}`; }, onState: (on) => { micBtn.classList.toggle("on", on); micBtn.textContent = on ? "● 聆聽中" : "🎤 用說的"; }, onError: (m) => toast(m, "error") });
        if (rec.on) rec.stop();
        else {
          base = ta.value;
          rec.start();
        }
      } }, "🎤 用說的");
    }
    const submit = h("button.btn.primary", { type: "button", onclick: async () => {
      submit.disabled = true;
      clearInterval(int);
      rec?.stop();
      clear(out, h("p.muted", status.apiReady ? "AI 教練評分中⋯" : "載入參考答案⋯"));
      try {
        const r = await api("/api/drills/grade", { method: "POST", body: { kind, itemId: item.id, prompt: cfg.promptText(item), answer: ta.value } });
        clear(out);
        if (r.demo) {
          out.append(h("p.note", "示範模式：沒有 AI 評分，請對照下面的參考答案自我檢查。設定 Claude API 後會得到逐點回饋。"));
        } else {
          const g = r.grade;
          out.append(h("div",
            h("div", { style: { display: "flex", gap: "16px", alignItems: "baseline" } }, h("span.score-big", `${g.score}`), h("span.muted", "／5"), h("strong", g.verdict)),
            g.strengths.length ? [h("h4", "做得好"), h("ul", g.strengths.map((s) => h("li", s)))] : null,
            h("h4", "要改進"), h("ul", g.improvements.map((s) => h("li", s))),
            h("h4", "示範答案"), h("div.note.blue", md(g.modelAnswer)),
            h("p.note", { style: { marginTop: "10px" } }, h("strong", "下次練習："), g.nextTip)));
        }
        if (r.reference) out.append(h("details.fold", { open: Boolean(r.demo) }, h("summary", "題庫參考答案"), h("div", cfg.reference(r.reference))));
      } catch (e) {
        clear(out, h("p.note.red", e.message));
      }
      submit.disabled = false;
    } }, status.apiReady ? "送出評分" : "看參考答案");
    clear(main,
      h("div.filters", select, h("button.btn.small", { type: "button", onclick: () => { idx = Math.floor(Math.random() * items.length); draw(); } }, "隨機換一題")),
      cfg.prompt(item),
      h("div.btn-row", { style: { margin: "10px 0 6px" } }, h("span.small.muted", "計時："), timer),
      ta,
      h("div.btn-row", { style: { marginTop: "10px" } }, micBtn, submit),
      out,
      kind === "market_sizing" ? h("p.small.muted", { style: { marginTop: "14px" } }, h("a", { href: `#/new?firm=mastercard&format=market_sizing&case=${item.id}` }, "用這一題做一場估算面試"), "：面試官會追問你的假設，最後給報告。") : null);
  }

  async function drawSide() {
    const log = (await api("/api/drills/log").catch(() => [])).filter((l) => l.kind === kind).slice(0, 8);
    clear(side,
      h("h3", `${DRILL_NAMES[kind]}紀錄`),
      log.length ? h("ul", { style: { paddingLeft: "18px" } }, log.map((l) => h("li.small", `${fmtDate(l.at)}：${l.score ?? "—"} 分`))) : h("p.small.muted", "還沒有 AI 評分紀錄。"),
      h("p.small.muted", { style: { marginTop: "14px" } }, h("a", { href: "#/playbook/core-skills" }, "看這項技能的方法論")));
  }
  draw();
  drawSide();
}
