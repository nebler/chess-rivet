import { moveSound } from "../../boardTools.ts";
import { Chess } from "chess.js";
import type { MomentReplay } from "../../../server/analysis/moment.ts";
import { describe, fallback } from "./film-focus.ts";
import { Stage, wait, type MoveRef } from "./stage.ts";

/**
 * One moment, played on the board in four beats: their move, your move, what it cost, what held.
 * The board carries the story; the side holds the change in win chance, one caption and the four beats.
 */

export interface TryResult {
  readonly reply: { readonly san: string; readonly from: string; readonly to: string } | null;
  readonly win: number;
  readonly ended?: boolean;
}

export interface FilmOptions {
  /** The engine's reply to a move the owner tries in the last beat. */
  readonly tryMove: (fen: string, uci: string) => Promise<TryResult>;
  /** Play the first three beats once on open (off for reduced motion). */
  readonly autoplay?: boolean;
  /** Content a view places at the top of the side column (on a phone: above the board). */
  readonly lead?: HTMLElement;
}

const BEATS = ["Their move", "Your move", "Reply", "Try a move"] as const;
const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

function node<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = "") {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text) el.textContent = text;
  return el;
}

/** "5.Ng5 Qe7 6.Nxf7": a line numbered the way a book prints it, starting with `white` to move. */
export function lineText(moveNumber: number, whiteFirst: boolean, sans: readonly string[]) {
  let n = moveNumber;
  let white = whiteFirst;
  return sans.map((san, i) => {
    const text = white ? `${n}.${san}` : i === 0 ? `${n}…${san}` : san;
    if (!white) n++;
    white = !white;
    return text;
  }).join(" ");
}

