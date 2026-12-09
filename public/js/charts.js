// Exhibit renderer: consulting-style slides drawn as SVG (bar, groupedBar, stackedBar, line, pie,
// waterfall, table). Marks follow the data-viz spec: thin bars with 4px rounded data ends, 2px lines,
// ringed markers, 2px surface gaps, hairline grid, hover tooltips and a data-table view.
import { h } from "./util.js";

// Validated categorical palette (fixed order, never cycled).
export const PALETTE = ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#008a17", "#6a4ce2", "#ec4647"];
const POS = "#257de0";
const NEG = "#ec4647";
const TOTAL = "#4b5872";
const SVGNS = "http://www.w3.org/2000/svg";

function s(tag, attrs = {}, ...children) {
  const el = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) el.setAttribute(k, v);
  for (const c of children) if (c != null) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}

export function fmt(v) {
  if (typeof v !== "number" || Number.isNaN(v)) return String(v ?? "");
  const abs = Math.abs(v);
  const digits = abs >= 100 ? 0 : abs >= 10 ? 1 : 2;
  return v.toLocaleString("en-US", { maximumFractionDigits: digits });
}
function fmtTick(v) {
  const abs = Math.abs(v);
  if (abs >= 1e9) return `${+(v / 1e9).toFixed(1)}B`;
  if (abs >= 1e6) return `${+(v / 1e6).toFixed(1)}M`;
  if (abs >= 1e4) return `${+(v / 1e3).toFixed(0)}K`;
  return v.toLocaleString("en-US", { maximumFractionDigits: 2 });
}

function niceStep(range, count) {
  const raw = range / Math.max(1, count);
  const mag = 10 ** Math.floor(Math.log10(raw || 1));
  const n = raw / mag;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * mag;
}
function niceScale(min, max, count = 5) {
  if (min === max) {
    max = max === 0 ? 1 : max * 1.2;
    min = Math.min(0, min);
  }
  const step = niceStep(max - min, count);
  return { min: Math.floor(min / step) * step, max: Math.ceil(max / step) * step, step };
}

function textWidth(str, size = 11.5) {
  let w = 0;
  for (const ch of String(str)) w += /[⺀-￿]/.test(ch) ? size : size * 0.56;
  return w;
}
function wrapLabel(str, maxW, size = 11.5) {
  const words = String(str).split(/(\s+)/).filter((x) => x.trim());
  if (textWidth(str, size) <= maxW || words.length < 2) return [String(str)];
  const lines = [""];
  for (const w of words) {
    const cur = lines[lines.length - 1];
    if (cur && textWidth(`${cur} ${w}`, size) > maxW && lines.length < 2) lines.push(w);
    else lines[lines.length - 1] = cur ? `${cur} ${w}` : w;
  }
  return lines;
}

// rounded data-end, square at baseline
function barPath(x, y0, w, y1, r = 4) {
  const up = y1 < y0;
  const hgt = Math.abs(y1 - y0);
  const rr = Math.min(r, w / 2, hgt);
  if (hgt < 0.5) return `M${x},${y0}h${w}`;
  if (up) return `M${x},${y0}V${y1 + rr}Q${x},${y1} ${x + rr},${y1}H${x + w - rr}Q${x + w},${y1} ${x + w},${y1 + rr}V${y0}Z`;
  return `M${x},${y0}V${y1 - rr}Q${x},${y1} ${x + rr},${y1}H${x + w - rr}Q${x + w},${y1} ${x + w},${y1 - rr}V${y0}Z`;
}
function hbarPath(x0, y, x1, hgt, r = 4) {
  const w = x1 - x0;
  const rr = Math.min(r, hgt / 2, Math.abs(w));
  if (Math.abs(w) < 0.5) return `M${x0},${y}v${hgt}`;
  if (w > 0) return `M${x0},${y}H${x1 - rr}Q${x1},${y} ${x1},${y + rr}V${y + hgt - rr}Q${x1},${y + hgt} ${x1 - rr},${y + hgt}H${x0}Z`;
  return `M${x0},${y}H${x1 + rr}Q${x1},${y} ${x1},${y + rr}V${y + hgt - rr}Q${x1},${y + hgt} ${x1 + rr},${y + hgt}H${x0}Z`;
}

