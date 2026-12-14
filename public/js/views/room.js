import { api, stream } from "../api.js";
import { h, clear, md, toast, mmss, modal, confirmDialog, debounce, FORMAT, LANG, stagesFor, stageLabel } from "../util.js";
import { renderExhibit } from "../charts.js";
import { sttSupported, ttsSupported, createRecognizer, speakSegments, stopSpeaking } from "../speech.js";

export async function render(root, [id]) {
  let session0 = await api(`/api/sessions/${id}`);
  // An interview that was started but never finished counts as never started: it restarts from zero.
  let restarted = null;
  if (session0.unfinished) {
    const prevCase = session0.caseInfo?.id;
    session0 = await api(`/api/sessions/${id}/restart`, { method: "POST" });
    sessionStorage.removeItem(`timer:${id}`);
    restarted = { newCase: Boolean(prevCase && session0.caseInfo?.id !== prevCase) };
  }
  if (session0.config.format === "async_video") return renderAsync(root, session0);
  return renderLive(root, session0, restarted);
}

// =============================================================================================
// Live interview (interviewer-led, candidate-led, written, group, fit)
// =============================================================================================

function renderLive(root, session0, restarted = null) {
  let session = session0;
  const id = session.id;
  const fmt = session.config.format;
  const st = {
    busy: false,
    tts: sessionStorage.getItem(`voice:${id}`) === "1" || false,
    timer: null,
    padTab: fmt === "written" && session.phase === "prep" ? "pack" : "notes",
    unseenExhibits: 0,
    padOpen: false,
    error: "",
    ended: ["completed", "evaluated"].includes(session.status),
  };
  let clockInt = null;
  let timerInt = null;
  let recognizer = null;
  let micBase = "";

  // ---------------------------------------------------------------- layout
  const rail = h("aside.room-rail", { "aria-label": "面試進度" });
  const bar = h("div.room-bar");
  const transcriptEl = h("div.transcript", { "aria-live": "polite" });
  const composer = h("div.composer");
  const padTabs = h("div.pad-tabs", { role: "tablist" });
  const padBody = h("div.pad-body");
  const padFoot = h("div.pad-foot");
  const pad = h("section.room-pad", { "aria-label": "筆記與資料" }, padTabs, padBody, padFoot);
  const room = h("div.room", rail, h("section.room-main", bar, transcriptEl, composer), pad);
  root.append(room);

  const textarea = h("textarea", {
    placeholder: "輸入你的回答⋯（Enter 送出，Shift+Enter 換行）",
    "aria-label": "你的回答",
    onkeydown: (e) => {
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        send("message");
      }
    },
  });
  const notesArea = h("textarea.notes-area.gridpaper", {
    "aria-label": "筆記",
    placeholder: "這是你的筆記紙。\n寫下題目重點、架構、算式⋯\n（按 Tab 縮排；可以用「展示給面試官」把筆記翻給面試官看）",
    value: session.pad?.notes || "",
    oninput: () => saveNotes(),
    onkeydown: (e) => {
      if (e.key === "Tab") {
        e.preventDefault();
        const { selectionStart: a, selectionEnd: b, value } = notesArea;
        notesArea.value = `${value.slice(0, a)}  ${value.slice(b)}`;
        notesArea.selectionStart = notesArea.selectionEnd = a + 2;
        saveNotes();
      }
    },
  });
  let slides = session.pad?.slides?.length ? session.pad.slides : [
    { title: "", bullets: "" }, { title: "", bullets: "" }, { title: "", bullets: "" },
  ];
  const saveNotes = debounce(() => api(`/api/sessions/${id}/pad`, { method: "PUT", body: { notes: notesArea.value } }).catch(() => {}), 1200);
  const saveSlides = debounce(() => api(`/api/sessions/${id}/pad`, { method: "PUT", body: { slides } }).catch(() => {}), 1200);

  // ---------------------------------------------------------------- rail
  function drawRail() {
    const stages = stagesFor(fmt, session.config.includeFit);
    const reached = new Set(session.stageLog.map((l) => l.stage));
    const curIdx = stages.indexOf(session.stage);
    clear(rail,
      h("ol.stages", stages.map((s, i) => h(`li${s === session.stage && !st.ended ? ".now" : (i < curIdx || reached.has(s)) && s !== session.stage ? ".done" : ""}`, stageLabel(s, fmt)))),
      h("div.rail-card",
        h("strong", session.persona.name),
        `${session.persona.title}`, h("br"), `${session.firm.name}`, h("br"), h("span.faint", session.persona.office)),
      h("div.rail-card",
        h("div", FORMAT[fmt].name),
        h("div", `${LANG[session.config.language]}・${session.config.mode === "practice" ? "練習模式" : "實戰模式"}`),
        h("div", session.config.round === "final" ? "終輪（Partner）" : "首輪"),
        session.caseInfo?.title ? h("div", { style: { marginTop: "6px", color: "var(--ink)" } }, session.caseInfo.title.zh) : h("div.faint", "隨機案例"),
        session.demo ? h("div", { style: { marginTop: "8px" } }, h("span.chip.hl", "示範模式")) : null,
      ),
    );
  }

  // ---------------------------------------------------------------- top bar
  const clockEl = h("span.clock", { title: "已進行時間 ／ 預計時長" });
  const ttsBtn = h("button.btn.small", { type: "button", "aria-pressed": String(st.tts), disabled: !ttsSupported, onclick: () => {
    st.tts = !st.tts;
    ttsBtn.classList.toggle("on", st.tts);
    ttsBtn.setAttribute("aria-pressed", String(st.tts));
    if (!st.tts) stopSpeaking();
    sessionStorage.setItem(`voice:${id}`, st.tts ? "1" : "0");
  } }, "語音朗讀");
  ttsBtn.classList.toggle("on", st.tts);
  const hintBtn = h("button.btn.small", { type: "button", onclick: askHint }, "提示");
  const endBtn = h("button.btn.small.danger", { type: "button", onclick: confirmEnd }, "結束面試");
  const padToggle = h("button.btn.small.mobile-pad-toggle", { type: "button", onclick: () => {
    st.padOpen = !st.padOpen;
    pad.classList.toggle("open", st.padOpen);
  } }, "筆記／圖表");
  function drawBar() {
    clear(bar,
      h("span.who", session.firm.name),
      h("span.chip", FORMAT[fmt].name),
      session.demo ? h("span.chip.hl", "示範模式") : null,
      h("span.spacer"),
      clockEl,
      ttsBtn,
      session.config.mode === "practice" && !st.ended ? hintBtn : null,
      padToggle,
      !st.ended ? endBtn : h("a.btn.small.primary", { href: `#/report/${id}` }, "看評分報告"),
    );
  }
  function tickClock() {
    const start = session.clockStart ? new Date(session.clockStart) : null;
    const end = session.endedAt ? new Date(session.endedAt) : new Date();
    const el = start ? (end - start) / 1000 : 0;
    const planned = session.config.durationMin * 60;
    clockEl.replaceChildren(mmss(el), h("span.of", ` / ${session.config.durationMin}:00`));
    clockEl.classList.toggle("late", el > planned);
    if (fmt === "written" && session.phase === "prep") clockEl.replaceChildren("準備中");
  }

  // ---------------------------------------------------------------- transcript
  function speakerSub(name) {
    if (name === session.persona.name) return fmt === "group" ? "評審" : "面試官";
    if (name === "Video prompt") return "";
    return fmt === "group" ? "隊友" : "Panel";
  }
  function exCard(exId) {
    const ex = session.exhibits.find((e) => e.id === exId);
    if (!ex) return null;
    const idx = session.exhibits.indexOf(ex) + 1;
    return h("button.ex-card", { type: "button", onclick: () => openPad("exhibits", ex.id) }, h("span.ex-icon", { "aria-hidden": "true" }), h("span", `Exhibit ${idx}：${ex.title}`));
  }
  function turnEl(t) {
    if (t.role === "event") return h("div.turn.event", h("span", t.text));
    if (t.role === "hint") return h("div.turn.hint", h("div.who", "教練提示", h("small", "只有你看得到")), h("div.body", t.text));
    if (t.role === "candidate") {
      return h("div.turn.me",
        h("div.who", "你"),
        h("div.body", t.text,
          t.attachment ? h("details.attach", h("summary", "你展示給面試官的筆記"), h("pre", t.attachment)) : null));
    }
    // interviewer: one block per segment (group/panel have several speakers)
    const segs = t.segments?.length ? t.segments : [{ speaker: session.persona.name, text: t.text }];
    const frag = document.createDocumentFragment();
    segs.forEach((seg, i) => {
      const isTeam = seg.speaker !== session.persona.name;
      const body = h("div.body", md(seg.text));
      if (i === segs.length - 1) for (const exId of t.exhibits || []) {
        const card = exCard(exId);
        if (card) body.append(card);
      }
      frag.append(h(`div.turn${isTeam ? ".teammate" : ""}`, h("div.who", seg.speaker, h("small", speakerSub(seg.speaker))), body));
    });
    if (!segs.length && t.exhibits?.length) frag.append(h("div.turn", h("div.who", session.persona.name), h("div.body", t.exhibits.map(exCard))));
    return frag;
  }
  function drawTranscript() {
    clear(transcriptEl, session.transcript.map(turnEl));
    if (st.ended) transcriptEl.append(endBanner());
    scrollDown();
  }
  function scrollDown() {
    const go = () => (transcriptEl.scrollTop = transcriptEl.scrollHeight);
    requestAnimationFrame(go);
    setTimeout(go, 120);
  }
  function endBanner() {
    return h("div.end-banner",
      h("strong", session.status === "evaluated" ? "面試已結束，評分報告已完成。" : "面試結束。接下來可以產生詳細的評分報告。"),
      h("a.btn.primary", { href: `#/report/${id}` }, session.status === "evaluated" ? "看評分報告" : "產生評分報告"));
  }

  // ---------------------------------------------------------------- composer
  const micBtn = h("button.btn.small.mic", { type: "button", disabled: !sttSupported, title: sttSupported ? "語音輸入" : "此瀏覽器不支援語音輸入", onclick: toggleMic }, "🎤 語音");
  const micLang = h("select", { style: { width: "auto", padding: "3px 6px", fontSize: "13px" }, "aria-label": "語音辨識語言", onchange: (e) => recognizer?.setLang(e.target.value) },
    h("option", { value: "zh-TW", selected: session.config.language !== "en" }, "中文"),
    h("option", { value: "en-US", selected: session.config.language === "en" }, "English"));
  const sendBtn = h("button.btn.primary", { type: "button", onclick: () => send("message") }, "送出");
  const errLine = h("div.err-line", { role: "alert" });

  function timerBanner() {
    if (!st.timer) return null;
    const left = Math.max(0, (st.timer.endAt - Date.now()) / 1000);
    const pct = Math.max(0, Math.min(100, (left / st.timer.total) * 100));
    const label = { think: "思考時間", prep: "準備時間", reading: "閱讀時間" }[st.timer.kind] || "計時";
    const actions = [];
    if (st.timer.kind === "think") actions.push(h("button.btn.small", { type: "button", onclick: () => { stopTimer(); send("ready"); } }, "我準備好了"));
    if (st.timer.kind === "prep") actions.push(h("button.btn.small.primary", { type: "button", onclick: () => submitSlides() }, "繳交投影片並開始簡報"));
    if (st.timer.kind === "reading") actions.push(h("button.btn.small.primary", { type: "button", onclick: () => { stopTimer(); send("reading_done"); } }, "閱讀完畢，開始討論"));
    return h("div.timer-banner", h("span", label), h("span.t", mmss(left)), h("span.bar", h("i", { style: { width: `${pct}%` } })), ...actions);
  }

  function drawComposer() {
    const locked = st.ended || (fmt === "written" && session.phase === "prep") || (fmt === "group" && session.phase === "reading") || !session.startedAt;
    composer.className = `composer${locked ? " locked" : ""}`;
    textarea.disabled = st.ended;
    sendBtn.disabled = st.busy || locked;
    const extra = [];
    if (!st.ended && session.startedAt) {
      if (fmt === "written" && session.phase === "prep") {
        textarea.placeholder = "（可選）寫下你要口頭說明的簡報內容，會和投影片一起交給面試官⋯";
        sendBtn.disabled = true;
        extra.push(h("span.small.muted", "準備時間中，面試官暫時離開。完成右側「投影片」後繳交。"));
        if (!st.timer) extra.push(h("button.btn.small.primary", { type: "button", onclick: () => submitSlides() }, "繳交投影片並開始簡報"));
      } else if (fmt === "group" && session.phase === "reading") {
        textarea.placeholder = "閱讀時間：先看右側資料包，可以在筆記寫重點⋯";
        if (!st.timer) extra.push(h("button.btn.small.primary", { type: "button", onclick: () => { stopTimer(); send("reading_done"); } }, "閱讀完畢，開始討論"));
      } else {
        textarea.placeholder = "輸入你的回答⋯（Enter 送出，Shift+Enter 換行）";
        if (fmt !== "group" && fmt !== "written" && fmt !== "fit") extra.push(h("button.btn.small", { type: "button", disabled: st.busy, onclick: askForTime }, "請求思考時間"));
        if (fmt === "group") extra.push(h("button.btn.small", { type: "button", disabled: st.busy, onclick: () => send("silence") }, "先聽其他人說"));
        extra.push(h("button.btn.small", { type: "button", disabled: st.busy, onclick: () => send("notes"), title: "把右側筆記翻給面試官看，連同輸入框的內容一起送出" }, "展示筆記"));
      }
    }
    clear(composer,
      timerBanner(),
      textarea,
      h("div.row2", micBtn, micLang, ...extra, h("span.spacer"), st.busy ? h("span.small.muted", "面試官回覆中⋯") : null, sendBtn),
      errLine,
    );
    errLine.textContent = st.error;
  }

  function askForTime() {
    const msg = session.config.language === "en" ? "Could I take a minute to structure my thoughts?" : "可以給我一點時間整理一下思路嗎？";
    textarea.value = msg;
    send("message");
  }

  // ---------------------------------------------------------------- timers
  function startTimer(seconds, kind) {
    st.timer = { endAt: Date.now() + seconds * 1000, total: seconds, kind };
    sessionStorage.setItem(`timer:${id}`, JSON.stringify(st.timer));
    clearInterval(timerInt);
    timerInt = setInterval(() => {
      if (!st.timer) return clearInterval(timerInt);
      if (Date.now() >= st.timer.endAt) {
        const kind2 = st.timer.kind;
        stopTimer();
        if (kind2 === "think") send("timeup");
        else if (kind2 === "prep") submitSlides(true);
        else if (kind2 === "reading") send("reading_done");
        return;
      }
      const banner = composer.querySelector(".timer-banner");
      const left = (st.timer.endAt - Date.now()) / 1000;
      if (banner) {
        banner.querySelector(".t").textContent = mmss(left);
        banner.querySelector(".bar i").style.width = `${(left / st.timer.total) * 100}%`;
      }
    }, 500);
    drawComposer();
  }
  function stopTimer() {
    st.timer = null;
    sessionStorage.removeItem(`timer:${id}`);
    clearInterval(timerInt);
    drawComposer();
  }
  const savedTimer = JSON.parse(sessionStorage.getItem(`timer:${id}`) || "null");
  if (savedTimer && savedTimer.endAt > Date.now() && !st.ended) {
    setTimeout(() => startTimer((savedTimer.endAt - Date.now()) / 1000, savedTimer.kind), 0);
  }

  // ---------------------------------------------------------------- send a turn
  async function send(kind, extra = {}) {
    if (st.busy || st.ended) return;
    const text = textarea.value.trim();
    if (kind === "message" && !text) return;
    if (kind === "notes" && !notesArea.value.trim()) {
      toast("筆記還是空的，先在右側寫下內容。");
      return;
    }
    if (recognizer?.on) recognizer.stop();
    stopSpeaking();
    if (st.timer && st.timer.kind === "think" && kind === "message") stopTimer();
    st.busy = true;
    st.error = "";
    const prevSession = session;
    textarea.value = "";
    drawComposer();

    if (text && kind !== "start") transcriptEl.append(turnEl({ role: "candidate", text, attachment: kind === "notes" ? notesArea.value : null }));
    let currentBody = null;
    let currentSpeaker = null;
    let currentTurn = null;
    const newTurn = (speaker) => {
      currentSpeaker = speaker;
      const isTeam = speaker !== session.persona.name;
      currentBody = h("div.body.typing");
      currentTurn = h(`div.turn${isTeam ? ".teammate" : ""}`, h("div.who", speaker, h("small", speakerSub(speaker))), currentBody);
      transcriptEl.append(currentTurn);
    };
    const pendingExhibits = [];
    try {
      await stream(`/api/sessions/${id}/turn`, { kind, text, notesSnapshot: notesArea.value, notes: notesArea.value, ...extra }, (evt) => {
        switch (evt.type) {
          case "start":
            newTurn(evt.speaker);
            break;
          case "speaker":
            if (currentBody && !currentBody.textContent.trim()) currentTurn.remove();
            else currentBody?.classList.remove("typing");
            newTurn(evt.name);
            break;
          case "text":
            if (!currentBody) newTurn(evt.speaker || session.persona.name);
            currentBody.textContent += evt.text;
            scrollDown();
            break;
          case "exhibit":
            pendingExhibits.push(evt.exhibit);
            session = { ...session, exhibits: [...session.exhibits, evt.exhibit] };
            if (currentBody) currentBody.append(exCard(evt.exhibit.id) || "");
            if (st.padTab !== "exhibits") st.unseenExhibits += 1;
            drawPad();
            scrollDown();
            break;
          case "stage":
            session = { ...session, stage: evt.stage, stageLog: [...session.stageLog, { stage: evt.stage, at: new Date().toISOString() }] };
            drawRail();
            break;
          case "timer":
            if (!(session.phase === "prep" || session.phase === "reading")) startTimer(evt.seconds, "think");
            break;
          case "phase":
            session = { ...session, phase: evt.phase, pack: evt.pack || session.pack };
            if (evt.phase === "prep") {
              startTimer((evt.pack?.prepMinutes || 30) * 60, "prep");
              openPad("pack");
            } else if (evt.phase === "reading") {
              startTimer((evt.pack?.readMinutes || 10) * 60, "reading");
              openPad("pack");
            }
            drawPad();
            break;
          case "end":
            st.ended = true;
            break;
          case "done":
            session = evt.session;
            break;
          case "error":
            throw new Error(evt.message);
          default:
        }
      });
    } catch (e) {
      st.error = kind === "start" ? `${e.message}（面試沒有開始，請再按一次「開始面試」）` : text ? `${e.message}（你的回答已放回輸入框，可以再送一次）` : `${e.message}（請再試一次）`;
      session = prevSession;
      textarea.value = text;
      st.busy = false;
      drawRail();
      drawTranscript();
      drawComposer();
      if (kind === "start") startDialog();
      return;
    }
    st.busy = false;
    st.ended = ["completed", "evaluated"].includes(session.status) || st.ended;
    drawTranscript();
    drawRail();
    drawBar();
    drawPad();
    drawComposer();
    if (st.ended) stopTimer();
    if (st.tts) {
      const last = [...session.transcript].reverse().find((t) => t.role === "interviewer");
      if (last) speakSegments(last.segments?.length ? last.segments : [{ speaker: session.persona.name, text: last.text }], { rate: 1.05 });
    }
    if (!st.ended) textarea.focus();
  }

  function submitSlides(auto = false) {
    if (st.busy) return;
    const filled = slides.filter((s) => s.title.trim() || s.bullets.trim());
    if (!filled.length && !auto) {
      toast("投影片還是空的，至少寫一張的標題與重點。");
      openPad("slides");
      return;
    }
    stopTimer();
    if (auto) toast("準備時間到，已自動繳交投影片。");
    send("slides", { slides: filled.length ? filled : [{ title: "(no slides prepared)", bullets: "" }] });
  }

  // ---------------------------------------------------------------- mic
  function toggleMic() {
    if (!sttSupported) return;
    if (!recognizer) {
      recognizer = createRecognizer({
        lang: micLang.value,
        onText: (finalText, interim) => {
          if (finalText) micBase = `${micBase}${micBase && !/\s$/.test(micBase) ? " " : ""}${finalText}`.trimStart();
          textarea.value = `${micBase}${interim ? ` ${interim}` : ""}`;
        },
        onState: (on) => {
          micBtn.classList.toggle("on", on);
          micBtn.textContent = on ? "● 聆聽中" : "🎤 語音";
        },
        onError: (msg) => toast(msg, "error"),
      });
    }
    if (recognizer.on) recognizer.stop();
    else {
      stopSpeaking();
      micBase = textarea.value;
      recognizer.start();
    }
  }

  // ---------------------------------------------------------------- pad
  function openPad(tab, exId) {
    st.padTab = tab;
    if (tab === "exhibits") st.unseenExhibits = 0;
    st.padOpen = true;
    pad.classList.add("open");
    drawPad();
    if (exId) requestAnimationFrame(() => padBody.querySelector(`[data-ex="${exId}"]`)?.scrollIntoView({ behavior: "smooth", block: "start" }));
  }
  function drawPad() {
    const calcAllowed = session.caseInfo?.calculatorAllowed;
    const tabs = [["notes", "筆記"], ["exhibits", "圖表"]];
    if (session.pack) tabs.push(["pack", "資料包"]);
    if (fmt === "written") tabs.push(["slides", "投影片"]);
    if (calcAllowed) tabs.push(["calc", "計算機"]);
    if (!tabs.some(([k]) => k === st.padTab)) st.padTab = "notes";
    clear(padTabs, tabs.map(([k, label]) => h("button", {
      type: "button", role: "tab", "aria-selected": String(k === st.padTab),
      onclick: () => openPad(k),
    }, label,
      k === "exhibits" && session.exhibits.length ? h(`span.count${st.unseenExhibits ? ".new" : ""}`, String(session.exhibits.length)) : null)));

    const width = Math.max(360, padBody.clientWidth - 30 || 480);
    clear(padFoot);
    if (st.padTab === "notes") {
      clear(padBody, notesArea);
      padFoot.append(h("span.small.faint", "自動儲存"), h("span.spacer"));
      if (!st.ended && session.startedAt) padFoot.append(h("button.btn.small", { type: "button", onclick: () => send("notes") }, "展示給面試官"));
    } else if (st.padTab === "exhibits") {
      clear(padBody, h("div.pad-section",
        session.exhibits.length
          ? session.exhibits.map((ex, i) => h("div", { "data-ex": ex.id }, renderExhibit(ex, { index: i + 1, width })))
          : h("div.empty", fmt === "candidate_led" ? "還沒有圖表。考生主導的案子裡，面試官要等你問到相關數據才會給。" : "面試官還沒有給圖表。")));
    } else if (st.padTab === "pack" && session.pack) {
      const p = session.pack;
      clear(padBody, h("div.pad-section.pack-text",
        h("h3", p.kind === "group" ? "團體討論資料" : "案例資料包"),
        h("p.note", h("strong", p.kind === "group" ? "任務：" : "要交付："), p.deliverable),
        p.teammates ? h("p.small.muted", `你的組員：${p.teammates.join("、")}`) : null,
        md(p.background),
        p.exhibits.map((ex, i) => renderExhibit(ex, { index: i + 1, width }))));
    } else if (st.padTab === "slides") {
      const list = h("div.pad-section");
      const redraw = () => {
        clear(list,
          h("p.small.muted", "每張投影片寫一個 action title（直接講結論的標題），下面列 2–4 個支持重點。"),
          slides.map((sl, i) => h("div.slide-edit",
            h("header", h("span", `Slide ${i + 1}`), slides.length > 1 ? h("button.btn.small.ghost", { type: "button", onclick: () => { slides.splice(i, 1); saveSlides(); redraw(); } }, "刪除") : null),
            h("input", { type: "text", value: sl.title, placeholder: i === 0 ? "例：建議優先推出 X，三年可貢獻 NT$12 億營收" : "Action title：這張投影片的結論", oninput: (e) => { sl.title = e.target.value; saveSlides(); } }),
            h("textarea", { value: sl.bullets, placeholder: "- 支持重點（含數字）\n- ⋯", oninput: (e) => { sl.bullets = e.target.value; saveSlides(); } }))),
          slides.length < 6 ? h("button.btn.small", { type: "button", onclick: () => { slides.push({ title: "", bullets: "" }); saveSlides(); redraw(); } }, "新增一張") : null,
        );
      };
      redraw();
      clear(padBody, list);
      if (session.phase === "prep" && !st.ended) padFoot.append(h("span.spacer"), h("button.btn.small.primary", { type: "button", onclick: () => submitSlides() }, "繳交投影片並開始簡報"));
    } else if (st.padTab === "calc") {
      clear(padBody, calculator());
    }
  }

  // ---------------------------------------------------------------- hint / end
  async function askHint() {
    hintBtn.disabled = true;
    try {
      const r = await api(`/api/sessions/${id}/hint`, { method: "POST" });
      session = r.session;
      drawTranscript();
    } catch (e) {
      toast(e.message, "error");
    }
    hintBtn.disabled = false;
  }
  function confirmEnd() {
    const close = modal([
      h("p.muted", "「結束並產生報告」：這場面試算完成，AI 會根據目前為止的對話評分。"),
      h("p.muted", "「先離開」：這場面試會標記為「未完成」、不評分，之後再進來會視為沒開始過，從頭重新開始。"),
      h("div.dialog-actions",
        h("button.btn", { type: "button", onclick: () => close() }, "繼續面試"),
        h("button.btn", { type: "button", onclick: () => {
          close();
          leaving = true;
          location.hash = "#/history";
        } }, "先離開（之後重新開始）"),
        h("button.btn.primary", { type: "button", onclick: async () => {
          close();
          try {
            await api(`/api/sessions/${id}/end`, { method: "POST", body: { notes: notesArea.value } });
            location.hash = `#/report/${id}`;
          } catch (e) {
            toast(e.message, "error");
          }
        } }, "結束並產生報告")),
    ], { title: "要結束這場面試嗎？" });
  }

  // ---------------------------------------------------------------- start dialog
  function startDialog() {
    const c = session.caseInfo;
    const tips = {
      interviewer_led: "面試官會一題一題問。每題答完記得主動說出對客戶的意義（so what）。",
      candidate_led: "由你主導：釐清目標 → 提出架構與假設 → 主動要數據 → 每個發現後提出下一步。",
      written: "面試官會先給你資料包與準備時間，你在右側「投影片」寫好結論後繳交，再接受 partner 挑戰。",
      group: "你會和 AI 隊友一起討論。評審看的是你如何推進討論、拉進其他人、讓小組做出決定。",
      fit: "準備好 2–3 個具體的個人故事，面試官會針對細節一層層追問。",
      market_sizing: "先釐清範圍和單位，講完拆解邏輯再放數字；每個假設都說出理由，最後用另一種方法驗證答案。",
    };
    const close = modal([
      restarted ? h("p.note", "這場面試上次沒有完成，已視為沒開始過，從頭重新開始。", restarted.newCase ? "為了不重複，已幫你換了一個新的隨機案例。" : "") : null,
      h("p.muted", tips[fmt]),
      h("dl",
        h("dt", "公司"), h("dd", session.firm.name),
        h("dt", "形式"), h("dd", `${FORMAT[fmt].name}（${FORMAT[fmt].en}）`),
        h("dt", "面試官"), h("dd", `${session.persona.name}，${session.persona.title}`),
        h("dt", "時長"), h("dd", `約 ${session.config.durationMin} 分鐘${session.config.includeFit ? `（含 ${session.config.fitMinutes} 分鐘 fit）` : ""}`),
        h("dt", "語言"), h("dd", LANG[session.config.language]),
        h("dt", "模式"), h("dd", session.config.mode === "practice" ? "練習（可按提示）" : "實戰（沒有提示）"),
        c ? h("dt", fmt === "market_sizing" ? "題目" : "案例") : null, c ? h("dd", c.title ? c.title.zh : "隨機（開始後才知道）") : null,
        h("dt", "計算機"), h("dd", c?.calculatorAllowed ? "允許（數據型案例）" : "不允許，請用右側筆記紙心算"),
      ),
      session.demo ? h("p.note", { style: { marginTop: "14px" } }, "示範模式：面試官照固定腳本進行，用來熟悉介面。設定 Claude API 金鑰後才會有真正會追問、會評分的 AI 面試官。") : null,
      st.tts || sessionStorage.getItem(`voice:${id}`) === "1" ? h("p.small.muted", "語音模式已開啟：面試官的話會被唸出來，按「🎤 語音」用說的回答。") : null,
      session.demo ? h("p.small", h("a", { href: "#/settings", onclick: () => close() }, "現在就設定 API 金鑰")) : null,
      h("div.dialog-actions",
        h("a.btn", { href: "#/new", onclick: () => close() }, "返回設定"),
        h("button.btn.primary.big", { type: "button", autofocus: true, onclick: () => { close(); send("start"); } }, "開始面試")),
    ], { title: "準備好了嗎？", dismissible: false });
  }

  // ---------------------------------------------------------------- calculator
  function calculator() {
    const out = h("div.out", "0");
    const hist = h("ul");
    const input = h("input", { type: "text", placeholder: "例如 1250*0.35/12", "aria-label": "算式", onkeydown: (e) => {
      if (e.key !== "Enter") return;
      try {
        const v = evalExpr(input.value);
        out.textContent = Number.isFinite(v) ? v.toLocaleString("en-US", { maximumFractionDigits: 6 }) : "錯誤";
        hist.prepend(h("li", `${input.value} = ${out.textContent}`));
        input.select();
      } catch {
        out.textContent = "算式有誤";
      }
    } });
    return h("div.calc", h("p.small.muted", "這個案例允許使用計算機（數據型案例）。按 Enter 計算，支援 + − × ÷ ( ) % ^。"), input, out, hist);
  }

  // ---------------------------------------------------------------- init
  drawRail();
  drawBar();
  drawTranscript();
  drawComposer();
  drawPad();
  tickClock();
  clockInt = setInterval(tickClock, 1000);
  if (!session.startedAt) startDialog();
  const onResize = debounce(() => st.padTab === "exhibits" || st.padTab === "pack" ? drawPad() : null, 300);
  window.addEventListener("resize", onResize);

  // Leaving an interview in progress makes it "unfinished" (it restarts from zero next time): warn first.
  let leaving = false;
  const inProgress = () => Boolean(session.startedAt) && !st.ended && !leaving;
  const LEAVE_MSG = "面試還沒結束。離開後這場面試會標記為「未完成」，下次進入會視為沒開始過、從頭重新開始。確定要離開嗎？";
  const onBeforeUnload = (e) => {
    if (!inProgress()) return;
    e.preventDefault();
    e.returnValue = LEAVE_MSG;
  };
  const onLinkClick = async (e) => {
    const a = e.target.closest?.("a[href^='#']");
    if (!a || !inProgress() || a.getAttribute("href") === `#/room/${id}`) return;
    e.preventDefault();
    e.stopPropagation();
    const ok = await confirmDialog({
      title: "離開這場面試？",
      message: "面試還沒結束。離開後這場會標記為「未完成」、不會評分，下次進入會視為沒開始過，從頭重新開始。",
      confirmText: "離開",
      cancelText: "留在面試",
      danger: true,
    });
    if (ok) {
      leaving = true;
      location.hash = a.getAttribute("href");
    }
  };
  window.addEventListener("beforeunload", onBeforeUnload);
  document.addEventListener("click", onLinkClick, true);

  return () => {
    clearInterval(clockInt);
    clearInterval(timerInt);
    recognizer?.stop();
    stopSpeaking();
    window.removeEventListener("resize", onResize);
    window.removeEventListener("beforeunload", onBeforeUnload);
    document.removeEventListener("click", onLinkClick, true);
  };
}