export function film(d: MomentReplay, options: FilmOptions) {
  const ownerWhite = d.owner === "white";
  const stage = new Stage(d.owner, { coords: true });
  const el = node("div", "an-film");
  const boardWrap = node("div", "an-film-board");
  boardWrap.append(stage.el);

  const number = node("b", "an-meter-n");
  const fill = node("i");
  const track = node("span", "an-meter-track");
  track.append(fill);
  const meter = node("div", "an-meter");
  const prior = node("span", "an-meter-before");
  const estimate = node("span", "an-meter-label", "Estimated win chance");
  const score = node("span", "an-meter-score");
  score.append(prior, number);
  meter.append(score, estimate, track);

  const caption = node("p", "an-film-cap");
  caption.setAttribute("aria-live", "polite");
  const beats = node("ol", "an-beats");
  const buttons = BEATS.map((label, i) => {
    const button = node("button");
    button.type = "button";
    button.textContent = i === 0 && !d.fenPrev ? "Start" : label;
    if (i === 3) button.className = "button-primary";
    button.addEventListener("click", () => { engineLine = false; token++; void enter(i, true); });
    const li = node("li");
    li.append(button);
    beats.append(li);
    return button;
  });
  const again = node("button", "an-film-again", "Play again");
  again.type = "button";
  again.addEventListener("click", () => { if (trying) { token++; void enter(3, false); } else void run(); });

  const side = node("div", "an-film-side");
  if (options.lead) {
    const lead = node("div", "an-film-lead");
    lead.append(options.lead);
    side.append(lead);
  }
  const branches = node("div", "an-choices");
  const hint = node("button", "control", "Hint");
  hint.type = "button";
  branches.hidden = hint.hidden = true;
  let engineLine = false;
  const branchButtons = ["In your game", "Engine line"].map((label, index) => {
    const button = node("button", "control", label);
    button.type = "button";
    button.onclick = () => { engineLine = index === 1; token++; void enter(2, true); };
    branches.append(button);
    return button;
  });
  side.append(meter, caption, beats, branches, hint, again);
  el.append(boardWrap, side);

  let token = 0;
  let shown = d.before;
  let trying = false;
  let frame = 0;

  function setMeter(value: number, animate: boolean, after?: string) {
    prior.textContent = after ? `${d.before}% → ` : "";
    estimate.textContent = after ? `Est. win chance after ${after}` : "Estimated win chance";
    cancelAnimationFrame(frame);
    fill.style.transform = `scaleX(${value / 100})`;
    meter.classList.toggle("is-down", value <= d.before - 15);
    const from = shown;
    shown = value;
    if (!animate || reduced() || from === value) { number.textContent = `${value}%`; return; }
    const start = performance.now();
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / 500);
      const eased = 1 - (1 - t) ** 3;
      number.textContent = `${Math.round(from + (value - from) * eased)}%`;
      if (t < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
  }

  function say(text: string) {
    // A fresh element, so the entry transition runs for each new line.
    const line = node("span", "", text);
    caption.replaceChildren(line);
  }

  function mark(beat: number) {
    buttons.forEach((button, i) => {
      if (i === beat) button.setAttribute("aria-current", "step"); else button.removeAttribute("aria-current");
    });
    again.textContent = "Play again";
    trying = false;
  }

  const derived = d.focus && d.cost ? null : fallback(d);
  const focus = d.focus ?? derived!.focus;
  const cost = d.cost ?? derived!.cost;
  const color = ownerWhite ? "w" : "b";

  function drawAttack(before = false) {
    const target = focus.target;
    if (!target || (before && !focus.stillThere)) return;
    if (focus.kind === "mate") {
      // A later mate can involve a different king square and a piece that hasn't moved there yet.
      if (cost.at > 0) {
        const first = d.punish.line[0];
        if (first) stage.arrow(first.from, first.to, "threat");
        return;
      }
      if (focus.move) stage.arrow(focus.move.from, focus.move.to, "threat");
      focus.blocked.forEach((square) => stage.shade(square));
    } else {
      const position = new Chess(stage.fen);
      const attackers = before ? position.attackers(target.square, ownerWhite ? "b" : "w") : focus.attackers;
      const guards = before ? position.attackers(target.square, color) : focus.guards;
      if (!before && !attackers.length && d.punish.line[0]) {
        const first = d.punish.line[0];
        stage.arrow(first.from, first.to, "threat");
      }
      attackers.forEach((from, i) => stage.arrow(from, target.square, "threat", { delay: i * 70 }));
      guards.forEach((from, i) => stage.arrow(from, target.square, "good", { thin: true, delay: 140 + i * 70 }));
    }
    stage.ring(target.square, "threat");
  }

  function nameMove(fen: string, san: string, who: "You" | "They") {
    const words = describe(fen, san);
    return words.startsWith("castled") ? `${who} ${words}` : `${who === "You" ? "Your" : "Their"} ${words}`;
  }

  /** Show a beat. `animate` plays its action; otherwise it lands on the beat's last frame. */
  async function enter(beat: number, animate: boolean) {
    const mine = token;
    const live = () => mine === token;
    stage.playable(null);
    mark(beat);
    if (beat !== 2) branches.hidden = true;
    hint.hidden = beat !== 3 || !d.best;
    if (beat !== 2) engineLine = false;
    branchButtons.forEach((b, i) => b.setAttribute("aria-pressed", String(engineLine === (i === 1))));

    if (beat === 0) {
      setMeter(d.before, animate);
      if (d.fenPrev && d.threat.move) {
        say(`${nameMove(d.fenPrev, d.threat.move.san, "They")}.`);
        stage.set(d.fenPrev);
        if (animate) await wait(250);
        if (!live()) return;
        await stage.play(d.threat.move, animate);
        if (!live()) return;
      } else stage.set(d.fenBefore);
      drawAttack(true);
      if (d.fenPrev && d.threat.move) {
        stage.cue(d.threat.move.to);
      } else say("Your starting position.");
      return;
    }

    if (beat === 1) {
      setMeter(d.before, animate);
      stage.set(d.fenBefore);
      say(`${nameMove(d.fenBefore, d.played.san, "You")}.`);
      await stage.play(d.played, animate);
      if (!live()) return;
      setMeter(d.after, animate, d.played.san);
      drawAttack();
      stage.cue(d.played.to);
      if (focus.stillThere) say(`${nameMove(d.fenBefore, d.played.san, "You")}. The attack is still there.`);
      return;
    }

    if (beat === 2) {
      stage.set(d.fenAfter);
      setMeter(d.after, animate, d.played.san);
      const mating = cost.kind === "mate" && d.punish.line[cost.at];
      const plainMate = mating && cost.text.startsWith(mating.san)
        ? nameMove(cost.at === 0 ? d.fenAfter : d.punish.line[cost.at - 1]!.fen, mating.san, "They") + "."
        : cost.text;
      // Include the full exchange behind a material claim, even when the
      // largest piece falls on the first reply.
      const lastCapture = cost.kind === "piece" ? d.punish.line.slice(0, 4).findLastIndex(m => m.san.includes("x")) : -1;
      const variation = d.punish.line.slice(0, Math.max(1, cost.at + 1, lastCapture + 1));
      const actual = d.actual.slice(0, Math.max(1, variation.length));
      const matches = variation.length > 0 && variation.every((m, i) => m.uci === actual[i]?.uci);
      branches.hidden = !variation.length || matches;
      const line = engineLine ? variation : actual;
      const recorded = actual.length ? lineText(d.moveNumber + (ownerWhite ? 0 : 1), !ownerWhite, actual.map(m => m.san)) : "";
      const continuation = lineText(d.moveNumber + (ownerWhite ? 0 : 1), !ownerWhite, variation.map(m => m.san));
      const consequence = cost.kind === "position" ? "" : `. ${plainMate}`;
      if (engineLine) say(`Engine line · ${continuation}${consequence}`);
      else if (matches) say(`In your game · ${recorded}${consequence}`);
      else if (!recorded) say(`The game ended after ${d.played.san}.`);
      else if (actual.length < variation.length && actual.every((m, i) => m.uci === variation[i]?.uci))
        say(`The game ended after ${recorded}.`);
      else say(`In your game · ${recorded}${variation[0] && variation[0].uci !== actual[0]?.uci ? `. They could have played ${variation[0].san}.` : ""}`);
      for (const move of line) {
        if (animate && !reduced()) await wait(160);
        if (!live()) return;
        await stage.play(move, animate);
        if (!live()) return;
      }

      if (!engineLine && !matches) return;
      if (cost.piece) {
        if (line.length === cost.at + 1) stage.ghost(cost.piece.square, color, cost.piece.type);
      } else if (cost.kind === "mate" && mating) {
        const king = new Chess(stage.fen).board().flat().find((p) => p?.color === color && p.type === "k");
        if (king) stage.ring(king.square, "threat");
        focus.blocked.forEach((square) => stage.shade(square));
        if (mating) stage.cue(mating.to);
      }
      return;
    }

    setMeter(d.before, animate);
    stage.set(d.fenBefore);
    say("Your turn. This won’t change your practice score.");
    hint.textContent = "Hint";
    hint.onclick = () => {
      if (!d.best) return;
      if (hint.textContent === "Hint") {
        stage.ring(d.best.from, "good");
        say(`Look at the piece on ${d.best.from}.`);
        hint.textContent = "Show solution";
      } else {
        stage.arrow(d.best.from, d.best.to, "good");
        say(`Try ${d.best.san}.`);
        hint.hidden = true;
        stage.el.querySelector<HTMLButtonElement>('.an-key[tabindex="0"]')?.focus({ preventScroll: true });
      }
    };
    stage.playable({ color: ownerWhite ? "w" : "b", onMove: (move) => void attempt(move) });
    if (document.activeElement === buttons[3]) stage.el.querySelector<HTMLButtonElement>('.an-key[tabindex="0"]')?.focus({ preventScroll: true });
  }

  async function attempt(move: MoveRef) {
    const mine = ++token;
    const restoreFocus = stage.el.contains(document.activeElement);
    const fen = stage.fen;
    let san = "";
    let uci = `${move.from}${move.to}`;
    try {
      const made = new Chess(fen).move({ from: move.from, to: move.to, promotion: move.promotion ?? "q" });
      san = made.san;
      uci = made.lan;
    } catch { return; }
    hint.hidden = true;
    trying = true;
    again.textContent = "Back to the position";
    stage.playable(null);
    stage.clear();
    await stage.play(move);
    if (mine !== token) return;
    const words = nameMove(fen, san, "You");
    say(`${words}…`);
    let result: TryResult;
    try { result = await options.tryMove(fen, uci); }
    catch {
      if (mine === token) {
        await enter(3, false);
        if (mine === token) say("The engine didn’t answer. Try again.");
      }
      return;
    }
    if (mine !== token) return;
    if (result.reply) {
      moveSound(result.reply.san);
      await stage.play(result.reply);
    }
    if (mine !== token) return;
    const ended = !result.reply || result.ended;
    setMeter(result.win, true, san);
    if (ended) {
      if (!new Chess(stage.fen).isCheckmate()) say("The position is drawn.");
      else say(result.reply ? `${result.reply.san} is checkmate.` : `${san} is checkmate. You win.`);
    } else {
      const firstTry = fen === d.fenBefore;
      const feedback = !firstTry ? "" : result.win < d.before - 7 ? "Try another defense. "
        : result.win < 10 ? "Still in trouble. " : uci === d.played.uci ? "That’s the move you played. " : "That holds. ";
      say(`${feedback}${words}. Engine reply · ${result.reply!.san}.`);
    }
    stage.cue(result.reply?.to ?? move.to);
    if (!ended) stage.playable({ color, onMove: (next) => void attempt(next) });
    if (restoreFocus && document.activeElement === document.body) {
      const target = ended ? again : stage.el.querySelector<HTMLButtonElement>('.an-key[tabindex="0"]');
      target?.focus({ preventScroll: true });
    }
  }

  /** The film: beats one to three, in order, once. */
  let aligned = false;
  async function run() {
    if (!aligned && el.isConnected) {
      aligned = true;
      const box = el.getBoundingClientRect();
      const last = Math.max(stage.el.getBoundingClientRect().bottom, caption.getBoundingClientRect().bottom);
      if (box.top < 16 || last > window.innerHeight - 12) {
        el.scrollIntoView({ block: "start", behavior: "instant" });
      }
    }
    if (reduced()) { token++; await enter(0, false); return; }
    const mine = ++token;
    for (const [beat, hold] of [[0, 1500], [1, 1100], [2, 0]] as const) {
      await enter(beat, true);
      if (mine !== token) return;
      await wait(hold);
      if (mine !== token) return;
    }
  }

  number.textContent = `${d.before}%`;
  fill.style.transform = `scaleX(${d.before / 100})`;
  if ((options.autoplay ?? true) && !reduced()) {
    stage.set(d.fenPrev ?? d.fenBefore);
    mark(0);
    setTimeout(() => { if (token === 0 && el.isConnected) void run(); }, 400);
  } else void enter(0, false);

  return { el, stop: () => { token++; cancelAnimationFrame(frame); } };
}
