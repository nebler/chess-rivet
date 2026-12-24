import { themeFrame, withTheme } from "./theme.ts";
import { PATIENCE_MS, type Credentials } from "./games/api.ts";
import { watchEvents } from "./rematch/events.ts";
import { errorState, loadingState } from "./ui/state.ts";

export type ProfileExample = {
  fen: string; flipped: boolean; move: string; href: string; caption: string; arrow: string;
};
/** `ready` is false until the profile has answered once (loaded or failed). */
export type ProfilePreview = { weakness: string; symbol: string; counter?: string; example?: ProfileExample | null; ready?: boolean };

/** The live profile is independent of the opponent pinned to the current match. */
/**
 * `notice` is where a failed load is reported on a page that shows more than the profile (the
 * Nemesis game): next to the plan it could not fill, not inside the closed profile below the board.
 */
export function openNemesis(credentials: Credentials, mount: HTMLElement, onPreview?: (preview: ProfilePreview) => void, notice?: HTMLElement) {
  const base = "/api/players/" + encodeURIComponent(credentials.player);
  const lifecycle = new AbortController();
  const { signal } = lifecycle;
  if (onPreview) {
    const details = document.createElement("details");
    const summary = document.createElement("summary");
    summary.className = "profile-link";
    summary.textContent = "What Nemesis knows about you";
    details.open = location.hash === "#profile";
    window.addEventListener("hashchange", () => {
      if (location.hash === "#profile") details.open = true;
    }, { signal });
    const content = document.createElement("div");
    details.append(summary, content);
    mount.replaceChildren(details);
    mount = content;
  }
  let status: HTMLElement = loadingState();
  mount.replaceChildren(status);
  const frame = document.createElement("iframe");
  frame.title = "Nemesis profile";
  frame.className = "owner-frame";
  frame.setAttribute("sandbox", "allow-same-origin allow-top-navigation-by-user-activation");
  let observer: ResizeObserver | undefined;
  let restoreSummary = false;
  let jumpToProfile = location.hash === "#profile";
  frame.addEventListener("load", () => {
    themeFrame(frame);
    observer?.disconnect();
    const body = frame.contentDocument?.querySelector("main");
    if (!body) return;
    const fit = () => { frame.style.height = Math.ceil(body.getBoundingClientRect().height) + 2 + "px"; };
    fit();
    if (jumpToProfile && location.hash === "#profile") {
      jumpToProfile = false;
      mount.closest("details[open]")?.scrollIntoView({ block: "start" });
    }
    observer = new ResizeObserver(fit);
    observer.observe(body);
    if (restoreSummary && document.activeElement === frame) {
      body.querySelector<HTMLElement>(".nem-extra > summary")?.focus({ preventScroll: true });
    }
    restoreSummary = false;
  });

  let updating = false;
  let queued = false;
  let html = "";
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
      if (!response.ok) throw new Error(response.status === 401 ? "Check your owner token." : "Could not load the view.");
      const next = await response.text();
      if (signal.aborted) return;
      if (html !== next) {
        const doc = new DOMParser().parseFromString(next, "text/html");
        for (const script of doc.querySelectorAll("script")) script.remove();
        const focus = doc.querySelector<HTMLElement>("[data-nemesis-focus]");
        const board = doc.querySelector<HTMLAnchorElement>(".nem-head .nem-board");
        const data = board?.dataset;
        const href = board?.getAttribute("href");
        onPreview?.({
          weakness: focus ? doc.querySelector(".nem-head h1")?.textContent?.trim() || "" : "",
          symbol: focus?.dataset.symbol || "mistake",
          counter: doc.querySelector(".nem-head .nem-counter")?.textContent ?? "",
          example: data?.fen && data.move && href?.startsWith("/analysis?") ? {
            fen: data.fen, flipped: data.color === "black", move: data.move, href,
            caption: board?.parentElement?.querySelector(".nem-caption")?.textContent ?? "", arrow: data.threat ?? "",
          } : null,
        });
        const play = doc.querySelector("a.nem-play");
        if (play && location.pathname === "/rematch") {
          play.setAttribute("href", location.pathname + location.search + "#app");
          play.textContent = "Back to board";
        }
        // A reply diagram can give away the square requested in Practice. Use
        // the same disclosure as the profile's best moves, including for SVGs.
        for (const caption of doc.querySelectorAll(".nem-example > .nem-caption")) {
          const diagram = caption.previousElementSibling;
          if (!diagram?.getAttribute("data-threat")) continue;
          const answer = doc.createElement("details");
          answer.className = "nem-answer nem-threat";
          const toggle = doc.createElement("summary");
          toggle.innerHTML = '<span class="nem-show">Show threat</span><span class="nem-hide">Hide threat</span>';
          caption.replaceWith(answer);
          answer.append(toggle, caption);
          const image = diagram.querySelector(".board");
          const label = image?.getAttribute("aria-label");
          if (label) image!.setAttribute("aria-label", label.split(", arrow from ")[0]!);
        }
        const style = doc.createElement("style");
        style.textContent = `
          .nem-example:has(.nem-threat[open]) svg { color: var(--board-bad) }
          .nem-example:has(.nem-threat:not([open])) .nem-target { box-shadow: none }
        `;
        doc.head.append(style);
        const previous = frame.contentDocument;
        restoreSummary = !!previous?.activeElement?.matches(".nem-extra > summary");
        if (previous?.querySelector(".nem-extra[open]")) doc.querySelector(".nem-extra")?.setAttribute("open", "");
        // Keep a deliberate reveal across a count update, never across a different puzzle.
        for (const answer of doc.querySelectorAll<HTMLDetailsElement>(".nem-answer")) {
          const board = answer.previousElementSibling;
          answer.open = Array.from(previous?.querySelectorAll(".nem-answer[open]") ?? []).some(old =>
            old.previousElementSibling?.getAttribute("href") === board?.getAttribute("href") &&
            old.previousElementSibling?.getAttribute("data-fen") === board?.getAttribute("data-fen") &&
            old.textContent === answer.textContent);
        }
        frame.srcdoc = withTheme(`<!doctype html>${doc.documentElement.outerHTML}`);
        html = next;
      }
      if (!frame.isConnected) mount.replaceChildren(frame);
      status.remove();
    } catch (error) {
      if (signal.aborted) return;
      status.remove();
      status = errorState(frame.isConnected ? "Couldn’t refresh the profile."
        : notice ? "Couldn’t load the Nemesis plan. You can still play." : error, () => void refresh());
      // No plan is coming: release the place the game page was holding for it.
      if (!frame.isConnected) onPreview?.({ weakness: "", symbol: "mistake" });
      if (notice && !frame.isConnected) notice.replaceChildren(status);
      else {
        mount.append(status);
        // On the Nemesis page the profile sits in a closed disclosure; a failure must not hide there.
        mount.closest("details")?.setAttribute("open", "");
      }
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
    observer?.disconnect();
    clearTimeout(refreshTimer);
    clearTimeout(reconnectTimer);
  }, { once: true });
  void refresh();
  void subscribe();
}
