import { Chess } from "chess.js";
import type { Cause, DecidedResult, Guess } from "../../../server/analysis/decided-analyse.ts";
import { isTrainableMoment } from "../../../puzzles/eligibility.ts";
import { practiceAt, practiceHeadline, practiceLink, practiceNote } from "../../practice.ts";
import { loadDetail, loading, reasonFor, recoveryNote, reviewFilm } from "../moment/index.ts";
import { scanDelay } from "../shared/scan.ts";
import { Stage } from "../shared/stage.ts";
import { boardFrame } from "../../ui/board-frame.ts";
import type { AnalysisView } from "../types.ts";
import { costliestMove, noMistakesFound, noTurningPoint } from "../../vocab.ts";
import { GUESSES, answers, clockText, guessLabel, rule, tally, verdict } from "./copy.ts";
import "./decided.css";

/**
 * "What decided it? You guess first." Six taps while the engine checks the game; then the
 * engine's answer against the guess, and the same four-beat film of the move that turned it.
 */

type Poll =
  | { status: "running"; done: number; total: number }
  | { status: "done"; result: DecidedResult }
  | { status: "error"; error: string };

function gradable(r: DecidedResult, guess: Guess) {
  return !!r.decisive && r.story?.source !== "preview" && guess !== "unsure" && guess !== "outplayed" && r.causes.some(c => c !== "move") &&
    (guess !== "clock" || r.decisive?.clockLeft != null || r.causes.includes("clock"));
}

function readStore<T>(key: string): Record<string, T> {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? "{}");
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch { return {}; }
}
function writeStore(key: string, gameId: string, value: unknown) {
  try {
    const all = readStore<unknown>(key);
    if (value === null) delete all[gameId]; else all[gameId] = value;
    localStorage.setItem(key, JSON.stringify(all));
  } catch { /* the guess lasts for this page only */ }
}

function node<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = "") {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text) el.textContent = text;
  return el;
}