// Safe arithmetic (shunting-yard) — no eval.
export function evalExpr(src) {
  const s = String(src).replace(/×/g, "*").replace(/÷/g, "/").replace(/,/g, "").replace(/\s+/g, "");
  const tokens = s.match(/\d+(\.\d+)?|[-+*/()^%]/g);
  if (!tokens || tokens.join("") !== s) throw new Error("bad");
  const out = [];
  const ops = [];
  const prec = { "+": 1, "-": 1, "*": 2, "/": 2, "^": 3, "u-": 4 };
  let prev = null;
  for (const t of tokens) {
    if (/\d/.test(t)) out.push(parseFloat(t));
    else if (t === "%") out.push(out.pop() / 100);
    else if (t === "(") ops.push(t);
    else if (t === ")") {
      while (ops.length && ops[ops.length - 1] !== "(") out.push(ops.pop());
      ops.pop();
    } else {
      const op = t === "-" && (prev === null || /[-+*/(^]/.test(prev)) ? "u-" : t;
      while (ops.length && ops[ops.length - 1] !== "(" && (prec[ops[ops.length - 1]] > prec[op] || (prec[ops[ops.length - 1]] === prec[op] && op !== "^" && op !== "u-"))) out.push(ops.pop());
      ops.push(op);
    }
    prev = t;
  }
  while (ops.length) out.push(ops.pop());
  const stack = [];
  for (const t of out) {
    if (typeof t === "number") stack.push(t);
    else if (t === "u-") stack.push(-stack.pop());
    else {
      const b = stack.pop();
      const a = stack.pop();
      stack.push(t === "+" ? a + b : t === "-" ? a - b : t === "*" ? a * b : t === "/" ? a / b : a ** b);
    }
  }
  if (stack.length !== 1 || Number.isNaN(stack[0])) throw new Error("bad");
  return stack[0];
}

// =============================================================================================
// One-way (asynchronous) video interview
// =============================================================================================

function renderAsync(root, session) {
  const id = session.id;
  const qs = session.asyncQuestions || [];
  const answers = [];
  const wrap = h("div.video-stage");
  root.append(wrap);
  let int = null;
  let recognizer = null;
  const voice = sessionStorage.getItem(`voice:${id}`) === "1";

  if (["completed", "evaluated"].includes(session.status)) {
    location.hash = `#/report/${id}`;
    return;
  }

  const intro = () => clear(wrap,
    h("h1", "非同步錄影面試"),
    h("p.muted", `共 ${qs.length} 題。每題會先給你一段準備時間，接著自動開始「錄影」作答，時間到就換下一題。沒有追問、不能重答——和 KPMG、Mastercard、HireVue 的單向影片面試一樣。`),
    h("p.note", sttSupported ? "建議開啟語音：用說的作答，系統會即時轉成文字（不會錄影，只保留文字）。也可以直接打字。" : "此瀏覽器不支援語音辨識，請用打字作答（或改用 Chrome／Edge）。"),
    h("ol", qs.map((q) => h("li.small.muted", `準備 ${q.prepSec} 秒、作答 ${Math.round(q.answerSec / 60 * 10) / 10} 分鐘`))),
    h("div.btn-row", { style: { marginTop: "20px" } }, h("a.btn", { href: "#/new" }, "返回設定"), h("button.btn.primary.big", { type: "button", onclick: () => runQ(0) }, "開始第一題")),
  );

  let recording = false;
  const onBeforeUnload = (e) => {
    if (!recording) return;
    e.preventDefault();
    e.returnValue = "";
  };
  window.addEventListener("beforeunload", onBeforeUnload);

  const runQ = (i) => {
    recording = true;
    if (i >= qs.length) {
      recording = false;
      return finish();
    }
    const q = qs[i];
    let phase = "prep";
    let endAt = Date.now() + q.prepSec * 1000;
    const big = h("span.big", mmss(q.prepSec));
    const label = h("span", "準備時間");
    const ta = h("textarea", { rows: 9, placeholder: "作答時間開始後在這裡作答（或用語音）⋯", disabled: true });
    const nextBtn = h("button.btn", { type: "button", onclick: () => (phase === "prep" ? startAnswer() : endAnswer()) }, "跳過準備，開始作答");
    clear(wrap,
      h("div.small.muted", `第 ${i + 1} 題 ／ 共 ${qs.length} 題`),
      h("div.video-q", q.text),
      h("div.video-meter", label, big),
      ta,
      h("div.btn-row", { style: { marginTop: "12px" } }, nextBtn),
    );
    const startAnswer = () => {
      phase = "answer";
      endAt = Date.now() + q.answerSec * 1000;
      ta.disabled = false;
      ta.focus();
      label.replaceChildren(h("span.rec-dot"), " 作答中");
      nextBtn.textContent = "提前結束本題";
      if (voice && sttSupported) {
        let base = "";
        recognizer = createRecognizer({
          lang: session.config.language === "en" ? "en-US" : "zh-TW",
          onText: (f, interim) => {
            if (f) base = `${base} ${f}`.trim();
            ta.value = `${base}${interim ? ` ${interim}` : ""}`;
          },
          onError: (m) => toast(m, "error"),
        });
        recognizer.start();
      }
    };
    const endAnswer = () => {
      recognizer?.stop();
      recognizer = null;
      clearInterval(int);
      const used = Math.round(q.answerSec - Math.max(0, (endAt - Date.now()) / 1000));
      answers.push({ id: q.id, text: ta.value.trim(), durationSec: used });
      runQ(i + 1);
    };
    clearInterval(int);
    int = setInterval(() => {
      const left = (endAt - Date.now()) / 1000;
      big.textContent = mmss(left);
      if (left <= 0) phase === "prep" ? startAnswer() : endAnswer();
    }, 250);
  };

  const finish = async () => {
    clearInterval(int);
    clear(wrap, h("h2", "全部作答完成"), h("p.muted", "正在送出⋯"));
    try {
      await api(`/api/sessions/${id}/async`, { method: "POST", body: { answers } });
      location.hash = `#/report/${id}`;
    } catch (e) {
      clear(wrap, h("p.note.red", e.message), h("button.btn", { type: "button", onclick: finish }, "再試一次"));
    }
  };

  intro();
  return () => {
    clearInterval(int);
    recognizer?.stop();
    window.removeEventListener("beforeunload", onBeforeUnload);
  };
}