function attachTip(fig, el, text) {
  const show = (e) => {
    let tip = fig.querySelector(".tt");
    if (!tip) {
      tip = h("div.tt");
      fig.append(tip);
    }
    tip.textContent = text;
    const fr = fig.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    tip.style.left = `${r.left + r.width / 2 - fr.left}px`;
    tip.style.top = `${r.top - fr.top}px`;
    tip.style.display = "block";
  };
  const hide = () => {
    const tip = fig.querySelector(".tt");
    if (tip) tip.style.display = "none";
  };
  el.addEventListener("mouseenter", show);
  el.addEventListener("mouseleave", hide);
  el.addEventListener("focus", show);
  el.addEventListener("blur", hide);
  el.setAttribute("tabindex", "0");
  el.setAttribute("aria-label", text);
}

function legend(series, kind) {
  if (series.length < 2 || kind === "pie") return null;
  return h("div.legend", series.map((sr, i) => h("span", h("i", { style: { background: PALETTE[i] } }), sr.name)));
}

function dataTable(ex) {
  if (ex.kind === "table" && ex.table) {
    return h("table.data",
      h("thead", h("tr", ex.table.columns.map((c, i) => h(`th${i ? ".n" : ""}`, c)))),
      h("tbody", ex.table.rows.map((r) => h("tr", r.map((cell, i) => h(`td${i && typeof cell === "number" ? ".n" : ""}`, typeof cell === "number" ? fmt(cell) : cell))))));
  }
  return h("table.data",
    h("thead", h("tr", h("th", ""), ex.series.map((sr) => h("th.n", sr.name)))),
    h("tbody", ex.categories.map((c, ci) => h("tr", h("td", c), ex.series.map((sr) => h("td.n", fmt(sr.values[ci])))))));
}

// ------------------------------------------------------------------ chart kinds

