import { ownerJson, type Credentials, type GameReview, type ImportProgress } from "../games/api.ts";
import { practiceQueue, showQueue } from "../practice.ts";
import type { PlayerProgress } from "../../progress/query.ts";
import { link } from "../games/dom.ts";
import { importStatus } from "../games/Overview.ts";
import { openingPointer } from "../games/opening-pointer.ts";
import { loadingState } from "../ui/state.ts";
import type { ReviewIndex, ReviewState } from "../../server/analysis/review-types.ts";
import { askForNewGames } from "./fresh.ts";
import { gameView } from "./game.ts";
import { historyView } from "./history.ts";
import { block, failure, leftOutNote } from "./ui.ts";
import "./review.css";

export function openReview(mount: HTMLElement, credentials: Credentials, initial?: ImportProgress) {
  const gameId = new URLSearchParams(location.search).get("game");
  mount.parentElement?.querySelector(".page-heading")?.classList.add("sr");
  const status = block("status", loadingState());
  const body = block("body");
  mount.replaceChildren(block("shell", body, status));

  let view: ReturnType<typeof gameView> | undefined;

  // Poll one request at a time. Leave the last successful view usable on a network error.
  async function poll(update: (retry: boolean) => Promise<boolean>, delay: number, retry = false) {
    try {
      if (await update(retry) && body.isConnected) window.setTimeout(() => void poll(update, delay), delay);
    } catch (error) {
      if (view) view.graph.replaceChildren(status);
      else body.before(status);
      failure(status, error, () => void poll(update, delay, true));
      // Without a board there is no way back on the page either, and a game that is gone stays gone.
      if (!view) status.append(link("← Games", "/games", "review-link"));
    }
  }

  if (!gameId) {
    const banner = block("imports");
    banner.classList.add("games-banner");
    body.before(banner);
    const queue = practiceQueue();
    // Keep history available offline.
    const progress = ownerJson<PlayerProgress>(credentials, "progress?games=1&weeks=1").catch(() => null);
    const update = historyView(body, credentials.player);
    let timer: number | undefined;
    let busy = false;
    let queued = false;
    async function refresh() {
      if (busy) { queued = true; return; }
      clearTimeout(timer);
      busy = true;
      try {
        const index = await ownerJson<ReviewIndex>(credentials, "analysis/review/games");
        status.replaceChildren();
        update(index);
        // After the first list, or it shows under the header and is pushed below the games.
        if (!queue.isConnected) {
          body.after(queue);
          void ownerJson<ImportProgress>(credentials, "import-progress").then(data => {
            const note = leftOutNote(data.leftOut);
            if (note) body.after(note);
          }).catch(() => {});
          void progress.then(data => showQueue(queue, credentials, data)).catch(() => {});
          void openingPointer(body, credentials);
        }
        if ((index.waiting ?? index.total - index.reviewed) > 0 && body.isConnected) {
          // A list of 3,000 games is almost 1 MB; it need not come every five seconds for hours.
          timer = window.setTimeout(refresh, index.reviewed ? Math.max(5000, index.total * 10) : 1500);
        }
      } catch (error) {
        failure(status, error, refresh);
      } finally {
        busy = false;
        if (queued) {
          queued = false;
          void refresh();
        }
      }
    }
    // The list keeps itself up to date from there: it asks again while a game is being checked.
    const look = async () => { if (body.isConnected && await askForNewGames(credentials) && body.isConnected) void refresh(); };
    void refresh().then(() => { if (body.querySelector(".rv-entry")) void look(); });
    importStatus(banner, credentials, initial, refresh);
    // On a phone the page is still open behind the game that was just lost.
    document.addEventListener("visibilitychange", () => { if (!document.hidden) void look(); });
    return;
  }

  const loadSaved = () => ownerJson<GameReview>(credentials, "review?" + new URLSearchParams({ gameId }));
  // Load saved practice positions alongside the grades. Reuse the same PGN
  // for the replay if grading is still in progress.
  let saved = loadSaved().catch(() => null);
  /** The PGN the board on screen was built from while the review was still running. */
  let pending: string | undefined;
  let mismatches = 0;
  const check = async (retry: boolean): Promise<boolean> => {
    if (retry) saved = loadSaved().catch(() => null);
    const review = await ownerJson<ReviewState>(credentials, "analysis/review/game?" + new URLSearchParams({ id: gameId, ...(retry ? { retry: "1" } : {}) }));
    if (review.state === "done") {
      let positions = await saved;
      // The bank may have checked the game again since the page loaded. Practice positions
      // must come from the same review as the grades, so read them again when they differ.
      if (positions?.summary?.revision !== review.result.summary.revision) {
        saved = loadSaved().catch(() => null);
        positions = await saved;
      }
      // Still different: one of the two answers is behind. Ask both again, comparing with the
      // bank, and after three tries show the grades without practice positions rather than
      // positions from another review (the same move can have another answer there).
      if (positions && positions.summary?.revision !== review.result.summary.revision) {
        if (++mismatches < 3) {
          window.setTimeout(() => void poll(check, 1100, true), 1100);
          return false;
        }
        positions = null;
      }
      status.replaceChildren();
      // A board drawn from an older PGN while waiting is rebuilt for the reviewed game.
      if (pending !== undefined && positions && positions.game.pgnHash !== pending) view = undefined;
      view ??= gameView(body, review.result, credentials);
      view.complete(review.result, positions);
      return false;
    }
    if (!view) {
      const positions = await saved;
      if (!positions) throw new Error("Couldn’t load the game.");
      view = gameView(body, positions.game, credentials);
      pending = positions.game.pgnHash;
    }
    if (review.state === "error") throw new Error(review.message);
    // The bank has no check of this game at all. Waiting would never end.
    if (review.bank === "missing") throw new Error("This game hasn’t been checked yet.");
    status.replaceChildren();
    view.progress(review.done, review.total);
    return true;
  };
  void poll(check, 1100);
}
