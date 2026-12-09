import { api } from "../api.js";
import { h, clear, md } from "../util.js";

export async function render(root, [slug]) {
  const index = await api("/api/playbook").catch(() => []);
  const page = h("div.page");
  root.append(page);
  if (!index.length) {
    page.append(h("h1", "方法論"), h("div.empty", "方法論文章尚未安裝（data/playbook/）。"));
    return;
  }
  const current = index.find((a) => a.slug === slug) || index[0];
  const toc = h("nav.toc", { "aria-label": "文章目錄" });
  let group = null;
  for (const a of index) {
    if (a.group !== group) {
      group = a.group;
      toc.append(h("div.firm-group", group));
    }
    toc.append(h(`a${a.slug === current.slug ? ".active" : ""}`, { href: `#/playbook/${a.slug}` }, a.title));
  }
  const article = h("article.prose", h("p.muted", "載入中⋯"));
  page.append(h("div.playbook", toc, article));
  try {
    const text = await api(`/api/playbook/${current.slug}`);
    clear(article, md(text));
    article.querySelectorAll("a[href^='http']").forEach((a) => {
      a.target = "_blank";
      a.rel = "noopener noreferrer";
    });
    const idx = index.indexOf(current);
    const next = index[idx + 1];
    if (next) article.append(h("p", { style: { marginTop: "40px" } }, h("a.btn", { href: `#/playbook/${next.slug}` }, `下一篇：${next.title}`)));
  } catch (e) {
    clear(article, h("p.note.red", e.message));
  }
}
