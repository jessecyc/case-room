// Voice: browser speech recognition (your answers) and speech synthesis (the interviewer's voice).
// Works best in Chrome or Edge. Nothing is sent anywhere except by the browser's own speech service.

const Rec = window.SpeechRecognition || window.webkitSpeechRecognition;
export const sttSupported = Boolean(Rec);
export const ttsSupported = "speechSynthesis" in window;

export function guessLang(text) {
  const s = String(text || "");
  const cjk = (s.match(/[一-鿿]/g) || []).length;
  return cjk / Math.max(1, s.replace(/\s/g, "").length) > 0.15 ? "zh-TW" : "en-US";
}

/** Continuous dictation. onText(finalChunk, interim) */
export function createRecognizer({ lang = "zh-TW", onText, onState, onError }) {
  if (!Rec) return null;
  let rec = null;
  let wanted = false;
  const start = () => {
    rec = new Rec();
    rec.lang = lang;
    rec.continuous = true;
    rec.interimResults = true;
    rec.onresult = (e) => {
      let finalText = "";
      let interim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) finalText += r[0].transcript;
        else interim += r[0].transcript;
      }
      onText?.(finalText, interim);
    };
    rec.onerror = (e) => {
      if (e.error === "no-speech" || e.error === "aborted") return;
      wanted = false;
      onError?.(e.error === "not-allowed" ? "瀏覽器沒有麥克風權限，請在網址列允許使用麥克風。" : `語音辨識錯誤：${e.error}`);
    };
    rec.onend = () => {
      if (wanted) {
        try {
          rec.start();
          return;
        } catch {
          /* fall through */
        }
      }
      onState?.(false);
    };
    rec.start();
    onState?.(true);
  };
  return {
    get on() {
      return wanted;
    },
    setLang(l) {
      lang = l;
      if (wanted) {
        this.stop();
        this.start();
      }
    },
    start() {
      wanted = true;
      try {
        start();
      } catch (e) {
        onError?.(String(e.message || e));
      }
    },
    stop() {
      wanted = false;
      try {
        rec?.stop();
      } catch {
        /* ignore */
      }
      onState?.(false);
    },
  };
}

let voices = [];
if (ttsSupported) {
  const load = () => (voices = speechSynthesis.getVoices());
  load();
  speechSynthesis.onvoiceschanged = load;
}

function pickVoice(lang) {
  const exact = voices.filter((v) => v.lang === lang || v.lang.replace("_", "-") === lang);
  if (exact.length) return exact.find((v) => /natural|online|neural/i.test(v.name)) || exact[0];
  const prefix = lang.slice(0, 2);
  return voices.find((v) => v.lang.startsWith(prefix)) || null;
}

function speakerPitch(name) {
  let h = 0;
  for (const ch of String(name || "")) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return 0.85 + (h % 5) * 0.08;
}

/** Speak a list of {speaker, text} segments in order. */
export function speakSegments(segments, { rate = 1.05 } = {}) {
  if (!ttsSupported) return;
  for (const seg of segments) {
    const text = String(seg.text || "").replace(/[#*_`>|]/g, " ").trim();
    if (!text) continue;
    const u = new SpeechSynthesisUtterance(text);
    u.lang = guessLang(text);
    const v = pickVoice(u.lang);
    if (v) u.voice = v;
    u.rate = rate;
    u.pitch = speakerPitch(seg.speaker);
    speechSynthesis.speak(u);
  }
}

export function stopSpeaking() {
  if (ttsSupported) speechSynthesis.cancel();
}
