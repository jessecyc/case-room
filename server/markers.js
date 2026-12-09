// Streaming parser for the control markers the AI interviewer embeds in its speech.
// Markers: [[STAGE:name]] [[EXHIBIT:id]] [[TIMER:seconds]] [[AS:Speaker Name]] [[END]]
// Text outside markers is emitted as speech; markers become structured actions.

const MARKER_RE = /^\[\[(STAGE|EXHIBIT|TIMER|AS|END)(?::([^\]]{0,60}))?\]\]$/;
export const STAGES = ["opening", "fit", "prompt", "structure", "analysis", "synthesis", "qa", "closing"];

export function parseMarker(raw) {
  const m = MARKER_RE.exec(raw);
  if (!m) return null;
  const [, kind, argRaw] = m;
  const arg = (argRaw || "").trim();
  switch (kind) {
    case "STAGE": {
      const stage = arg.toLowerCase();
      return STAGES.includes(stage) ? { type: "stage", stage } : null;
    }
    case "EXHIBIT":
      return arg ? { type: "exhibit", id: arg } : null;
    case "TIMER": {
      const seconds = Math.round(Number(arg));
      return seconds > 0 && seconds <= 3600 ? { type: "timer", seconds } : null;
    }
    case "AS":
      return arg ? { type: "speaker", name: arg } : null;
    case "END":
      return { type: "end" };
    default:
      return null;
  }
}

export class MarkerStream {
  constructor(onText, onAction) {
    this.buf = "";
    this.onText = onText;
    this.onAction = onAction;
  }

  push(chunk) {
    this.buf += chunk;
    this.#drain(false);
  }

  flush() {
    this.#drain(true);
    if (this.buf) this.onText(this.buf);
    this.buf = "";
  }

  #drain(final) {
    for (;;) {
      const start = this.buf.indexOf("[[");
      if (start === -1) {
        // keep a trailing "[" in case it is the start of a marker
        if (!final && this.buf.endsWith("[")) {
          const out = this.buf.slice(0, -1);
          if (out) this.onText(out);
          this.buf = "[";
        } else {
          if (this.buf) this.onText(this.buf);
          this.buf = "";
        }
        return;
      }
      if (start > 0) {
        this.onText(this.buf.slice(0, start));
        this.buf = this.buf.slice(start);
      }
      const end = this.buf.indexOf("]]");
      if (end === -1) {
        if (!final && this.buf.length < 80) return; // wait for the rest of the marker
        // not a marker: release the brackets as text
        this.onText("[[");
        this.buf = this.buf.slice(2);
        continue;
      }
      const raw = this.buf.slice(0, end + 2);
      const action = parseMarker(raw);
      if (action) this.onAction(action);
      else this.onText(raw);
      this.buf = this.buf.slice(end + 2);
      // swallow a newline directly after a marker so markers don't leave blank lines
      if (action && this.buf.startsWith("\n")) this.buf = this.buf.slice(1);
    }
  }
}

// Strip markers from a complete string (used for transcripts / demo mode).
export function splitMarkers(text) {
  const parts = [];
  const actions = [];
  const ms = new MarkerStream(
    (t) => parts.push(t),
    (a) => actions.push(a),
  );
  ms.push(text);
  ms.flush();
  return { text: parts.join(""), actions };
}
