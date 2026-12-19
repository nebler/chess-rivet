import type { Exploration } from "../../server/analysis/explore.ts";
import type { Credentials } from "../games/api.ts";

export function positionSearch(credentials: Credentials) {
  let timer: ReturnType<typeof setTimeout>;
  let active: AbortController | undefined;
  function cancel() {
    clearTimeout(timer);
    active?.abort();
  }
  function analyse(fen: string, render: (result: Exploration | null) => void) {
    cancel();
    const request = active = new AbortController();
    timer = setTimeout(async () => {
      let result: Exploration | null = null;
      try {
        const response = await fetch(`/api/players/${encodeURIComponent(credentials.player)}/analysis/review/explore`, {
          method: "POST",
          headers: { authorization: `Bearer ${credentials.token}`, "content-type": "application/json" },
          body: JSON.stringify({ fen }),
          signal: AbortSignal.any([request.signal, AbortSignal.timeout(32_000)]),
        });
        if (response.ok) result = await response.json();
      } catch { /* Show a retry only if this position is still on screen. */ }
      if (!request.signal.aborted) render(result);
    }, 140);
  }
  return { analyse, cancel };
}
