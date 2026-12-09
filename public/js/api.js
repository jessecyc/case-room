// API client: JSON requests and POST-based server-sent event streams.

export async function api(path, opts = {}) {
  const method = opts.method || "GET";
  const write = method !== "GET" && method !== "HEAD";
  // The server only accepts JSON writes (blocks cross-site requests), so every write is JSON.
  const res = await fetch(path, {
    method,
    headers: write ? { "Content-Type": "application/json" } : {},
    body: write ? JSON.stringify(opts.body || {}) : undefined,
  });
  const type = res.headers.get("content-type") || "";
  const data = type.includes("json") ? await res.json() : await res.text();
  if (!res.ok) throw new Error((data && data.error) || `請求失敗（${res.status}）`);
  return data;
}

/** POST and read an SSE stream; calls onEvent for each `data:` JSON payload. */
export async function stream(path, body, onEvent, signal) {
  const res = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body || {}),
    signal,
  });
  if (!res.ok || !res.body) throw new Error(`連線失敗（${res.status}）`);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let idx;
    while ((idx = buf.indexOf("\n\n")) >= 0) {
      const chunk = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      for (const line of chunk.split("\n")) {
        if (line.startsWith("data: ")) {
          try {
            onEvent(JSON.parse(line.slice(6)));
          } catch (e) {
            console.warn("bad event", e);
          }
        }
      }
    }
  }
}

// cached status
let statusCache = null;
export async function getStatus(force = false) {
  if (!statusCache || force) statusCache = await api("/api/status");
  return statusCache;
}
export function setStatus(s) {
  statusCache = { ...(statusCache || {}), ...s };
}
