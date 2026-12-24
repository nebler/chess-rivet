import { PATIENCE_MS, type Credentials } from "./games/api.ts";
import { watchEvents } from "./rematch/events.ts";
import { errorState } from "./ui/state.ts";

export type PlanExample = {
  fen: string; flipped: boolean; move: string; href: string; caption: string; arrow: string;
};
/** `ready` is false until the plan has answered once (loaded or failed). */
export type PlanPreview = { weakness: string; symbol: string; counter?: string; example?: PlanExample | null; ready?: boolean };

/**
 * What Nemesis will aim at in the next game: read from the server's plan page, and again whenever a
 * checked game changes it. A game already being played keeps the plan it started with.
 * `notice` says when the plan can't be loaded; the game below it still works.
 */
export function watchPlan(credentials: Credentials, notice: HTMLElement, onPlan: (preview: PlanPreview) => void) {
  const base = "/api/players/" + encodeURIComponent(credentials.player);
  const lifecycle = new AbortController();
  const { signal } = lifecycle;
  let updating = false;
  let queued = false;
  let loaded = false;
  let refreshTimer: number | undefined;
  let reconnectTimer: number | undefined;
  function refreshSoon() {
    if (signal.aborted || refreshTimer !== undefined) return;
    refreshTimer = window.setTimeout(() => {
      refreshTimer = undefined;
      void refresh();
    }, 350);
  }
  async function refresh() {
    if (updating) { queued = true; return; }
    updating = true;
    try {
      const response = await fetch(base + "/views/nemesis", {
        headers: { authorization: `Bearer ${credentials.token}` },
        signal: AbortSignal.any([signal, AbortSignal.timeout(PATIENCE_MS)]),
        cache: "no-store",
      });
      if (!response.ok) throw new Error("Could not load the plan.");
      const next = await response.text();
      if (signal.aborted) return;
      onPlan(readPlan(next));
      loaded = true;
      notice.replaceChildren();
    } catch {
      // A plan already on the page stays: the next update, or the next connection, reads it again.
      if (signal.aborted || loaded) return;
      onPlan({ weakness: "", symbol: "mistake" });
      notice.replaceChildren(errorState("Couldn’t load the Nemesis plan. You can still play.", () => void refresh()));
    } finally {
      updating = false;
      if (queued) { queued = false; refreshSoon(); }
    }
  }

  let backoff = 1000;
  async function subscribe() {
    try {
      await watchEvents(base + "/nemesis/events", credentials.token, signal, (event) => {
        // Re-read after subscribing to cover commits made while disconnected.
        if (event === "ready" || event === "profileUpdated") {
          backoff = 1000;
          refreshSoon();
        }
      });
    } catch { /* Reconnect after an interrupted stream. */ }
    if (signal.aborted) return;
    reconnectTimer = window.setTimeout(subscribe, backoff);
    backoff = Math.min(30000, backoff * 2);
  }

  window.addEventListener("pagehide", () => {
    lifecycle.abort();
    clearTimeout(refreshTimer);
    clearTimeout(reconnectTimer);
  }, { once: true });
  void refresh();
  void subscribe();
}

function readPlan(html: string): PlanPreview {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const plan = doc.querySelector<HTMLElement>("[data-nemesis-plan]");
  const link = doc.querySelector<HTMLAnchorElement>("[data-nemesis-example]");
  const href = link?.getAttribute("href");
  const { fen, move, color, threat } = link?.dataset ?? {};
  return {
    weakness: plan?.textContent ?? "",
    symbol: plan?.dataset.symbol || "mistake",
    counter: doc.querySelector("[data-nemesis-counter]")?.textContent ?? "",
    example: fen && move && href?.startsWith("/analysis?")
      ? { fen, flipped: color === "black", move, href, caption: link?.textContent ?? "", arrow: threat ?? "" } : null,
  };
}
