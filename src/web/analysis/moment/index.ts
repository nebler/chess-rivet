import { takeTurn } from "../../rematch/studies.ts";
import { isTrainableMoment } from "../../../puzzles/eligibility.ts";
import { Chess } from "chess.js";
import { scanDelay } from "../shared/scan.ts";
import { Stage } from "../shared/stage.ts";
import type { MomentReplay, ScanMove, ScanState } from "../../../server/analysis/moment.ts";
import { film, type TryResult } from "../shared/film.ts";
import type { AnalysisContext, AnalysisView } from "../types.ts";
import "./moment.css";

/**
 * "The moment": the move that cost the game, played on the board. The page is a headline,
 * the film, the game as one line you can click, and one rule.
 */

function node<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = "") {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text) el.textContent = text;
  return el;
}

export function recoveryNote(ctx: AnalysisContext, recovery: NonNullable<MomentReplay["recovery"]>) {
  const note = node("p", "an-note", `You recovered to an estimated ${recovery.win}% win chance by move ${recovery.moveNumber}. `);
  const later = recovery.later;
  if (later) {
    const button = node("button", "control", `Review ${later.moveNumber}${ctx.game.color === "white" ? "." : "…"}${later.san}`);
    button.type = "button";
    button.onclick = () => ctx.open(ctx.game.gameId, "moment", { ply: later.ply, hash: ctx.game.pgnHash });
    note.append(button);
  }
  return note;
}

export function loading(text: string, done = 0, total = 0) {
  const el = node("div", "an-loading");
  const bar = node("span");
  const fill = node("i");
  fill.style.transform = `scaleX(${total ? Math.max(0.03, done / total) : 0.03})`;
  bar.append(fill);
  el.append(node("p", "an-note", total ? `${text} ${done} of ${total}` : text), bar);
  el.setAttribute("role", "status");
  return el;
}

/** Both review views compare the same estimates shown by the replay meter. */
export function reviewFilm(ctx: AnalysisContext, detail: MomentReplay, lead?: HTMLElement) {
  const replay = film(detail, {
    ...(lead ? { lead } : {}),
    tryMove: (fen, uci) => ctx.api<TryResult>("moment/try", { method: "POST", body: { fen, uci, owner: detail.owner } }),
  });
  // The estimate belongs to the original decision, even several replies into a variation.
  const tracks = replay.el.querySelector<HTMLElement>(".an-choices")!;
  tracks.setAttribute("role", "group");
  tracks.setAttribute("aria-label", `Replies after ${detail.played.san}`);
  replay.el.querySelector(".an-meter-label")?.append(node("span", "an-after", ` after ${detail.played.san}`));
  const pair = replay.el.querySelector<HTMLElement>(".an-pair")!;
  if (pair.childElementCount) {
    const label = "Estimated win chance";
    pair.setAttribute("role", "group");
    pair.setAttribute("aria-label", label);
    pair.querySelectorAll("button").forEach((button, index) => {
      const score = (index === 0 ? detail.after : detail.before) + "%";
      button.append(node("span", "an-option-score", score));
      button.setAttribute("aria-label", `${button.getAttribute("aria-label")}. ${label} ${score}`);
    });
    // Both entry buttons follow the choices in tab order. One also disappears on entry.
    replay.el.addEventListener("click", event => {
      if (!pair.hidden && event.detail === 0 && event.target instanceof Element && !pair.contains(event.target)) {
        pair.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus();
      }
    });
  }
  return replay;
}

export function loadDetail(ctx: AnalysisContext, ply: number) {
  return ctx.api<MomentReplay>(`moment/at?${new URLSearchParams({ game: ctx.game.gameId, ply: String(ply), replay: "1" })}`);
}