function columnChart(fig, ex, W, stacked) {
  const cats = ex.categories;
  const series = ex.series;
  const n = cats.length;
  const unit = ex.unit ? ` ${ex.unit}` : "";
  let lo = 0;
  let hi = 0;
  if (stacked) {
    cats.forEach((_, ci) => {
      let pos = 0;
      let neg = 0;
      series.forEach((sr) => (sr.values[ci] >= 0 ? (pos += sr.values[ci]) : (neg += sr.values[ci])));
      hi = Math.max(hi, pos);
      lo = Math.min(lo, neg);
    });
  } else {
    for (const sr of series) for (const v of sr.values) {
      hi = Math.max(hi, v);
      lo = Math.min(lo, v);
    }
  }
  const sc = niceScale(lo, hi * 1.08);
  const band0 = (W - 56) / n;
  const labelLines = cats.map((c) => wrapLabel(c, band0 - 6));
  const twoLines = labelLines.some((l) => l.length > 1);
  const M = { l: 50, r: 10, t: 22, b: twoLines ? 40 : 26 };
  const H = 300;
  const pw = W - M.l - M.r;
  const ph = H - M.t - M.b;
  const y = (v) => M.t + ph - ((v - sc.min) / (sc.max - sc.min)) * ph;
  const band = pw / n;
  const svg = s("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": ex.title });
  const grid = s("g", { class: "grid" });
  for (let v = sc.min; v <= sc.max + 1e-9; v += sc.step) {
    grid.append(s("line", { x1: M.l, x2: W - M.r, y1: y(v), y2: y(v) }));
    svg.append(s("text", { x: M.l - 6, y: y(v) + 4, "text-anchor": "end" }, fmtTick(v)));
  }
  svg.prepend(grid);
  const marks = s("g");
  svg.append(marks);
  const ns = stacked ? 1 : series.length;
  const bw = Math.min(24, (band * 0.72 - (ns - 1) * 2) / ns);
  const groupW = ns * bw + (ns - 1) * 2;
  const labelEach = !stacked && n * ns <= 14;
  cats.forEach((cat, ci) => {
    const gx = M.l + band * ci + (band - groupW) / 2;
    if (stacked) {
      let pos = 0;
      let neg = 0;
      const segs = series.map((sr, si) => ({ v: sr.values[ci], si }));
      const lastPos = segs.filter((x) => x.v > 0).slice(-1)[0]?.si;
      segs.forEach(({ v, si }) => {
        const base = v >= 0 ? pos : neg;
        const top = base + v;
        if (v >= 0) pos = top;
        else neg = top;
        const y0 = y(base);
        const y1 = y(top);
        const gap = Math.abs(y1 - y0) > 3 ? 1 : 0;
        const isEnd = si === lastPos;
        const d = isEnd ? barPath(gx, y0 - gap, bw, y1) : `M${gx},${Math.min(y0, y1) + gap}h${bw}V${Math.max(y0, y1) - gap}h${-bw}Z`;
        const p = s("path", { d, fill: PALETTE[si], class: "mark" });
        marks.append(p);
        attachTip(fig, p, `${cat} · ${series[si].name}: ${fmt(v)}${unit}`);
      });
      svg.append(s("text", { x: gx + bw / 2, y: y(pos) - 6, "text-anchor": "middle", class: "v" }, fmt(series.reduce((a, sr) => a + sr.values[ci], 0))));
    } else {
      series.forEach((sr, si) => {
        const v = sr.values[ci];
        const x = gx + si * (bw + 2);
        const p = s("path", { d: barPath(x, y(Math.max(0, sc.min)), bw, y(v)), fill: PALETTE[si], class: "mark" });
        marks.append(p);
        attachTip(fig, p, `${cat}${series.length > 1 ? ` · ${sr.name}` : ""}: ${fmt(v)}${unit}`);
        if (labelEach) svg.append(s("text", { x: x + bw / 2, y: v >= 0 ? y(v) - 5 : y(v) + 13, "text-anchor": "middle", class: "v", style: ns > 2 ? "font-size:10px" : null }, fmt(v)));
      });
    }
    const lines = labelLines[ci];
    lines.forEach((ln, li) => svg.append(s("text", { x: M.l + band * ci + band / 2, y: H - M.b + 15 + li * 13, "text-anchor": "middle" }, ln)));
  });
  svg.append(s("g", { class: "axis" }, s("line", { x1: M.l, x2: W - M.r, y1: y(Math.max(0, sc.min)), y2: y(Math.max(0, sc.min)) })));
  return svg;
}

function barChartH(fig, ex, W) {
  const cats = ex.categories;
  const series = ex.series;
  const unit = ex.unit ? ` ${ex.unit}` : "";
  const labW = Math.min(210, Math.max(...cats.map((c) => textWidth(c))) + 10);
  const ns = series.length;
  const rowH = Math.max(26, ns * 16 + 10);
  const M = { l: labW + 8, r: 54, t: 8, b: 22 };
  const H = M.t + M.b + rowH * cats.length;
  const pw = W - M.l - M.r;
  let lo = 0;
  let hi = 0;
  for (const sr of series) for (const v of sr.values) {
    lo = Math.min(lo, v);
    hi = Math.max(hi, v);
  }
  const sc = niceScale(lo, hi * 1.05);
  const x = (v) => M.l + ((v - sc.min) / (sc.max - sc.min)) * pw;
  const svg = s("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": ex.title });
  const grid = s("g", { class: "grid" });
  for (let v = sc.min; v <= sc.max + 1e-9; v += sc.step) {
    grid.append(s("line", { x1: x(v), x2: x(v), y1: M.t, y2: H - M.b }));
    svg.append(s("text", { x: x(v), y: H - 6, "text-anchor": "middle" }, fmtTick(v)));
  }
  svg.append(grid);
  const bh = Math.min(16, (rowH - 10 - (ns - 1) * 2) / ns);
  cats.forEach((cat, ci) => {
    const y0 = M.t + rowH * ci + (rowH - (ns * bh + (ns - 1) * 2)) / 2;
    svg.append(s("text", { x: M.l - 8, y: M.t + rowH * ci + rowH / 2 + 4, "text-anchor": "end" }, cat));
    series.forEach((sr, si) => {
      const v = sr.values[ci];
      const yy = y0 + si * (bh + 2);
      const p = s("path", { d: hbarPath(x(0), yy, x(v), bh), fill: PALETTE[si], class: "mark" });
      svg.append(p);
      attachTip(fig, p, `${cat}${ns > 1 ? ` · ${sr.name}` : ""}: ${fmt(v)}${unit}`);
      svg.append(s("text", { x: v >= 0 ? x(v) + 5 : x(v) - 5, y: yy + bh / 2 + 4, "text-anchor": v >= 0 ? "start" : "end", class: "v" }, fmt(v)));
    });
  });
  svg.append(s("g", { class: "axis" }, s("line", { x1: x(0), x2: x(0), y1: M.t, y2: H - M.b })));
  return svg;
}

