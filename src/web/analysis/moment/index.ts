import { gameUrl } from "../../games/routes.ts";
import { costliestNote, lessonLink, noMistakesFound, vocab, mistakeLabel } from "../../vocab.ts";
import { rememberAnalysisPractice } from "../../analysisPractice.ts";
import { takeTurn } from "../../rematch/studies.ts";
import { practiceAt, practiceHeadline } from "../../practice.ts";
import { Chess } from "chess.js";
import { positions } from "../shared/positions.ts";
import { scanDelay } from "../shared/scan.ts";
import { Stage } from "../shared/stage.ts";
import type { MomentReplay, ScanMove, ScanState } from "../../../server/analysis/moment.ts";
import { film, type FilmOptions, type TryResult } from "../shared/film.ts";
import type { MomentRecord } from "../../../domain/types.ts";
import type { AnalysisContext, AnalysisView } from "../types.ts";
import { explain, teaser } from "../../review/why.ts";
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
  const note = node("p", "an-note", `${vocab.winChance} rose to ${recovery.win}% by move ${recovery.moveNumber}. `);
  const later = recovery.later;
  if (later) {
    const button = node("button", "control", lessonLink(later.moveNumber));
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
const histories = new WeakMap<AnalysisContext, ReturnType<typeof positions>>();
function recorded(ctx: AnalysisContext) {
  if (!histories.has(ctx)) histories.set(ctx, positions(ctx.game.pgn));
  return histories.get(ctx);
}

export function reviewFilm(ctx: AnalysisContext, detail: MomentReplay, place: Pick<FilmOptions, "lead" | "tail" | "onHeading"> = {}) {
  const replies = new Map<string, TryResult>();
  const { moment, lesson, action } = practiceAt(ctx.review.practiceMoments ?? ctx.review.moments, detail.ply, detail.fenBefore, detail.played.uci);
  return film(detail, {
    ...place,
    mistake: moment ? mistakeLabel(moment.kind, moment.ply, ctx.review.summary) : undefined,
    practice: action,
    drillThreat: lesson?.kind === "missed-threat" ? lesson.evidence.threat?.uci : undefined,
    protectedPosition: Boolean(lesson),
    history: recorded(ctx)?.history,
    onAttempt: attempt => rememberAnalysisPractice(ctx.credentials.player, ctx.game, detail, attempt),
    async tryMove(fen, uci) {
      const key = fen + " " + uci;
      const cached = replies.get(key);
      if (cached) return cached;
      const result = await ctx.api<TryResult>("moment/try", { method: "POST", body: { fen, uci, owner: detail.owner } });
      replies.set(key, result);
      return result;
    },
  });
}

export function loadDetail(ctx: AnalysisContext, ply: number) {
  return ctx.api<MomentReplay>(`moment/at?${new URLSearchParams({ game: ctx.game.gameId, ply: String(ply), replay: "1" })}`);
}

/** The mistake in the words of the review page, so both pages give one reason. A practice answer stays out of it. */
export function reasonFor(d: MomentReplay, practice?: MomentRecord) {
  if (d.best?.uci === d.played.uci || !d.punish.line.length && !d.bestLine?.length) return null;
  const move = {
    color: d.owner, san: d.played.san, fenBefore: d.fenBefore, fenAfter: d.fenAfter, note: "mistake",
    best: d.best && { san: d.best.san, uci: d.best.uci, from: d.best.from, to: d.best.to },
    bestLine: d.bestLine?.map(step => step.san) ?? [], replyLine: d.punish.line.map(step => step.san),
    reply: d.punish.line[0] ?? null,
  };
  if (!practice) return explain(move, d.owner);
  const threat = practice.kind === "missed-threat";
  return teaser(move, { ...move, best: null, bestLine: [], ...(threat && { reply: null, replyLine: [] }) }, d.owner);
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
  picker.setAttribute("aria-label", "Choose a move for a lesson");
  if (selected === null) picker.add(new Option("Choose a move", "", true, true));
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
  label: vocab.lesson,
  open(mount, ctx) {
    const record = recorded(ctx);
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
      if (!placeholder.isConnected) root.replaceChildren(node("h2", "an-head", vocab.lesson), placeholder);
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
      const { lesson } = practiceAt(ctx.review.practiceMoments ?? ctx.review.moments, detail.ply, detail.fenBefore, detail.played.uci);
      // Only a move that cost something has a reason. The others keep the sentence of their check.
      const reason = detail.before - detail.after >= 8 ? reasonFor(detail, lesson) : null;
      const rule = node("p", "an-rule");
      rule.append(node("small", "", "For your next game"), reason?.habit ?? detail.finding.rule);
      const index = ctx.losses.findIndex((g) => g.gameId === ctx.game.gameId);
      const next = ctx.losses[index + 1];
      const actions = node("div", "an-actions");
      actions.append(takeTurn(ctx.credentials, { gameId: ctx.game.gameId, pgnHash: ctx.game.pgnHash, ply }, "Play Nemesis from here"));
      const review = node("a", "review-link", "Review this move");
      review.href = gameUrl(ctx.game.gameId, ply);
      actions.append(review);
      if (next) {
        const button = node("button", "control", `Next loss: ${next.opponent}`);
        button.type = "button";
        button.addEventListener("click", () => ctx.select(next.gameId));
        actions.append(button);
      }
      playing?.stop();
      // Name the threat itself when the board can show it before the move; otherwise the review's finding.
      // While a drill keeps the threat hidden, the heading names only what is in danger.
      const head = node("h2", "an-head");
      const headline = reason?.text ?? practiceHeadline(detail.finding.headline, detail.best?.san, detail.played.san);
      const film = reviewFilm(ctx, detail, {
        tail: [rule, actions],
        onHeading: () => { head.textContent = film.heading() ?? headline; },
      });
      playing = film;
      const saved = history.state?.lesson;
      if (saved?.fen === detail.fenBefore && saved.hash === ctx.game.pgnHash) film.restore(saved);
      head.textContent = film.heading() ?? headline;
      const lineWrap = node("div", "an-moment-game");
      const repeats = record?.repeats(detail.fenBefore).filter(at => at !== ply) ?? [];
      if (repeats.length) {
        const links = node("div", "an-repeats");
        links.append(node("strong", "", "Same position, another chance"));
        for (const at of repeats) {
          const other = scan.moves.find(m => m.ply === at);
          if (!other) continue;
          const link = node("button", "control", lessonLink(other.moveNumber) + " →");
          link.type = "button";
          link.onclick = () => ctx.open(ctx.game.gameId, "moment", { ply: at, hash: ctx.game.pgnHash });
          links.append(link);
        }
        lineWrap.append(links);
      }
      const chooseMove = (p: number) => {
        if (p === ply && !root.classList.contains("is-swapping")) return;
        const url = new URL(location.href);
        url.searchParams.set("ply", String(p));
        url.searchParams.set("hash", ctx.game.pgnHash);
        history.replaceState({ ...history.state, lesson: {
          ...film.checkpoint(), fen: detail.fenBefore, hash: ctx.game.pgnHash,
        } }, "");
        history.pushState(null, "", url);
        void show(p);
      };
      const jump = node("details", "an-jump");
      const summary = node("summary", "control", "Move " + detail.moveNumber);
      summary.setAttribute("aria-label", "Move " + detail.moveNumber + ", choose another move");
      const choices = node("div", "an-jump-list");
      jump.append(summary, choices);
      for (const m of scan.moves) {
        const button = node("button", "control", String(m.moveNumber));
        button.type = "button";
        button.setAttribute("aria-label", "Move " + m.moveNumber + ", " + m.san);
        if (m.ply === ply) button.setAttribute("aria-current", "step");
        button.onclick = () => {
          jump.open = false;
          summary.focus({preventScroll:true});
          chooseMove(m.ply);
        };
        choices.append(button);
      }
      jump.onkeydown = e => {
        if (e.key === "Escape") { jump.open = false; summary.focus(); }
      };
      jump.ontoggle = () => {
        if (!jump.open) return;
        const current = choices.querySelector<HTMLElement>("[aria-current]");
        if (current) choices.scrollTop = current.offsetTop - choices.clientHeight / 2;
      };
      const trend = node("details", "an-trend");
      trend.open = !matchMedia("(max-width: 860px)").matches;
      trend.append(node("summary", "an-note", "Lessons on other moves"),
        node("p", "an-note", vocab.winChance + " after your moves." + (scan.moves.length >= 3
          ? " The filled dot is this move. Red rings mark moves with lessons that cost at least 10 points." : "")),
        gameLine(scan.moves, ply, chooseMove));
      lineWrap.append(trend);
      const returnToBoard = root.querySelector(".an-moment-game")?.contains(document.activeElement);
      root.classList.remove("is-swapping");
      const restoreJump = root.querySelector(".an-jump")?.contains(document.activeElement);
      root.replaceChildren(...(scan.moves.length > 1 ? [jump] : []), head, ...(detail.source === "preview" ? [node("p", "an-note", "Preview · this move is unconfirmed")]
          : scan.decisivePly === null && ply === scan.openPly ? [node("p", "an-note", costliestNote)] : []),
        ...(detail.recovery ? [recoveryNote(ctx, detail.recovery)] : []),
        playing.el, ...(scan.moves.length > 1 ? [lineWrap] : []));
      if (restoreJump) summary.focus({ preventScroll: true });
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
        else fail("Couldn’t load the lesson.", reconnect);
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
        // Without a confirmed lesson, open the biggest counted mistake as an unconfirmed move, like Review does.
        const lead = state.decisivePly ?? state.openPly ?? null;
        if (requested === null && lead === null) {
          const line = node("div", "an-moment-game");
          line.append(node("p", "an-note", vocab.winChance + " after each of your moves"),
            gameLine(state.moves, null, ply => ctx.open(ctx.game.gameId, "moment", { ply, hash: ctx.game.pgnHash })));
          root.replaceChildren(node("h2", "an-head", noMistakesFound), line);
        } else if (requested === null) void show(lead!);
        else if (/^\d+$/.test(requested) && state.moves.some(m => m.ply === Number(requested))) void show(Number(requested));
        else fail("This move is unavailable. Try again to open the lesson.", () => ctx.open(ctx.game.gameId, "moment"));
      }
    }

    showLoading("Checking every move…");
    void poll();
    return () => { alive = false; window.clearTimeout(timer); playing?.stop(); };
  },
};