/** The game as one fine line of the owner's win chance; the costly moves are dots you can open. */
function gameLine(moves: readonly ScanMove[], selected: number | null, choose: (ply: number) => void) {
  const el = node("div", "an-moment-line");
  const x = (i: number) => (moves.length === 1 ? 50 : (i / (moves.length - 1)) * 100);
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 100 100");
  svg.setAttribute("preserveAspectRatio", "none");
  svg.setAttribute("aria-hidden", "true");
  const mid = document.createElementNS(ns, "line");
  mid.setAttribute("x1", "0"); mid.setAttribute("x2", "100"); mid.setAttribute("y1", "50"); mid.setAttribute("y2", "50");
  mid.setAttribute("class", "mid");
  const path = document.createElementNS(ns, "polyline");
  path.setAttribute("points", moves.map((m, i) => `${x(i)},${100 - m.after}`).join(" "));
  svg.append(mid, path);
  el.append(svg);
  const picker = node("select", "an-moment-picker");
  picker.setAttribute("aria-label", "Replay a move");
  if (selected === null) picker.add(new Option("Choose a move to replay", "", true, true));
  picker.addEventListener("change", () => { if (picker.value) choose(Number(picker.value)); });
  moves.forEach((m, i) => {
    const costly = m.confirmed && m.drop >= 10;

    const title = `Move ${m.moveNumber}: ${m.san}, ${m.before}% → ${m.after}%`;
    const option = node("option", "", title);
    option.value = String(m.ply);
    option.selected = m.ply === selected;
    picker.append(option);
    if (moves.length < 3 || (!costly && m.ply !== selected)) return;
    const dot = node("button", "an-moment-dot");
    dot.type = "button";
    dot.style.left = `${x(i)}%`;
    dot.style.top = `${100 - m.after}%`;
    dot.title = title;
    dot.setAttribute("aria-label", title);
    if (m.ply === selected) dot.setAttribute("aria-current", "step");
    dot.addEventListener("click", () => choose(m.ply));
    el.append(dot);
  });
  if (moves.length < 3) return picker;
  const wrap = node("div", "an-moment-timeline");
  wrap.append(el, picker);
  return wrap;
}

