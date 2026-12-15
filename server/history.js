// Interviews begun on the Python backend, continued here. Python's interviewer acts through tool
// calls (say, set_stage, …), this backend's through text markers ([[STAGE:x]], …), and a request
// without tools may not contain tool calls. So the earlier turns are retold in markers, per request:
// the stored history keeps its tool calls, and Python can pick the interview up again later.
// The Python twin is backend/caseroom/text_tools.py.

const ACTION_MARKERS = { set_stage: ["STAGE", "stage"], show_exhibit: ["EXHIBIT", "exhibit_id"], start_timer: ["TIMER", "seconds"] };

function replyInMarkers(content, interviewer) {
  const spoke = content.some((b) => b.type === "tool_use" && b.name === "say");
  const out = [];
  let speaker = interviewer;
  for (const b of content) {
    if (b.type === "text" && !spoke) out.push(b.text); // next to say(), plain text was never heard
    if (b.type !== "tool_use") continue;
    const input = b.input || {};
    if (b.name === "say") {
      const who = input.speaker || interviewer;
      if (who !== speaker) out.push(`[[AS:${who}]]`);
      speaker = who;
      out.push(String(input.text || ""));
    } else if (b.name === "end_interview") {
      out.push("[[END]]");
    } else if (ACTION_MARKERS[b.name]) {
      const [marker, field] = ACTION_MARKERS[b.name];
      out.push(`[[${marker}:${input[field]}]]`);
    }
  }
  return out.filter((x) => x.trim()).join("\n") || "…";
}

/** The conversation without tool calls and tool results, as the marker protocol would have written it. */
export function historyInMarkers(messages, interviewer) {
  return messages.map((m) => {
    if (!Array.isArray(m.content)) return m;
    if (m.role === "assistant" && m.content.some((b) => b.type === "tool_use")) return { ...m, content: replyInMarkers(m.content, interviewer) };
    if (m.content.some((b) => b.type === "tool_result")) {
      const said = m.content.filter((b) => b.type === "text").map((b) => b.text).join("\n");
      return { ...m, content: said || "[The candidate says nothing.]" };
    }
    return m;
  });
}

/** What the candidate's next message has to carry: every tool call in the last reply needs its result. */
export function withToolResults(messages, text) {
  const last = messages[messages.length - 1];
  if (last?.role !== "assistant" || !Array.isArray(last.content)) return text;
  const results = last.content.filter((b) => b.type === "tool_use").map((b) => ({ type: "tool_result", tool_use_id: b.id, content: "ok" }));
  if (!results.length) return text;
  return text ? [...results, { type: "text", text }] : results;
}