function lineChart(fig, ex, W) {
  const cats = ex.categories;
  const series = ex.series;
  const unit = ex.unit ? ` ${ex.unit}` : "";
  const all = series.flatMap((sr) => sr.values);
  let lo = Math.min(...all);
  const hi = Math.max(...all);
  if (lo >= 0 && lo < hi * 0.45) lo = 0;
  const pad = (hi - lo) * 0.08 || 1;
  const sc = niceScale(lo === 0 ? 0 : lo - pad, hi + pad);
  const endLabelW = Math.max(...series.map((sr) => textWidth(fmt(sr.values[sr.values.length - 1])))) + 14;
  const M = { l: 50, r: Math.max(24, endLabelW), t: 18, b: 26 };
  const H = 280;
  const pw = W - M.l - M.r;
  const ph = H - M.t - M.b;
  const step = cats.length > 1 ? pw / (cats.length - 1) : 0;
  const x = (i) => M.l + (cats.length > 1 ? step * i : pw / 2);
  const y = (v) => M.t + ph - ((v - sc.min) / (sc.max - sc.min)) * ph;
  const svg = s("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": ex.title });
  const grid = s("g", { class: "grid" });
  for (let v = sc.min; v <= sc.max + 1e-9; v += sc.step) {
    grid.append(s("line", { x1: M.l, x2: W - M.r, y1: y(v), y2: y(v) }));
    svg.append(s("text", { x: M.l - 6, y: y(v) + 4, "text-anchor": "end" }, fmtTick(v)));
  }
  svg.append(grid);
  const every = Math.ceil(cats.length / 10);
  cats.forEach((c, i) => {
    if (i % every === 0 || i === cats.length - 1) svg.append(s("text", { x: x(i), y: H - 8, "text-anchor": "middle" }, c));
  });
  series.forEach((sr, si) => {
    const d = sr.values.map((v, i) => `${i ? "L" : "M"}${x(i)},${y(v)}`).join("");
    svg.append(s("path", { d, fill: "none", stroke: PALETTE[si], "stroke-width": 2, "stroke-linejoin": "round", "stroke-linecap": "round" }));
  });
  series.forEach((sr, si) => {
    sr.values.forEach((v, i) => {
      const dot = s("circle", { cx: x(i), cy: y(v), r: 4, fill: PALETTE[si], stroke: "#fff", "stroke-width": 2, class: "mark" });
      svg.append(dot);
      const hit = s("circle", { cx: x(i), cy: y(v), r: 11, fill: "transparent", class: "hit" });
      svg.append(hit);
      attachTip(fig, hit, `${cats[i]}${series.length > 1 ? ` · ${sr.name}` : ""}: ${fmt(v)}${unit}`);
    });
    const last = sr.values.length - 1;
    svg.append(s("text", { x: x(last) + 8, y: y(sr.values[last]) + 4, class: "v" }, fmt(sr.values[last])));
  });
  return svg;
}

