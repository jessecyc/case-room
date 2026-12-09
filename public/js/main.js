// App shell: hash router, API status pill, first-run setup, update notice and footer.
import { api, getStatus } from "./api.js";
import { h, clear, md, modal, confirmDialog, toast } from "./util.js";
import { maybeShowOnboarding } from "./onboarding.js";

const routes = [
  [/^\/?$/, () => import("./views/home.js"), "home"],
  [/^\/new$/, () => import("./views/setup.js"), "new"],
  [/^\/room\/([\w-]+)$/, () => import("./views/room.js"), "new"],
  [/^\/report\/([\w-]+)$/, () => import("./views/report.js"), "history"],
  [/^\/library$/, () => import("./views/library.js"), "library"],
  [/^\/drills(?:\/([\w-]+))?$/, () => import("./views/drills.js"), "drills"],
  [/^\/playbook(?:\/([\w-]+))?$/, () => import("./views/playbook.js"), "playbook"],
  [/^\/history$/, () => import("./views/history.js"), "history"],
  [/^\/settings$/, () => import("./views/settings.js"), "settings"],
];

let cleanup = null;
let navToken = 0;
export let appVersion = null;

function parseHash() {
  const raw = location.hash.replace(/^#/, "") || "/";
  const [path, qs] = raw.split("?");
  return { path, query: Object.fromEntries(new URLSearchParams(qs || "")) };
}

async function navigate() {
  const token = ++navToken;
  const { path, query } = parseHash();
  const app = document.getElementById("app");
  if (typeof cleanup === "function") {
    try {
      cleanup();
    } catch (e) {
      console.warn(e);
    }
  }
  cleanup = null;
  let match = null;
  for (const [re, load, nav] of routes) {
    const m = re.exec(path);
    if (m) {
      match = { load, nav, params: m.slice(1) };
      break;
    }
  }
  document.querySelectorAll("[data-nav]").forEach((a) => {
    const on = Boolean(match && a.dataset.nav === match.nav);
    a.classList.toggle("active", on);
    if (on) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  });
  document.body.classList.toggle("in-room", path.startsWith("/room/"));
  if (!match) {
    clear(app, h("div.page", h("div.empty-state", h("h1", "找不到這個頁面"), h("p.muted", "網址可能打錯了，或這個頁面已經不存在。"), h("a.btn.primary", { href: "#/" }, "回首頁"))));
    return;
  }
  // show a quiet loading state only if the page takes a moment
  const loadingTimer = setTimeout(() => {
    if (token === navToken) clear(app, h("div.page-loading", { role: "status" }, h("span.spinner", { "aria-hidden": "true" }), "載入中"));
  }, 180);
  try {
    const mod = await match.load();
    if (token !== navToken) return;
    const holder = document.createDocumentFragment();
    const tmp = h("div");
    const result = await mod.render(tmp, match.params, query);
    clearTimeout(loadingTimer);
    if (token !== navToken) {
      if (typeof result === "function") result();
      return;
    }
    holder.append(...tmp.childNodes);
    clear(app, holder);
    cleanup = result;
    app.focus({ preventScroll: true });
    if (!path.startsWith("/room")) window.scrollTo(0, 0);
  } catch (e) {
    clearTimeout(loadingTimer);
    console.error(e);
    if (token !== navToken) return;
    clear(app, h("div.page", h("div.empty-state",
      h("h1", "這個頁面載入失敗"),
      h("p.muted", /fetch|network/i.test(e.message) ? "連不到 Case Room 的伺服器。請確認啟動視窗還開著，然後重新整理這個頁面。" : e.message),
      h("div.btn-row", { style: { justifyContent: "center" } }, h("button.btn.primary", { type: "button", onclick: () => location.reload() }, "重新整理"), h("a.btn", { href: "#/" }, "回首頁")))));
  }
}

export async function refreshPill(force = false) {
  const pill = document.getElementById("api-pill");
  try {
    const s = await getStatus(force);
    pill.className = `api-pill ${s.apiReady ? "ok" : "demo"}`;
    pill.textContent = s.apiReady ? "AI 面試官已連線" : "示範模式：尚未設定金鑰";
    pill.title = s.apiReady ? s.message || "" : "點這裡設定你的 Claude API 金鑰";
    return s;
  } catch {
    pill.className = "api-pill off";
    pill.textContent = "伺服器未回應";
    return null;
  }
}

// ------------------------------------------------------------------ updates

const SKIPPED = "caseroom.update.skipped";

export async function checkUpdates({ force = false } = {}) {
  return api(`/api/update${force ? "?force=1" : ""}`);
}

export function releaseNotesDialog(info) {
  const close = modal([
    h("p.small.muted", `目前版本 v${info.current}　最新版本 v${info.latest}${info.publishedAt ? `　發布於 ${new Date(info.publishedAt).toLocaleDateString("zh-TW")}` : ""}`),
    h("div.prose.release-notes", info.notes ? md(info.notes) : h("p", "這個版本沒有附上說明。")),
    h("div.dialog-actions",
      info.url ? h("a.btn.ghost", { href: info.url, target: "_blank", rel: "noopener noreferrer" }, "在 GitHub 查看") : null,
      h("button.btn", { type: "button", onclick: () => close() }, "稍後"),
      h("button.btn.primary", { type: "button", onclick: () => { close(); installUpdate(info); } }, "立即更新")),
  ], { title: `Case Room v${info.latest} 有什麼新東西`, wide: true });
}

export async function installUpdate(info) {
  if (info.installType === "git") {
    modal([h("p", "你的 Case Room 是用 git 下載的。請在 Case Room 資料夾執行下面的指令更新，再重新開啟："), h("pre.outline", "git pull\nnpm install"), h("div.dialog-actions", h("button.btn.primary", { type: "button", onclick: () => document.querySelector(".overlay")?.remove() }, "知道了"))], { title: "用 git 更新" });
    return;
  }
  const ok = await confirmDialog({
    title: `更新到 v${info.latest}？`,
    message: "更新大約需要幾秒到一分鐘，完成後網頁會自動重新載入。",
    details: "你的金鑰、面試紀錄和設定都會保留。如果正在面試，請先結束或儲存，更新會讓進行中的面試變成「未完成」。",
    confirmText: "開始更新",
  });
  if (!ok) return;
  const status = h("p", "正在下載並安裝更新⋯");
  const closeProgress = modal([h("div.center", h("span.spinner.big", { "aria-hidden": "true" }), status)], { title: "更新中", dismissible: false });
  try {
    const r = await api("/api/update/apply", { method: "POST" });
    if (!r.updated) {
      closeProgress();
      toast(r.message || "已經是最新版本。", "success");
      return;
    }
    if (!r.restarting) {
      closeProgress();
      modal([h("p", `已經下載好 v${r.version}。請關閉 Case Room 的視窗，再重新開啟一次就會使用新版本。`), h("div.dialog-actions", h("button.btn.primary", { type: "button", onclick: () => document.querySelector(".overlay")?.remove() }, "知道了"))], { title: "更新完成" });
      return;
    }
    status.textContent = `已安裝 v${r.version}，正在重新啟動⋯`;
    const until = Date.now() + 90000;
    await new Promise((res) => setTimeout(res, 1500));
    while (Date.now() < until) {
      try {
        const v = await api("/api/version");
        if (v.version === r.version) {
          location.reload();
          return;
        }
      } catch {
        /* server restarting */
      }
      await new Promise((res) => setTimeout(res, 1000));
    }
    status.textContent = "重新啟動花得比較久，請稍候再重新整理頁面。";
  } catch (e) {
    closeProgress();
    toast(`更新失敗：${e.message}`, "error");
  }
}

async function updateBanner() {
  let info;
  try {
    info = await checkUpdates();
  } catch {
    return;
  }
  if (!info?.available || localStorage.getItem(SKIPPED) === info.latest) return;
  const bar = document.getElementById("app-banner");
  clear(bar,
    h("span", h("strong", `Case Room v${info.latest} 已推出。`), " 更新後會保留你的金鑰和所有紀錄。"),
    h("span.banner-actions",
      h("button.btn.small.ghost", { type: "button", onclick: () => releaseNotesDialog(info) }, "看更新內容"),
      h("button.btn.small.primary", { type: "button", onclick: () => installUpdate(info) }, "立即更新"),
      h("button.icon-btn", { type: "button", "aria-label": "這個版本先不要提醒", title: "這個版本先不要提醒", onclick: () => {
        localStorage.setItem(SKIPPED, info.latest);
        bar.hidden = true;
      } }, "×")));
  bar.hidden = false;
}

async function footer() {
  try {
    const v = await api("/api/version");
    appVersion = v.version;
    const repo = v.homepage || "https://github.com/jessecyc/case-room";
    clear(document.getElementById("footer"),
      h("span", `Case Room v${v.version}`),
      h("span", "由 Jesse 製作"),
      h("a", { href: `${repo}#readme`, target: "_blank", rel: "noopener noreferrer" }, "使用說明"),
      h("a", { href: `${repo}/issues`, target: "_blank", rel: "noopener noreferrer" }, "回報問題"),
      h("a", { href: "#/settings" }, "檢查更新"));
  } catch {
    /* footer is optional */
  }
}

window.addEventListener("hashchange", navigate);
navigate();
footer();
refreshPill().then((s) => {
  maybeShowOnboarding(s);
  updateBanner();
});
