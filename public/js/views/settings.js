import { api, setStatus, getStatus } from "../api.js";
import { h, clear, toast, confirmDialog, md } from "../util.js";
import { refreshPill, checkUpdates, releaseNotesDialog, installUpdate } from "../main.js";
import { openOnboarding } from "../onboarding.js";
import { ttsSupported, sttSupported, speakSegments } from "../speech.js";

const EFFORT_LABEL = { low: "low（最快）", medium: "medium", high: "high", xhigh: "xhigh", max: "max（最慢、最貴）" };

export async function render(root) {
  const page = h("div.page.page-narrow");
  root.append(page);
  const [{ settings, models, efforts }, status, version] = await Promise.all([api("/api/settings"), getStatus(true), api("/api/version")]);
  const s = { ...settings };

  // ---------------------------------------------------------------- API connection
  const apiCard = h("div");
  async function drawApi(st) {
    clear(apiCard,
      st.apiReady
        ? h("div.status-card.ok",
            h("span.status-dot", { "aria-hidden": "true" }),
            h("div",
              h("strong", "已連線，AI 面試官可以使用"),
              h("div.small.muted", st.credMode === "referral" ? `使用推薦碼 ${st.referralPreview}，費用由提供推薦碼的人支付` : `金鑰 ${st.keyPreview || "（使用 ant 登入）"}　存在這台電腦的 .env`),
              h("div.small.muted", `模型 ${st.model}`)))
        : h("div.status-card.warn",
            h("span.status-dot", { "aria-hidden": "true" }),
            h("div",
              h("strong", "還沒連上 Claude"),
              h("div.small.muted", st.credStatus === "error" ? st.message : "目前是示範模式：面試官照固定腳本進行，評分只是簡易估計。設定你自己的 API 金鑰後，AI 面試官就會上線。"))),
      h("div.btn-row", { style: { marginTop: "14px" } },
        st.apiReady && st.credMode === "referral"
          ? h("button.btn", { type: "button", onclick: testConnection }, "測試連線")
          : st.apiReady
          ? [
              h("button.btn", { type: "button", onclick: () => openOnboarding({ step: 2, onDone: () => reloadStatus() }) }, "更換金鑰"),
              h("button.btn", { type: "button", onclick: testConnection }, "測試連線"),
              st.keyPreview ? h("button.btn.ghost", { type: "button", onclick: removeKey }, "移除金鑰") : null,
            ]
          : [
              h("button.btn.primary", { type: "button", onclick: () => openOnboarding({ step: 0, onDone: () => reloadStatus() }) }, "設定 API 金鑰"),
              h("button.btn", { type: "button", onclick: testConnection }, "重新檢查連線"),
            ]),
    );
  }
  async function reloadStatus() {
    const st = await getStatus(true);
    drawApi(st);
    drawReferral(st);
    refreshPill(true);
  }

  // ---------------------------------------------------------------- referral code
  const referralCard = h("div");
  function drawReferral(st) {
    if (!st.referralAvailable) {
      clear(referralCard, h("p.small.muted", "目前還沒有開放推薦碼。"));
      return;
    }
    if (st.credMode === "referral") {
      clear(referralCard,
        h("div.status-card.ok",
          h("span.status-dot", { "aria-hidden": "true" }),
          h("div",
            h("strong", `正在使用推薦碼 ${st.referralPreview}`),
            h("div.small.muted", "AI 的費用由提供推薦碼的人支付。每個推薦碼每天有使用上限。"))),
        h("div.btn-row", { style: { marginTop: "14px" } },
          h("button.btn.ghost", { type: "button", onclick: stopReferral }, "停止使用推薦碼")));
      return;
    }
    const input = h("input", { type: "text", autocomplete: "off", spellcheck: false, maxlength: 64, placeholder: "輸入推薦碼", "aria-label": "推薦碼" });
    const msg = h("div.field-msg", { role: "status" });
    const use = h("button.btn.primary", { type: "submit" }, "使用推薦碼");
    clear(referralCard,
      h("p.small", "有人給你推薦碼的話，輸入後就能直接使用 AI 面試官，不需要自己的 API 金鑰，費用由對方支付。"),
      h("form", { onsubmit: async (e) => {
        e.preventDefault();
        const code = input.value.trim();
        if (!code) return;
        use.disabled = true;
        msg.className = "field-msg busy";
        msg.textContent = "正在確認推薦碼⋯";
        try {
          const r = await api("/api/settings/referral", { method: "POST", body: { code } });
          setStatus(r);
          await reloadStatus();
          toast("推薦碼已啟用，AI 面試官可以使用了", "success");
        } catch (err) {
          msg.className = "field-msg error";
          msg.textContent = err.message;
          use.disabled = false;
          input.focus();
        }
      } }, h("div.key-row", input, use), msg),
      h("p.small.muted", st.credMode === "key" ? "使用推薦碼期間會先用推薦碼，停止使用後回到你自己的金鑰。" : null,
        "使用推薦碼時，面試內容會經過推薦碼提供者的轉發站再送到 Claude；轉發站只計算次數，不保存內容。"));
  }
  async function stopReferral() {
    const ok = await confirmDialog({
      title: "停止使用推薦碼？",
      message: "推薦碼會從這台電腦移除。有自己的 API 金鑰的話會改用你的金鑰，沒有的話回到示範模式。",
      confirmText: "停止使用",
    });
    if (!ok) return;
    const r = await api("/api/settings/referral", { method: "POST", body: { code: "" } });
    setStatus(r);
    await reloadStatus();
    toast("已停止使用推薦碼", "success");
  }
  async function testConnection(e) {
    const btn = e.currentTarget;
    btn.disabled = true;
    const r = await api("/api/settings/test", { method: "POST" }).catch((err) => ({ apiReady: false, message: err.message }));
    setStatus(r);
    await reloadStatus();
    toast(r.apiReady ? "連線正常" : r.message, r.apiReady ? "success" : "error");
    btn.disabled = false;
  }
  async function removeKey() {
    const ok = await confirmDialog({
      title: "移除 API 金鑰？",
      message: "金鑰會從這台電腦的 .env 刪除，Case Room 會回到示範模式。你的面試紀錄不受影響。",
      details: "金鑰本身仍然有效；如果不再使用，也可以到 Claude Console 把它撤銷。",
      confirmText: "移除",
      danger: true,
    });
    if (!ok) return;
    const r = await api("/api/settings/key", { method: "POST", body: { key: "" } });
    setStatus(r);
    await reloadStatus();
    toast("已移除金鑰", "success");
  }

  // ---------------------------------------------------------------- settings save
  const save = async (patch, msg = "已儲存") => {
    Object.assign(s, patch);
    try {
      await api("/api/settings", { method: "PUT", body: patch });
      toast(msg, "success");
      if (patch.model) reloadStatus();
    } catch (e) {
      toast(e.message, "error");
    }
  };
  const effortSelect = (key, label, help) => h("label.field", h("span", label),
    h("select", { onchange: (e) => save({ [key]: e.target.value }) }, efforts.map((v) => h("option", { value: v, selected: s[key] === v }, EFFORT_LABEL[v] || v))),
    help ? h("small.faint", help) : null);

  // ---------------------------------------------------------------- updates
  const updateBox = h("div");
  async function checkNow(e) {
    const btn = e?.currentTarget;
    if (btn) btn.disabled = true;
    clear(updateBox, h("p.small.muted", h("span.spinner", { "aria-hidden": "true" }), " 正在檢查⋯"));
    let info;
    try {
      info = await checkUpdates({ force: true });
    } catch (err) {
      info = { ok: false, message: err.message };
    }
    if (btn) btn.disabled = false;
    if (!info.ok) {
      clear(updateBox, h("p.small.muted", info.reason === "no-repo" ? "這份 Case Room 沒有設定更新來源。" : "目前連不上 GitHub，請稍後再試。"));
      return;
    }
    if (!info.available) {
      clear(updateBox, h("p.small", h("span.chip.ok", "已是最新版本"), info.reason === "no-release" ? h("span.muted", "　作者還沒有發布任何版本。") : null));
      return;
    }
    clear(updateBox,
      h("div.status-card.info",
        h("span.status-dot", { "aria-hidden": "true" }),
        h("div",
          h("strong", `有新版本 v${info.latest}`),
          h("div.small.muted", "更新會保留你的金鑰、面試紀錄和設定。"),
          info.notes ? h("div.prose.release-notes.small", md(info.notes.split("\n").slice(0, 8).join("\n"))) : null,
          h("div.btn-row", { style: { marginTop: "10px" } },
            h("button.btn.primary.small", { type: "button", onclick: () => installUpdate(info) }, "立即更新"),
            h("button.btn.small", { type: "button", onclick: () => releaseNotesDialog(info) }, "完整更新內容")))));
  }

  page.append(
    h("div.page-head", h("div", h("h1", "設定"), h("p", "你的 API 金鑰、面試紀錄和設定都只存在這台電腦。"))),

    h("section.sheet",
      h("h2", "Claude API 連線"),
      apiCard,
      h("details.fold.plain", { style: { marginTop: "16px" } },
        h("summary", "金鑰是什麼？會花多少錢？"),
        h("div.small",
          h("p", "Case Room 透過 Anthropic 的 Claude API 讓 AI 擔任面試官。每個人用自己的金鑰，費用直接從你在 Claude Console 儲值的額度扣，Case Room 不經手也不收費。"),
          h("p", "參考：用預設模型 Claude Opus 5.5，一場約 40 分鐘的面試大約 US$0.3，評分報告再加約 US$0.1–0.3。改用 Claude Sonnet 5.5 大約便宜一半。"),
          h("p", "進階：已經安裝 Anthropic 命令列工具的人，也可以執行 ant auth login 用瀏覽器登入，不需要金鑰，然後按「重新檢查連線」。")))),

    h("section.sheet", { style: { marginTop: "18px" } },
      h("h2", "推薦碼"),
      referralCard),

    h("section.sheet", { style: { marginTop: "18px" } },
      h("h2", "AI 模型與思考深度"),
      h("label.field", h("span", "模型"),
        h("select", { onchange: (e) => save({ model: e.target.value }) }, models.map((m) => h("option", { value: m.id, selected: s.model === m.id }, m.label))),
        h("small.faint", "預設 Claude Opus 5.5，追問與評分品質最好；Sonnet 5.5 回覆較快、費用約一半。")),
      h("div.opts-2",
        effortSelect("interviewerEffort", "面試官（即時對話）", "low 回應最快；想要更細緻的追問可以調到 medium。"),
        effortSelect("evaluatorEffort", "評分報告", "high 會更仔細核對數學和引用。"),
        effortSelect("drillEffort", "專項訓練評分"),
        effortSelect("generatorEffort", "AI 產生案例"),
        effortSelect("coachEffort", "練習模式提示")),
      h("label.check", h("input", { type: "checkbox", checked: s.enableFallbacks, onchange: (e) => save({ enableFallbacks: e.target.checked }) }),
        h("span", "模型誤判而拒絕回覆時，自動改由備援模型接手（建議開著）"))),

    h("section.sheet", { style: { marginTop: "18px" } },
      h("h2", "個人與語音"),
      h("label.field", h("span", "你的名字（面試官會用這個名字稱呼你，可以留白）"),
        h("input", { type: "text", value: s.candidateName, maxlength: 40, onchange: (e) => save({ candidateName: e.target.value }) })),
      h("p.small.muted", `語音輸入：${sttSupported ? "這個瀏覽器可以使用" : "這個瀏覽器不支援，請改用 Chrome 或 Edge"}；語音朗讀：${ttsSupported ? "可以使用" : "不支援"}。`),
      ttsSupported ? h("button.btn.small", { type: "button", onclick: () => speakSegments([{ speaker: "test", text: "你好，我是今天的面試官。Let's get started with the case." }]) }, "試聽面試官的聲音") : null),

    h("section.sheet", { style: { marginTop: "18px" } },
      h("h2", "關於與更新"),
      h("dl.firm-facts",
        h("dt", "版本"), h("dd", `v${version.version}`),
        h("dt", "作者"), h("dd", "Jesse"),
        h("dt", "原始碼"), h("dd", h("a", { href: version.homepage, target: "_blank", rel: "noopener noreferrer" }, version.homepage)),
        h("dt", "安裝方式"), h("dd", version.installType === "git" ? "git（請用 git pull 更新）" : "下載版（可自動更新）"),
        h("dt", "執行方式"), h("dd", version.backend === "python" ? "Python（新版）" : "Node.js（原本的版本，沒有新版的團體面試和報告自我檢查）")),
      h("label.check", h("input", { type: "checkbox", checked: s.autoUpdate !== false, onchange: (e) => save({ autoUpdate: e.target.checked }, e.target.checked ? "已開啟自動更新" : "已關閉自動更新") }),
        h("span", "每次開啟 Case Room 時自動檢查並安裝新版本")),
      h("div.btn-row", h("button.btn", { type: "button", onclick: checkNow }, "立即檢查更新")),
      updateBox),

    h("section.sheet", { style: { marginTop: "18px" } },
      h("h2", "資料存放位置"),
      h("p.small.muted", "都在 Case Room 資料夾裡。備份或換電腦時，複製整個 data 資料夾和 .env 檔就好；更新程式不會動到它們。"),
      h("ul.small", { style: { paddingLeft: "18px" } },
        h("li", h("code", "data/sessions/"), "：每場面試的對話、筆記和評分"),
        h("li", h("code", "data/generated/"), "：AI 產生的案例"),
        h("li", h("code", "data/drill-log.jsonl"), "：專項訓練紀錄"),
        h("li", h("code", "data/settings.json"), "：這一頁的設定"),
        h("li", h("code", ".env"), "：你的 API 金鑰或推薦碼"))),
  );
  drawApi(status);
  drawReferral(status);
}