function pieChart(fig, ex, W) {
  const vals = ex.series[0].values;
  const total = vals.reduce((a, b) => a + b, 0) || 1;
  const H = 260;
  const cx = W / 2;
  const cy = H / 2;
  const R = 92;
  const r0 = 54;
  const svg = s("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": ex.title });
  let a = -Math.PI / 2;
  const unit = ex.unit ? ` ${ex.unit}` : "";
  vals.forEach((v, i) => {
    const frac = v / total;
    const a1 = a + frac * Math.PI * 2;
    const large = a1 - a > Math.PI ? 1 : 0;
    const p = (ang, rad) => `${cx + rad * Math.cos(ang)},${cy + rad * Math.sin(ang)}`;
    const d = `M${p(a, R)}A${R},${R} 0 ${large} 1 ${p(a1, R)}L${p(a1, r0)}A${r0},${r0} 0 ${large} 0 ${p(a, r0)}Z`;
    const path = s("path", { d, fill: PALETTE[i % PALETTE.length], stroke: "#fff", "stroke-width": 2, class: "mark" });
    svg.append(path);
    attachTip(fig, path, `${ex.categories[i]}: ${fmt(v)}${unit}（${(frac * 100).toFixed(1)}%）`);
    const mid = (a + a1) / 2;
    const lx = cx + (R + 14) * Math.cos(mid);
    const ly = cy + (R + 14) * Math.sin(mid);
    const anchor = Math.cos(mid) > 0.15 ? "start" : Math.cos(mid) < -0.15 ? "end" : "middle";
    if (frac >= 0.03) {
      svg.append(s("text", { x: lx, y: ly, "text-anchor": anchor, class: "v" }, `${ex.categories[i]}`));
      svg.append(s("text", { x: lx, y: ly + 13, "text-anchor": anchor }, `${fmt(v)}${ex.unit === "%" ? "%" : ""} · ${(frac * 100).toFixed(0)}%`));
    }
    a = a1;
  });
  return svg;
}

function waterfallChart(fig, ex, W) {
  const cats = ex.categories;
  const vals = ex.series[0].values;
  const totals = new Set(Array.isArray(ex.totals) ? ex.totals : [0, vals.length - 1]);
  const unit = ex.unit ? ` ${ex.unit}` : "";
  // compute floating bars
  let run = 0;
  const bars = vals.map((v, i) => {
    if (totals.has(i)) {
      run = v;
      return { from: 0, to: v, kind: "total", v };
    }
    const from = run;
    run += v;
    return { from, to: run, kind: v >= 0 ? "up" : "down", v };
  });
  const lo = Math.min(0, ...bars.map((b) => Math.min(b.from, b.to)));
  const hi = Math.max(...bars.map((b) => Math.max(b.from, b.to)));
  const sc = niceScale(lo, hi * 1.08);
  const n = cats.length;
  const band0 = (W - 56) / n;
  const labelLines = cats.map((c) => wrapLabel(c, band0 - 4));
  const twoLines = labelLines.some((l) => l.length > 1);
  const M = { l: 50, r: 10, t: 20, b: twoLines ? 40 : 26 };
  const H = 300;
  const pw = W - M.l - M.r;
  const ph = H - M.t - M.b;
  const y = (v) => M.t + ph - ((v - sc.min) / (sc.max - sc.min)) * ph;
  const band = pw / n;
  const bw = Math.min(30, band * 0.6);
  const svg = s("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": ex.title });
  const grid = s("g", { class: "grid" });
  for (let v = sc.min; v <= sc.max + 1e-9; v += sc.step) {
    grid.append(s("line", { x1: M.l, x2: W - M.r, y1: y(v), y2: y(v) }));
    svg.append(s("text", { x: M.l - 6, y: y(v) + 4, "text-anchor": "end" }, fmtTick(v)));
  }
  svg.append(grid);
  bars.forEach((b, i) => {
    const x = M.l + band * i + (band - bw) / 2;
    const color = b.kind === "total" ? TOTAL : b.kind === "up" ? POS : NEG;
    const top = Math.min(y(b.from), y(b.to));
    const hgt = Math.max(1, Math.abs(y(b.from) - y(b.to)));
    const r = s("rect", { x, y: top, width: bw, height: hgt, rx: 2, fill: color, class: "mark" });
    svg.append(r);
    attachTip(fig, r, `${cats[i]}: ${b.kind === "total" ? "" : b.v >= 0 ? "+" : ""}${fmt(b.v)}${unit}`);
    svg.append(s("text", { x: x + bw / 2, y: top - 5, "text-anchor": "middle", class: "v" }, `${b.kind === "total" ? "" : b.v >= 0 ? "+" : ""}${fmt(b.v)}`));
    if (i < bars.length - 1) {
      const nx = M.l + band * (i + 1) + (band - bw) / 2;
      svg.append(s("line", { x1: x + bw, x2: nx, y1: y(b.to), y2: y(b.to), stroke: "#b9c3ce", "stroke-width": 1 }));
    }
    labelLines[i].forEach((ln, li) => svg.append(s("text", { x: M.l + band * i + band / 2, y: H - M.b + 15 + li * 13, "text-anchor": "middle" }, ln)));
  });
  svg.append(s("g", { class: "axis" }, s("line", { x1: M.l, x2: W - M.r, y1: y(0), y2: y(0) })));
  return svg;
}