export const view: AnalysisView = {
  id: "decided",
  label: "Guess the cause",
  open(mount, ctx) {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let result: DecidedResult | null = null;
    let progress = { done: 0, total: 0 };
    let misses = 0;
    let delay = scanDelay();
    let playing: ReturnType<typeof reviewFilm> | null = null;
    const key = `chess-rivet:decided:v2:${encodeURIComponent(ctx.credentials.player)}`;
    const game = JSON.stringify([ctx.game.gameId, ctx.game.pgnHash]);
    let first = readStore<Guess>(key)[game];
    let guess: Guess | null = readStore<Guess>(key + ":latest")[game] ?? first ?? null;
    const root = node("div", "an-decided");
    mount.replaceChildren(root);

    const poll = async (retry = false) => {
      try {
        const reply = await ctx.api<Poll>(`decided/game?${new URLSearchParams({ gameId: ctx.game.gameId, ...(retry ? { retry: "1" } : {}) })}`);
        if (!alive) return;
        misses = 0;
        if (reply.status === "done") {
          result = reply.result;
          if (guess) void reveal();
          else root.querySelector(".an-decided-end .an-note")!.textContent = endLine();
        } else if (reply.status === "error") fail();
        else {
          const next = delay(reply.done);
          if (next === null) return fail("No progress for 90 seconds. Check again to resume.");
          progress = { done: reply.done, total: reply.total };
          if (guess) root.querySelector(".an-loading")?.replaceWith(loading("Checking every move:", progress.done, progress.total));
          timer = setTimeout(poll, next);
        }
      } catch {
        if (!alive) return;
        if (++misses <= 10) timer = setTimeout(poll, 1500); else fail();
      }
    };

    function fail(message = "The engine couldn't check this game.") {
      const again = node("button", "control", "Try again");
      again.type = "button";
      again.addEventListener("click", () => { misses = 0; delay = scanDelay(); ask(); void poll(true); });
      const actions = node("div", "an-actions");
      actions.append(again);
      root.replaceChildren(node("p", "an-note", message), actions);
    }

    function endLine(plyCount?: number, lastClock?: number) {
      const move = result?.plies.at(-1)?.moveNumber ?? (plyCount === undefined ? null : Math.ceil(plyCount / 2));
      const termination = result?.termination ?? ctx.game.termination;
      const end = /resign/i.test(termination) ? "You resigned" :
        /timeout|on time|time ?forfeit/i.test(termination) ? "You ran out of time" :
        /mate/i.test(termination) ? "You were checkmated" : "The game ended";
      const clock = result?.plies.findLast((ply) => ply.side === "owner")?.clock ?? lastClock;
      return `${end}${move ? ` on move ${move}` : ""}${clock != null && !/time/i.test(termination) ? ` with ${clockText(clock)} left after your last move` : ""}.`;
    }

    /** Step 1: the question, over the position the game ended in. */
    function ask() {
      playing?.stop();
      const stage = new Stage(ctx.game.color, { coords: true });
      let plyCount: number | undefined;
      let lastClock: number | undefined;
      try {
        const chess = new Chess();
        chess.loadPgn(ctx.game.pgn);
        stage.set(chess.fen());
        const history = chess.history({ verbose: true });
        plyCount = history.length;
        const owner = ctx.game.color === "white" ? "w" : "b";
        const last = history.findLast((move) => move.color === owner);
        const comment = chess.getComments().find(({ fen }) => fen === last?.after)?.comment;
        const time = comment?.match(/\[%clk (\d+):(\d+):(\d+(?:\.\d+)?)\]/);
        if (time) lastClock = Number(time[1]) * 3600 + Number(time[2]) * 60 + Number(time[3]);
      } catch { /* an empty board is fine */ }
      const board = node("div", "an-decided-end");
      board.append(stage.el, node("p", "an-note", endLine(plyCount, lastClock)));
      const chips = node("div", "an-decided-chips");
      for (const g of GUESSES) {
        const chip = node("button", "control", g.label);
        chip.type = "button";
        chip.setAttribute("aria-pressed", String(guess === g.id));
        chip.addEventListener("click", () => {
          guess = g.id;
          if (!first) { first = g.id; writeStore(key, game, first); }
          writeStore(key + ":latest", game, g.id);
          if (result) void reveal();
          else {
            for (const c of chips.children) c.setAttribute("aria-pressed", String(c === chip));
            side.querySelector(".an-loading")?.remove();
            side.append(loading("Checking every move:", progress.done, progress.total));
          }
        });
        chips.append(chip);
      }
      const side = node("div", "an-decided-ask");
      side.append(node("h2", "an-head", "What did you miss?"), node("p", "an-note", "Which mistake cost you the game?"), chips);
      const grid = node("div", "an-decided-grid");
      grid.append(board, side);
      root.replaceChildren(grid);
    }

    /** Step 2: the answer against the guess, then the film. */
    async function reveal() {
      if (!result || !guess) return;
      const r = result;
      const story = r.story;
      const [bold, grey] = !r.decisive && !story ? (r.openPly == null ? [noMistakesFound, ""] : [noTurningPoint, costliestMove]) : story
        ? [story.headline, story.source === "preview" ? "Preview · saved game unavailable" : ""]
        : verdict(guess, r);
      const kicker = node("p", "an-kicker", `Your guess · ${guessLabel(guess)}`);
      const change = node("button", "", "Change");
      change.type = "button";
      change.addEventListener("click", () => {
        const index = GUESSES.findIndex(g => g.id === guess);
        guess = null;
        ask();
        root.querySelectorAll<HTMLButtonElement>(".an-decided-chips button")[index]?.focus();
      });
      kicker.append(change);
      // A practice drill asks for this threat elsewhere: until the replay shows it, name no attacker or move.
      const drill = story && (ctx.review.practiceMoments ?? ctx.review.moments).find(m => m.ply === story.ply);
      const drillThreat = drill?.kind === "missed-threat" && isTrainableMoment(drill) ? drill.evidence.threat?.uci : undefined;
      let headline = drill ? practiceHeadline(bold, drill.bestSan, drill.playedSan) : bold;
      const head = node("h2", "an-head", drillThreat ? "They had a threat ready on this move." : headline);
      const sub = node("p", "an-sub", grey);

      const facts = node("p", "an-decided-facts");
      const m = r.decisive;
      if (m?.clockLeft != null) {
        const clock = node("span");
        clock.append(node("b", "", clockText(m.clockLeft)), " on your clock");
        facts.append(clock);
      }
      if (first) writeStore(key + ":v3:causes", game, gradable(r, first) ? answers(r) : null);
      const score = tally(readStore<Guess>(key), readStore<readonly Cause[]>(key + ":v3:causes"));
      if (score) facts.append(node("span", "", score));
      if (story && guess !== "unsure") {
        facts.prepend(node("span", "", !gradable(r, guess)
          ? guess === "clock" && m?.clockLeft == null ? "No clock data. Ungraded." : "Ungraded. No confirmed answer."
          : guess === "clock" ? r.clock.lostOnTime && r.causes.includes("clock") ? "You ran out of time." : r.causes.includes("clock") ? "You had under 10% of your starting time left." : "No sign of time trouble on this move."
          : answers(r).includes(guess) ? "Your guess matched." : `Not quite. The moves point to “${guessLabel(r.causes.find(c => c !== "move")!)}”.`));
      }

      const lead = node("div", "an-decided-lead");
      lead.append(head, kicker, ...(grey ? [sub] : []), ...(facts.childNodes.length ? [facts] : []));

      const ruleLine = node("p", "an-rule");
      if (story?.recovery) lead.append(recoveryNote(ctx, story.recovery));
      ruleLine.append(node("small", "", "Over the board"), story?.rule ?? rule(r));
      // Nothing confirmed: still show the move that cost the most, ungraded and without a cause.
      const ply = story?.ply ?? (m ? m.ply - 1 : null) ?? r.openPly ?? null;
      const primary = ply === null ? "button-primary" : "control";
      const actions = node("div", "an-actions");
      const index = ctx.losses.findIndex((g) => g.gameId === ctx.game.gameId);
      const next = ctx.losses[index + 1];
      if (next) {
        const button = node("button", primary, `Next loss: ${next.opponent}`);
        button.type = "button";
        button.addEventListener("click", () => ctx.select(next.gameId));
        actions.append(button);
      }

      const slot = node("div", "an-decided-film");
      if (ply === null) {
        slot.append(lead);
        root.replaceChildren(slot, actions);
        return;
      }
      // Hold the film's place while the position loads: an empty board where the board will be and
      // Practice where it will stay. The rule and "Next loss" arrive with the film, below it, so no
      // button ever takes the place of another.
      const practice = drill && isTrainableMoment(drill) ? practiceLink(drill.momentId) : null;
      const pending = node("div", "an-film an-lesson");
      pending.setAttribute("aria-busy", "true");
      const blank = node("div", "an-stage");
      blank.setAttribute("aria-hidden", "true");
      const frame = boardFrame(blank, { className: "an-film-board", evaluation: ctx.game.color });
      frame.evaluate(null);
      const side = node("div", "an-film-side");
      const leadBox = node("div", "an-film-lead");
      leadBox.append(lead);
      side.append(leadBox, ...(practice ? [practice] : []), loading("Setting up the board…"));
      pending.append(frame.el, side);
      slot.append(pending);
      root.replaceChildren(slot);
      try {
        // The decided route counts plies from 1; the moment route from 0.
        const detail = await loadDetail(ctx, ply);
        if (!alive || !slot.isConnected) return;
        playing?.stop();
        // The heading follows the board: concealed while the drill hides the threat, a defense once one is explained.
        // The film's reason and habit are the review's, so a mistake has one story on every page.
        const reason = detail.before - detail.after >= 8 ? reasonFor(detail, practiceAt(ctx.review.practiceMoments ?? ctx.review.moments, detail.ply, detail.fenBefore, detail.played.uci).lesson) : null;
        if (story && reason) headline = reason.text;
        const refresh = () => { head.textContent = film.solved() ?? (drillThreat && film.concealed() ? film.heading()! : headline); };
        const film = reviewFilm(ctx, detail, {
          lead, onHeading: refresh,
        });
        playing = film;
        refresh();
        slot.replaceChildren(playing.el);
        if (reason?.habit || !story) ruleLine.lastChild!.textContent = reason?.habit ?? detail.finding.rule;
        root.append(ruleLine, actions);
      } catch {
        if (alive && slot.isConnected) {
          const retry = node("button", "control", "Retry position");
          retry.onclick = () => void reveal();
          slot.replaceChildren(lead, practice ?? practiceNote(drill),
            node("p", "an-note", "The engine couldn’t set up this position."), retry);
          root.append(ruleLine, actions);
        }
      }
    }

    ask();
    void poll();
    return () => { alive = false; clearTimeout(timer); playing?.stop(); };
  },
};
