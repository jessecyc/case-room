// Small DOM + formatting helpers shared by all views.
import { marked } from "/vendor/marked.js";
import DOMPurify from "/vendor/purify.js";

marked.setOptions({ gfm: true, breaks: true });

/** h("div.class#id", {attrs}, ...children) */
export function h(tag, attrs, ...children) {
  const m = /^([a-z0-9]+)?((?:[.#][\w-]+)*)$/i.exec(tag) || [];
  const el = document.createElement(m[1] || "div");
  for (const part of (m[2] || "").match(/[.#][\w-]+/g) || []) {
    if (part[0] === ".") el.classList.add(part.slice(1));
    else el.id = part.slice(1);
  }
  if (attrs && (typeof attrs !== "object" || attrs instanceof Node || Array.isArray(attrs))) {
    children.unshift(attrs);
    attrs = null;
  }
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === "class") el.className += ` ${v}`;
    else if (k === "style" && typeof v === "object") Object.assign(el.style, v);
    else if (k === "html") el.innerHTML = v;
    else if (k in el && typeof v !== "string") el[k] = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

export function clear(el, ...children) {
  el.replaceChildren();
  append(el, children);
  return el;
}

export function md(text) {
  const div = document.createElement("div");
  div.innerHTML = DOMPurify.sanitize(marked.parse(String(text || "")));
  return div;
}
export function mdInline(text) {
  const span = document.createElement("span");
  span.innerHTML = DOMPurify.sanitize(marked.parseInline(String(text || "")));
  return span;
}

let toastTimer;
const TOAST_ICON = { success: "✓", error: "!", info: "i" };
/** Small status message at the bottom of the screen. kind: "success" | "error" | "" (info) */
export function toast(msg, kind = "") {
  const t = document.getElementById("toast");
  const k = kind || "info";
  t.replaceChildren(h("span.toast-icon", { "aria-hidden": "true" }, TOAST_ICON[k] || "i"), h("span", msg));
  t.className = `toast show ${k}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.className = `toast ${k}`), k === "error" ? 7000 : 3600);
}

export const mmss = (sec) => {
  const s = Math.max(0, Math.round(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

export const fmtDate = (iso) => {
  if (!iso) return "";
  const d = new Date(iso);
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

export function debounce(fn, ms) {
  let t;
  return (...a) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...a), ms);
  };
}

export function dots(n, max = 3) {
  return h("span.dots", { title: `難度 ${n}/${max}`, "aria-label": `難度 ${n}/${max}` }, ...Array.from({ length: max }, (_, i) => h(i < n ? "span" : "span.off", "●")));
}

/**
 * Modal dialog with focus trap, Escape to close and focus restore.
 * modal(content, { wide, title, onClose, dismissible }) → close()
 */
export function modal(content, { wide = false, title = null, onClose, dismissible = true } = {}) {
  const previous = document.activeElement;
  const titleId = `dlg-${Math.random().toString(36).slice(2, 8)}`;
  const close = () => {
    ov.remove();
    document.removeEventListener("keydown", onKey, true);
    previous?.focus?.({ preventScroll: true });
    onClose?.();
  };
  const onKey = (e) => {
    if (e.key === "Escape" && dismissible) {
      e.stopPropagation();
      close();
    } else if (e.key === "Tab") {
      const items = [...box.querySelectorAll("a[href], button:not([disabled]), input:not([disabled]), select, textarea, [tabindex='0']")].filter((el) => el.offsetParent !== null);
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  };
  const box = h(`div.dialog${wide ? ".wide" : ""}`, { role: "dialog", "aria-modal": "true", "aria-labelledby": title ? titleId : null },
    title || dismissible ? h("div.dialog-head",
      title ? h("h2", { id: titleId }, title) : h("span"),
      dismissible ? h("button.icon-btn", { type: "button", "aria-label": "關閉", onclick: () => close() }, "×") : null) : null,
    h("div.dialog-body", content));
  const ov = h("div.overlay", { onmousedown: (e) => dismissible && e.target === ov && close() }, box);
  document.body.append(ov);
  document.addEventListener("keydown", onKey, true);
  requestAnimationFrame(() => (box.querySelector("[autofocus], .dialog-body input, .dialog-body textarea, .dialog-actions .btn.primary, .dialog-actions .btn") || box).focus?.());
  return close;
}

/** Promise-based confirmation dialog. Resolves true when confirmed. */
export function confirmDialog({ title, message, confirmText = "確定", cancelText = "取消", danger = false, details = null }) {
  return new Promise((resolve) => {
    let answered = false;
    const done = (v) => {
      if (answered) return;
      answered = true;
      close();
      resolve(v);
    };
    const close = modal([
      typeof message === "string" ? h("p", message) : message,
      details ? h("p.small.muted", details) : null,
      h("div.dialog-actions",
        h("button.btn", { type: "button", onclick: () => done(false) }, cancelText),
        h(`button.btn${danger ? ".danger-solid" : ".primary"}`, { type: "button", onclick: () => done(true) }, confirmText)),
    ], { title, onClose: () => done(false) });
  });
}

// ------------------------------------------------------------ labels

export const FORMAT = {
  interviewer_led: { name: "面試官主導", en: "Interviewer-led", desc: "面試官依序問 4–6 題：架構、圖表、計算、腦力激盪、總結。McKinsey、Mastercard、EY 常見。" },
  candidate_led: { name: "考生主導", en: "Candidate-led", desc: "你主導分析、主動要數據、提出下一步。BCG、Oliver Wyman、L.E.K. 等多數公司。" },
  written: { name: "書面案例＋簡報", en: "Written case", desc: "先讀資料包並做投影片，再向 partner 簡報並接受挑戰。Bain、L.E.K.、OW、四大終輪。" },
  group: { name: "團體案例", en: "Group case", desc: "與 AI 隊友一起討論並報告，AI 評審在旁觀察。四大、Accenture、台灣群面。" },
  fit: { name: "行為面試", en: "Fit / PEI", desc: "只有行為題：深挖一個故事、動機、為什麼是這家公司。" },
  async_video: { name: "非同步錄影面試", en: "One-way video", desc: "螢幕出題、限時準備與作答、沒有追問。KPMG、Mastercard、HireVue。" },
  market_sizing: { name: "估算面試", en: "Market sizing", desc: "15 分鐘左右估一個市場：釐清範圍、拆解、假設、計算、驗證，面試官會追問你的假設。Mastercard、Accenture、BizOps 常見。" },
};

export const CASE_TYPE = {
  profitability: "獲利分析", market_entry: "市場進入", growth: "成長策略", pricing: "定價", mna: "併購",
  new_product: "新產品", cost_reduction: "降低成本", operations: "營運／產能", market_sizing: "市場估算",
  competitive_response: "競爭回應", private_equity: "PE 盡職調查", turnaround: "轉型重整", public_sector: "公部門",
  metrics_root_cause: "指標根因分析", data_analysis: "數據分析", digital_transformation: "數位轉型", sustainability: "永續",
};

export const STAGE = {
  opening: "開場", fit: "個人經歷", prompt: "題目與釐清", structure: "架構", analysis: "分析與計算",
  synthesis: "總結建議", qa: "你的提問", closing: "結束",
};

export function stagesFor(format, includeFit) {
  if (format === "fit") return ["opening", "fit", "qa", "closing"];
  if (format === "written") return ["opening", "prompt", "synthesis", "qa", "closing"];
  if (format === "group") return ["opening", "prompt", "analysis", "synthesis", "qa", "closing"];
  const s = ["opening", "prompt", "structure", "analysis", "synthesis", "qa", "closing"];
  if (includeFit) s.splice(1, 0, "fit");
  return s;
}

export function stageLabel(stage, format) {
  if (format === "written") return { prompt: "閱讀與準備", synthesis: "簡報與 Q&A" }[stage] || STAGE[stage];
  if (format === "group") return { prompt: "閱讀資料", analysis: "小組討論", synthesis: "小組報告", qa: "評審提問" }[stage] || STAGE[stage];
  if (format === "market_sizing") return { structure: "估算邏輯", analysis: "假設與計算", synthesis: "答案與驗證" }[stage] || STAGE[stage];
  return STAGE[stage] || stage;
}

export const VERDICT = {
  strong_pass: "強力推薦",
  pass: "通過",
  borderline: "邊緣",
  fail: "未通過",
};

export const LANG = { zh: "中文", en: "English", mixed: "中英混合" };
export const DRILL_NAMES = {
  mental_math: "心算", market_sizing: "市場估算", frameworks: "架構練習", charts: "圖表判讀",
  synthesis: "總結練習", fit_stories: "行為故事", full_case: "完整模擬面試",
};
