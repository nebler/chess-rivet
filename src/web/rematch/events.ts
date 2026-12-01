import type { MatchState } from "../../domain/types.ts";

/** Read the bearer-authenticated SSE endpoint. Its snapshots carry the full match state. */
export async function watchMatch(
  url: string,
  token: string,
  signal: AbortSignal,
  onState: (match: MatchState) => void,
): Promise<void> {
  const connection = new AbortController();
  const timeout = setTimeout(() => connection.abort(), 5000);
  try {
    const response = await fetch(url, {
      headers: { authorization: `Bearer ${token}`, accept: "text/event-stream" },
      signal: AbortSignal.any([signal, connection.signal]),
    });
    if (!response.ok || !response.body || !response.headers.get("content-type")?.startsWith("text/event-stream")) {
      await response.body?.cancel();
      return;
    }
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    try {
      let pending = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) return;
        pending += value;
        let boundary = pending.indexOf("\n\n");
        while (boundary !== -1) {
          const data = pending.slice(0, boundary).split("\n").find((line) => line.startsWith("data:"));
          pending = pending.slice(boundary + 2);
          if (data) {
            clearTimeout(timeout);
            onState(JSON.parse(data.slice(5)) as MatchState);
          }
          boundary = pending.indexOf("\n\n");
        }
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
  } finally {
    clearTimeout(timeout);
  }
}