export const view: AnalysisView = {
  id: "moment",
  label: "The moment",
  open(mount, ctx) {
    let alive = true;
    let timer: number | undefined;
    let playing: ReturnType<typeof film> | null = null;
    let request = 0;
    let scan: Extract<ScanState, { state: "done" }> | null = null;
    const root = node("div", "an-moment");
    mount.replaceChildren(root);
    const placeholder = node("div", "an-film an-moment-placeholder");
    const board = node("div", "an-film-board");
    const stage = new Stage(ctx.game.color, { coords: true });
    const chess = new Chess();
    try { chess.loadPgn(ctx.game.pgn); } catch { chess.reset(); }
    stage.set(chess.fen());
    board.append(stage.el);
    const status = node("div", "an-film-side");
    placeholder.append(board, status);

    function showLoading(label: string, done = 0, total = 0) {
      status.replaceChildren(loading(label, done, total));
      if (!placeholder.isConnected) root.replaceChildren(node("h2", "an-head", "The moment"), placeholder);
    }

    const fail = (text: string, retry: () => void) => {
      playing?.stop();
      playing = null;
      root.classList.remove("is-swapping");
      const again = node("button", "control", "Try again");
      again.type = "button";
      again.addEventListener("click", retry);
      const actions = node("div", "an-actions");
      actions.append(again);
      root.replaceChildren(node("p", "an-note", text), actions);
    };

    async function show(ply: number) {
      if (!scan) return;
      const mine = ++request;
      const first = !playing;
      if (first) showLoading("Setting up the position…");
      else root.classList.add("is-swapping");
      let detail: MomentReplay;
      try { detail = await loadDetail(ctx, ply); }
      catch { if (alive && mine === request) fail("The engine couldn't look at this move.", () => void show(ply)); return; }
      if (!alive || mine !== request) return;
      playing?.stop();
      playing = reviewFilm(ctx, detail);

      const head = node("h2", "an-head", detail.finding.headline);
      const lineWrap = node("div", "an-moment-game");
      lineWrap.append(node("p", "an-note", "Estimated win chance after each of your moves"), gameLine(scan.moves, ply, (p) => {
        if (p === ply && !root.classList.contains("is-swapping")) return;
        const url = new URL(location.href);
        url.searchParams.set("ply", String(p));
        url.searchParams.set("hash", ctx.game.pgnHash);
        history.pushState(null, "", url);
        void show(p);
      }));
      const rule = node("p", "an-rule");
      rule.append(node("small", "", "Over the board"), detail.finding.rule);
      const index = ctx.losses.findIndex((g) => g.gameId === ctx.game.gameId);
      const next = ctx.losses[index + 1];
      const actions = node("div", "an-actions");
      actions.append(takeTurn(ctx.credentials, { gameId: ctx.game.gameId, pgnHash: ctx.game.pgnHash, ply }));
      const lesson = ctx.review.moments.find(m => m.ply === ply && m.fen === detail.fenBefore && isTrainableMoment(m));
      if (lesson) {
        const practice = node("a", "button-primary", "Practise this position");
        practice.href = `/drills?moment=${encodeURIComponent(lesson.momentId)}`;
        actions.append(practice);
      }
      if (next) {
        const button = node("button", lesson ? "control" : "button-primary", `Next loss: ${next.opponent}`);
        button.type = "button";
        button.addEventListener("click", () => ctx.select(next.gameId));
        actions.append(button);
      }
      const returnToBoard = root.querySelector(".an-moment-game")?.contains(document.activeElement);
      root.classList.remove("is-swapping");
      root.replaceChildren(head, ...(detail.source === "preview" ? [node("p", "an-note", "Preview · this move is unconfirmed")] : []),
        ...(detail.recovery ? [recoveryNote(ctx, detail.recovery)] : []),
        playing.el, ...(scan.moves.length > 1 ? [lineWrap] : []), rule, actions);
      if (returnToBoard) {
        head.tabIndex = -1;
        head.focus({ preventScroll: true });
        head.scrollIntoView({ block: "start" });
      }
    }

    let misses = 0;
    let delay = scanDelay();
    function reconnect() {
      delay = scanDelay();
      misses = 0;
      showLoading("Reconnecting…");
      void poll(true);
    }
    async function poll(retry = false) {
      let state: ScanState;
      try { state = await ctx.api<ScanState>(`moment/scan?${new URLSearchParams({ game: ctx.game.gameId, ...(retry ? { retry: "1" } : {}) })}`); }
      catch {
        if (!alive) return;
        if (++misses < 3) timer = window.setTimeout(() => void poll(), 1500);
        else fail("Couldn’t load the analysis.", reconnect);
        return;
      }
      misses = 0;
      if (!alive) return;
      if (state.state === "running") {
        const next = delay(state.done);
        if (next === null) return fail("No progress for 90 seconds. Check again to resume.", reconnect);
        showLoading("Checking every move", state.done, state.total);
        timer = window.setTimeout(() => void poll(), next);
      } else if (state.state === "error") fail(state.message, reconnect);
      else if (!state.moves.length) root.replaceChildren(node("p", "an-note", "This game has no moves of yours to look at."));
      else {
        scan = state;
        const requested = new URLSearchParams(location.search).get("ply");
        if (requested === null && state.decisivePly === null) {
          const line = node("div", "an-moment-game");
          line.append(node("p", "an-note", "Estimated win chance after each of your moves"),
            gameLine(state.moves, null, ply => ctx.open(ctx.game.gameId, "moment", { ply, hash: ctx.game.pgnHash })));
          root.replaceChildren(node("h2", "an-head", "No turning point was confirmed."), line);
        } else if (requested === null) void show(state.decisivePly!);
        else if (/^\d+$/.test(requested) && state.moves.some(m => m.ply === Number(requested))) void show(Number(requested));
        else fail("This move is unavailable. Try again to see the key move.", () => ctx.open(ctx.game.gameId, "moment"));
      }
    }

    showLoading("Checking every move…");
    void poll();
    return () => { alive = false; window.clearTimeout(timer); playing?.stop(); };
  },
};