/**
 * Render an exhibit as a slide.
 * @param {object} ex exhibit data
 * @param {{index?: number, width?: number, compact?: boolean}} opts
 */
export function renderExhibit(ex, opts = {}) {
  const W = Math.round(Math.max(360, Math.min(780, opts.width || 560)));
  const fig = h("figure.exhibit", { style: { margin: "0 0 14px" } });
  const body = h("div.ex-chart");
  let showingTable = ex.kind === "table";
  const toggle = ex.kind === "table" ? null : h("button.btn.small.ghost", { type: "button", onclick: () => {
    showingTable = !showingTable;
    toggle.textContent = showingTable ? "圖表" : "資料表";
    draw();
  } }, "資料表");
  const draw = () => {
    body.replaceChildren();
    if (showingTable) {
      body.append(h("div", { style: { overflowX: "auto" } }, dataTable(ex)));
      return;
    }
    try {
      let svg;
      if (ex.kind === "bar" && ex.horizontal) svg = barChartH(fig, ex, W);
      else if (ex.kind === "bar" || ex.kind === "groupedBar") svg = ex.horizontal ? barChartH(fig, ex, W) : columnChart(fig, ex, W, false);
      else if (ex.kind === "stackedBar") svg = columnChart(fig, ex, W, true);
      else if (ex.kind === "line") svg = lineChart(fig, ex, W);
      else if (ex.kind === "pie") svg = pieChart(fig, ex, W);
      else if (ex.kind === "waterfall") svg = waterfallChart(fig, ex, W);
      body.append(svg || dataTable(ex));
    } catch (e) {
      console.warn("chart failed, showing table", e);
      body.append(dataTable(ex));
    }
  };
  draw();
  const foot = [ex.source ? `Source: ${ex.source}` : null, ex.note ? `Note: ${ex.note}` : null].filter(Boolean).join("　");
  const parts = [
    toggle ? h("div.ex-tools", toggle) : null,
    h("div.ex-label", opts.index != null ? `Exhibit ${opts.index}` : "Exhibit"),
    h("div.ex-title", ex.title),
    ex.unit ? h("div.ex-unit", `Unit: ${ex.unit}`) : null,
    ex.kind !== "table" ? legend(ex.series || [], ex.kind) : null,
    body,
    foot ? h("div.ex-foot", foot) : null,
  ];
  fig.append(...parts.filter(Boolean));
  return fig;
}
