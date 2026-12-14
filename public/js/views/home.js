import { api, getStatus } from "../api.js";
import { h, clear, fmtDate, FORMAT, VERDICT, CASE_TYPE } from "../util.js";
import { openOnboarding } from "../onboarding.js";

export async function render(root) {
  const page = h("div.page");
  root.append(page);
  const [cases, sessions, status] = await Promise.all([
    api("/api/cases").catch(() => []),
    api("/api/sessions").catch(() => []),
    getStatus().catch(() => ({ apiReady: false })),
  ]);

  // Hero: an interviewer reading a case aloud
  const pick = cases.length ? cases[Math.floor(Math.random() * cases.length)] : null;
  const typeEl = h("div.prompt-type", { "aria-live": "off" });
  const caret = h("span.caret", { "aria-hidden": "true" });
  let timer = null;
  let promptText = "你的客戶是一家台灣的連鎖咖啡品牌。過去兩年營收持續成長，但營業利益卻下滑了將近三成。執行長想知道問題出在哪裡，以及該怎麼做。你會怎麼處理這個問題？";
  if (pick) {
    try {
      const g = await api(`/api/cases/${pick.id}/guide`);
      promptText = g.promptZh || g.prompt || promptText;
    } catch {
      /* keep default */
    }
  }
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (reduce) typeEl.append(promptText);
  else {
    let i = 0;
    const tick = () => {
      i += 1;
      typeEl.replaceChildren(promptText.slice(0, i), caret);
      if (i < promptText.length) timer = setTimeout(tick, 28 + Math.random() * 40);
    };
    tick();
  }

  const quick = [
    ["McKinsey 首輪模擬", "PEI 深挖 + 面試官主導的案子，約 50 分鐘", "#/new?firm=mckinsey"],
    ["BCG 考生主導案子", "你主導分析、主動要數據", "#/new?firm=bcg"],
    ["四大團體面試", "和 AI 隊友討論、AI 評審在旁觀察", "#/new?firm=deloitte&format=group"],
    ["書面案例＋簡報", "讀資料包、做投影片、接受 partner 挑戰", "#/new?firm=bain&format=written"],
    ["估算面試", "15 分鐘估一個市場，面試官會追問你的假設", "#/new?firm=mastercard&format=market_sizing"],
    ["10 題心算暖身", "不需要 API，隨時可以練", "#/drills/math"],
    ["一分鐘總結練習", "練習 answer-first 的建議", "#/drills/synthesis"],
  ];

  page.append(
    h("section.home-hero",
      h("div",
        h("div.ask", h("span.who", "面試官"), h("span", "正在唸今天的題目⋯⋯")),
        typeEl,
        h("div.cta",
          pick ? h("a.btn.primary.big", { href: `#/new?case=${pick.id}` }, "用這題開始面試") : null,
          h("a.btn.big", { href: "#/new" }, "選擇公司與面試形式"),
        ),
        status.apiReady
          ? h("p.small.muted", { style: { marginTop: "18px" } }, `AI 面試官已連線，使用模型 ${status.model}。`)
          : h("div.status-card.warn", { style: { marginTop: "18px", maxWidth: "64ch" } },
              h("span.status-dot", { "aria-hidden": "true" }),
              h("div",
                h("strong", "現在是示範模式"),
                h("div.small", "面試官會照固定腳本走完流程，讓你先熟悉介面。設定你自己的 Claude API 金鑰後，就會換成能即時追問、依各公司風格評分的 AI 面試官。只要設定一次。"),
                h("button.btn.small.primary", { type: "button", style: { marginTop: "10px" }, onclick: () => openOnboarding() }, "設定 API 金鑰"))),
      ),
      h("aside.home-side",
        h("h3", "今天練什麼"),
        h("ul.quick-list", quick.map(([t, d, href]) => h("li", h("a", { href }, h("strong", t), h("small", d))))),
        h("p.small.muted", `題庫目前有 ${cases.length} 個案例，也可以在「題庫」請 AI 依你指定的產業與案型產生新案例。`),
      ),
    ),
  );

  // Recent sessions + skill averages
  const evaluated = sessions.filter((s) => s.overall != null);
  const recent = sessions.slice(0, 6);
  const dimAvg = {};
  for (const s of evaluated) for (const d of s.dimensions) {
    dimAvg[d.name] = dimAvg[d.name] || [];
    dimAvg[d.name].push(d.score);
  }
  page.append(
    h("section.home-cols.home-section",
      h("div",
        h("h2", "最近的面試"),
        recent.length
          ? h("div.rows", recent.map((s) => h("div.row",
              h("div",
                h("div.title", s.caseTitle?.zh || FORMAT[s.format]?.name || "面試"),
                h("div.meta",
                  h("span.chip", s.firmName),
                  h("span.chip", FORMAT[s.format]?.name),
                  s.caseType ? h("span.chip", CASE_TYPE[s.caseType]) : null,
                  s.unfinished ? h("span.chip.red", "未完成") : null,
                  s.demo ? h("span.chip", "示範") : null,
                  h("span.small.faint", fmtDate(s.createdAt)),
                ),
              ),
              h("div.btn-row",
                s.overall != null ? h("span.chip.ink", `${s.overall.toFixed(1)}／5 ${VERDICT[s.verdict] || ""}`) : null,
                h("a.btn.small", { href: ["completed", "evaluated"].includes(s.status) ? `#/report/${s.id}` : `#/room/${s.id}` }, ["completed", "evaluated"].includes(s.status) ? "看報告" : s.unfinished ? "重新開始" : "開始"),
              ),
            )))
          : h("div.empty", "還沒有面試紀錄。從上面選一題開始第一場吧。"),
      ),
      h("div",
        h("h2", "能力概況"),
        Object.keys(dimAvg).length
          ? h("div", Object.entries(dimAvg).slice(0, 8).map(([name, arr]) => {
              const avg = arr.reduce((a, b) => a + b, 0) / arr.length;
              return h("div", { style: { marginBottom: "10px" } },
                h("div.small", { style: { display: "flex", justifyContent: "space-between" } }, h("span", name), h("strong.num", avg.toFixed(1))),
                h("div", { style: { height: "8px", background: "#e9eef6", borderRadius: "4px", overflow: "hidden" } },
                  h("i", { style: { display: "block", height: "100%", width: `${(avg / 5) * 100}%`, background: "var(--pen)", borderRadius: "0 4px 4px 0" } })));
            }))
          : h("div.empty", "完成並評分一場面試後，這裡會顯示你各項能力的平均分數。"),
      ),
    ),
  );

  return () => clearTimeout(timer);
}
