// First-run setup: walks a new user through getting their own Claude API key and saving it once.
import { api, setStatus, getStatus } from "./api.js";
import { h, clear, modal } from "./util.js";

const KEYS_URL = "https://platform.claude.com/settings/keys";
const BILLING_URL = "https://platform.claude.com/settings/billing";
const DISMISSED = "caseroom.onboarding.dismissed";
const STEPS = ["歡迎", "取得金鑰", "貼上金鑰", "完成"];

/** Show the wizard on first visit when no key is configured. */
export function maybeShowOnboarding(status) {
  if (status?.apiReady) return;
  if (localStorage.getItem(DISMISSED)) return;
  if (location.hash.startsWith("#/room/")) return;
  openOnboarding();
}

export function openOnboarding({ step = 0, onDone } = {}) {
  let current = step;
  const body = h("div.wizard");
  const close = modal(body, {
    title: "設定 AI 面試官",
    onClose: () => {
      if (current < 3) localStorage.setItem(DISMISSED, "1");
    },
  });

  const progress = () => h("ol.wizard-steps", { "aria-label": "設定步驟" },
    STEPS.map((label, i) => h(`li${i === current ? ".now" : i < current ? ".done" : ""}`, { "aria-current": i === current ? "step" : null }, label)));

  const go = (i) => {
    current = i;
    draw();
  };
  let referralAvailable = false;
  getStatus().then((st) => {
    referralAvailable = Boolean(st?.referralAvailable);
    if (current === 0) draw();
  }).catch(() => {});

  function draw() {
    // The referral pane (4) sits outside the numbered steps.
    clear(body, current === 4 ? null : progress(), [welcome, getKey, pasteKey, finished, referralPane][current]());
  }

  function referralPane() {
    const input = h("input.key-input", { type: "text", autocomplete: "off", spellcheck: false, maxlength: 64, placeholder: "推薦碼", "aria-label": "推薦碼", autofocus: true });
    const msg = h("div.field-msg", { role: "status" });
    const save = h("button.btn.primary", { type: "submit" }, "使用推薦碼");
    setTimeout(() => input.focus(), 0); // autofocus does not fire for content swapped into an open dialog
    return h("div.wizard-pane",
      h("form", { onsubmit: async (e) => {
        e.preventDefault();
        const code = input.value.trim();
        if (!code) return;
        save.disabled = true;
        msg.className = "field-msg busy";
        msg.textContent = "正在確認推薦碼⋯";
        try {
          const r = await api("/api/settings/referral", { method: "POST", body: { code } });
          setStatus(r);
          const { refreshPill } = await import("./main.js");
          refreshPill(true);
          go(3);
        } catch (err) {
          msg.className = "field-msg error";
          msg.textContent = err.message;
          save.disabled = false;
          input.focus();
        }
      } },
        h("p", "有人給你推薦碼的話，輸入後就能直接使用 AI 面試官，費用由對方支付，你不需要自己的 API 金鑰。"),
        h("label.field", h("span", "推薦碼"), input),
        msg,
        h("p.small.muted", "使用推薦碼時，面試內容會經過推薦碼提供者的轉發站再送到 Claude。之後想改用自己的金鑰，到「設定」停止使用推薦碼就好。"),
        h("div.dialog-actions",
          h("button.btn.ghost", { type: "button", onclick: () => go(0) }, "上一步"),
          save)));
  }

  function welcome() {
    return h("div.wizard-pane",
      h("p.lead", "Case Room 用 Claude 擔任你的面試官、團體面試的隊友和評分者。要讓它上線，你需要一把自己的 Claude API 金鑰，只要設定這一次。"),
      h("ul.checklist",
        h("li", "金鑰只存在你這台電腦，不會上傳到任何地方。"),
        h("li", "使用 AI 的費用由你自己的 Claude 帳戶支付。一場 40 分鐘的面試加評分報告，用預設模型大約 US$0.3–0.6。"),
        h("li", "還沒準備好也沒關係，可以先用「示範模式」看看整個流程（面試官照固定腳本走）。")),
      referralAvailable ? h("p.small", "有推薦碼？", h("button.btn.small.ghost", { type: "button", onclick: () => go(4) }, "輸入推薦碼")) : null,
      h("div.dialog-actions",
        h("button.btn", { type: "button", onclick: () => { localStorage.setItem(DISMISSED, "1"); close(); } }, "先用示範模式看看"),
        h("button.btn.primary", { type: "button", autofocus: true, onclick: () => go(1) }, "開始設定")));
  }

  function getKey() {
    return h("div.wizard-pane",
      h("p", "到 Claude Console 建立金鑰，大約 3 分鐘："),
      h("ol.howto",
        h("li", h("strong", "登入 Claude Console。"), " 沒有帳號就用 email 註冊。注意這和你平常聊天用的 claude.ai 是不同帳號，費用也分開計算。"),
        h("li", h("strong", "儲值。"), " 在 ", h("a", { href: BILLING_URL, target: "_blank", rel: "noopener noreferrer" }, "Billing 頁面"), " 加入付款方式並購買額度（金額自己決定，練習用 US$5 就能做很多場）。"),
        h("li", h("strong", "建立金鑰。"), " 在 API Keys 頁面按「Create Key」，名稱可以填 Case Room。"),
        h("li", h("strong", "複製金鑰。"), " 金鑰以 sk-ant- 開頭，只會完整顯示這一次，記得先複製起來。")),
      h("a.btn.wide-btn", { href: KEYS_URL, target: "_blank", rel: "noopener noreferrer" }, "打開 Claude Console 的金鑰頁面（新分頁）"),
      h("div.dialog-actions",
        h("button.btn.ghost", { type: "button", onclick: () => go(0) }, "上一步"),
        h("button.btn.primary", { type: "button", onclick: () => go(2) }, "我已經複製好金鑰")));
  }

  function pasteKey() {
    const input = h("input.key-input", { type: "password", autocomplete: "off", spellcheck: false, placeholder: "sk-ant-api03-…", "aria-label": "Claude API 金鑰", autofocus: true });
    const reveal = h("button.btn.small.ghost", { type: "button", onclick: () => {
      input.type = input.type === "password" ? "text" : "password";
      reveal.textContent = input.type === "password" ? "顯示" : "隱藏";
    } }, "顯示");
    const msg = h("div.field-msg", { role: "status" });
    const save = h("button.btn.primary", { type: "submit" }, "驗證並儲存");
    const form = h("form", { onsubmit: async (e) => {
      e.preventDefault();
      const key = input.value.trim().replace(/\s+/g, "");
      if (!key) return showError("請先貼上金鑰。");
      if (!key.startsWith("sk-ant-")) return showError("這看起來不是 Claude API 金鑰。金鑰應該以 sk-ant- 開頭，請確認有完整複製。");
      save.disabled = true;
      input.disabled = true;
      msg.className = "field-msg busy";
      msg.textContent = "正在連線 Claude 驗證金鑰⋯";
      try {
        const r = await api("/api/settings/key", { method: "POST", body: { key } });
        setStatus(r);
        if (r.apiReady) {
          const { refreshPill } = await import("./main.js");
          refreshPill(true);
          go(3);
          return;
        }
        showError(r.message || "金鑰無法使用，請再確認一次。");
      } catch (err) {
        showError(err.message);
      }
      save.disabled = false;
      input.disabled = false;
      input.focus();
    } },
      h("label.field", h("span", "你的 Claude API 金鑰"), h("div.key-row", input, reveal)),
      msg,
      h("p.small.muted", "金鑰會存在這台電腦 Case Room 資料夾裡的 .env 檔。之後開啟 Case Room、更新到新版本都會沿用，不用再輸入。"),
      h("div.dialog-actions",
        h("button.btn.ghost", { type: "button", onclick: () => go(1) }, "上一步"),
        save));
    function showError(text) {
      msg.className = "field-msg error";
      msg.textContent = text;
    }
    return h("div.wizard-pane", form);
  }

  function finished() {
    localStorage.removeItem(DISMISSED);
    onDone?.();
    return h("div.wizard-pane.center",
      h("div.done-mark", { "aria-hidden": "true" }, "✓"),
      h("h3", "AI 面試官已經上線"),
      h("p.muted", "已經存在你的電腦，下次開啟會自動使用。想換金鑰、推薦碼或模型，隨時到「設定」。"),
      h("div.dialog-actions.center",
        h("a.btn", { href: "#/playbook/practice-plan", onclick: () => close() }, "先看練習建議"),
        h("a.btn.primary", { href: "#/new", autofocus: true, onclick: () => close() }, "開始第一場面試")));
  }

  draw();
  return close;
}
