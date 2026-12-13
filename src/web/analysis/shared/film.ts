import { moveSound } from "../../boardTools.ts";
import { Chess, type Move, type Square } from "chess.js";
import type { MomentReplay } from "../../../server/analysis/moment.ts";
import { PIECE, plainMove } from "../../moveCaption.ts";
import { defenseStory, explainReply, judgeAttempt, lesson, type AttemptVerdict, type DefenseStory, type Frame } from "./lesson.ts";
import { Stage, pieceImage, type MoveRef } from "./stage.ts";
import "./lesson.css";

export interface TryResult {
  readonly reply: { readonly san: string; readonly from: string; readonly to: string } | null;
  readonly win: number;
  readonly ended?: boolean;
}

export type { AttemptVerdict } from "./lesson.ts";

/** The first move tried from the position before the player's move, once the engine has answered it. */
export interface AttemptOutcome {
  readonly uci: string;
  readonly hinted: boolean;
  /** The same verdict the board caption shows. "matched" means the engine's choice, not a proven defense. */
  readonly verdict: AttemptVerdict;
  /** True when this position is a trainable moment, threat or not; supplied by the page. */
  readonly protectedPosition: boolean;
  readonly theme?: "fork" | "mate";
  readonly pending?: boolean;
}

export interface FilmOptions {
  readonly tryMove: (fen: string, uci: string) => Promise<TryResult>;
  readonly lead?: HTMLElement;
  /** Placed after the replay controls: the side column on wide screens, below the meter on phones. */
  readonly tail?: readonly HTMLElement[];
  /**
   * The reply a saved practice drill asks for at this position. When it is the threat on the first
   * board, the move, its route and the hints stay hidden until the player asks to see the threat.
   */
  readonly drillThreat?: string | undefined;
  /** Called once the engine has checked a move tried from the position before the player's move. */
  readonly onAttempt?: (outcome: AttemptOutcome) => void;
  /** True when the page found a trainable moment at this position. Passed through on each attempt. */
  readonly protectedPosition?: boolean;
  /**
   * Called whenever `heading()` changes: a hidden drill threat becomes visible, a defense is explained,
   * or the position is reset and the original heading returns.
   */
  readonly onHeading?: () => void;
}

function node<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = "") {
  const el = document.createElement(tag);
  el.className = className;
  el.textContent = text;
  return el;
}

function action(label: string, click: () => void, style = "control") {
  const button = node("button", style, label);
  button.type = "button";
  button.onclick = click;
  return button;
}

/** One position per step. Nothing advances until the player asks. */
export function film(d: MomentReplay, options: FilmOptions) {
  const owner = d.owner === "white" ? "w" : "b";
  const stage = new Stage(d.owner, { coords: true });
  const el = node("div", "an-film an-lesson");
  const board = node("div", "an-film-board");
  board.append(stage.el);
  const side = node("div", "an-film-side");
  if (options.lead) {
    const lead = node("div", "an-film-lead");
    lead.append(options.lead);
    side.append(lead);
  }
  const { game, engine, separate, better, danger } = lesson(d);
  // A drill asks for this threat elsewhere, so the replay names only what is in danger until asked.
  let hidden = Boolean(danger && options.drillThreat?.slice(0, 4) === danger.from + danger.to);
  const drill = hidden;
  function unhide() {
    if (!hidden) return;
    hidden = false;
    options.onHeading?.();
  }
  // Set while the board shows why a practice defense worked; the page heading follows it.
  let solved: DefenseStory | null = null;
  function solve(story: DefenseStory | null) {
    if (story === solved) return;
    solved = story;
    options.onHeading?.();
  }
  // The square of the last practice move, so the keyboard returns to that piece after a reset.
  let lastFrom: Square | null = null;
  let helped = false;
  let index = 0;
  let mode: "game" | "engine" | "compare" | "try" | "predict" = "game";
  let fork: "game" | "engine" | null = null;
  let token = 0;
  let playing = false;
  let previous: { mode: "game" | "engine"; step: number } = { mode: "game", step: 0 };
  const meta = node("div", "an-step-meta");
  const source = node("span");
  const notation = node("span", "an-notation");
  meta.append(source, notation);
  const caption = node("div", "an-film-cap");
  caption.setAttribute("role", "status");
  caption.setAttribute("aria-atomic", "true");
  const title = node("h3");
  const explain = node("p");
  caption.append(title, explain);
  const meter = node("div", "an-meter");
  const score = node("span", "an-meter-score");
  const bar = node("span", "an-meter-track");
  const fill = node("i");
  bar.append(fill);
  const estimate = "Estimated win chance";
  const meterLabel = node("span", "an-meter-label", estimate);
  meterLabel.append(node("span", "an-after", " after " + d.played.san));
  meter.append(meterLabel, score, bar);
  const tracks = node("div", "an-choices");
  const recorded = action("In your game", () => show("game", Math.min(index, game.length - 1)));
  const possible = action("Engine line", () => show("engine", Math.min(index, engine.length - 1)));
  tracks.setAttribute("role", "group");
  tracks.setAttribute("aria-label", "Replies after " + d.played.san);
  tracks.append(recorded, possible);
  const nav = node("div", "an-beats");
  const back = action("Back", () => {
    if (mode === "try" || mode === "compare" || mode === "predict") show(previous.mode, previous.step);
    else if (index > 0) show(mode, index - 1);
  });
  const next = action("", () => {
    if (fork) { show(fork, 2, "instant"); return; }
    if (danger && (mode === "game" || mode === "engine") && index === 0) { show("try", 0); return; }
    if (mode === "predict") { show(separate ? "engine" : "game", 2); return; }
    if (mode === "compare" || mode === "try") { show("try", 0); return; }
    const line = mode === "game" ? game : engine;
    if (index + 1 < line.length) show(mode, index + 1);
    else if (mode === "game" && separate) show("engine", 2);
    else if (better) show("compare", 0);
    else show("try", 0);
  }, "button-primary");
  const nudge = action("Hint", () => {
    const reply = engine[2]!.move!;
    helped = true;
    stage.clear();
    stage.ring(reply.from, "threat");
    say("Look at the " + PIECE[reply.piece] + " on " + reply.from, "Where could it move?");
    focusBoard();
  }, "control an-nudge");
  // With a threat on the first board, defending is the primary step and the replay is second.
  const watch = action("See your move", () => show(mode === "engine" ? "engine" : "game", 1), "control an-watch");
  const hint = action("Hint", reveal, "control an-defense-hint");
  const unveil = action("Show threat", () => {
    helped = true;
    unhide();
    show(mode, index, "instant");
    focusBoard();
  }, "control an-unveil");
  nav.append(back, nudge, hint, unveil, watch, next);
  const tools = node("div", "an-lesson-tools");
  const compare = action("Compare moves", () => show("compare", 0), "quiet control");
  const tryIt = action("Try it yourself", () => show("try", 0), "quiet control");
  const replay = action("Replay", () => {
    if (playing) { playing = false; replay.textContent = "Replay"; }
    else void run();
  }, "quiet control");
  const predict = action("Play their side", () => show("predict", 1), "quiet control an-predict");
  tools.append(tryIt, compare, predict, replay);
  let hinted = false;
  side.append(meta, caption, nav, tracks, tools, meter);
  const tail = node("div", "an-film-tail");
  if (options.tail?.length) {
    tail.append(...options.tail);
    side.append(tail);
  }
  const more = node("details", "an-more");
  more.append(node("summary", "", "More ways to practice"));
  side.append(more);
  el.append(board, side);

  function setMeter(win: number, after: boolean) {
    score.textContent = (after ? d.before + "% → " : "") + win + "%";
    fill.style.transform = "scaleX(" + win / 100 + ")";
    meter.classList.toggle("is-down", win <= d.before - 15);
  }

  function say(heading: string, text: string, san = "") {
    title.textContent = heading;
    explain.textContent = text;
    notation.textContent = san;
  }

  function trace(from: Square, to: Square, tone: Frame["cue"]["tone"]) {
    if (new Chess(stage.fen).get(from)?.type === "n") stage.knightArrow(from, to, tone);
    else stage.arrow(from, to, tone);
  }

  /** While the drill's threat is hidden: ring what is in danger, with no route, square or move. */
  function veiled(frame: Frame, step: number): Frame {
    if (!hidden || !danger || step > 1) return frame;
    const position = new Chess(frame.fen);
    const targets = danger.targets.filter(t => position.get(t.square)?.type === t.type && position.get(t.square)?.color === owner);
    const [a, b] = danger.targets;
    const pieces = danger.kind === "mate" || !a || !b ? "king" : a.type === b.type ? "two " + PIECE[a.type] + "s" : PIECE[a.type] + " and " + PIECE[b.type];
    const threat = danger.kind === "mate" ? "a checkmate" : "a fork";
    const title = step === 0 ? "Your " + pieces + (pieces === "king" ? " is" : " are") + " in danger" : frame.title;
    const text = step === 0 ? "They have " + threat + " ready. Find a move that stops it." : "They still have " + threat + " ready.";
    return { ...frame, title, cue: { text, tone: "threat", targets: targets.map(t => t.square) } };
  }

  function point(frame: Frame) {
    const { from, via, targets, tone } = frame.cue;
    if (from && via) trace(from, via, tone);
    for (const to of targets) {
      if (from && !via && from !== to) trace(from, to, tone);
      stage.ring(to, tone);
    }
    stage.el.setAttribute("aria-label", [frame.title, frame.cue.text].filter(Boolean).join(". "));
  }

  // The two comparison buttons always start from the identical pre-move position.
  function moveButton(frame: Frame, label: string, win: number, select: () => void) {
    const move = frame.move!;
    const b = action("", select, "an-option");
    const icon = pieceImage(move.color, move.promotion ?? move.piece);
    icon.alt = "";
    b.append(icon, node("span", "", label), node("strong", "", move.san));
    b.append(node("span", "an-option-score", win + "%"));
    b.setAttribute("aria-label", label + ". " + frame.title + ". " + estimate + " " + win + "%");
    return b;
  }
  const original = moveButton(game[1]!, "Your move", d.after, () => show("compare", 1));
  const alternative = better && moveButton(better, "Alternative", d.before, () => show("compare", 0));
  const pair = node("div", "an-pair");
  pair.setAttribute("role", "group");
  pair.setAttribute("aria-label", estimate);
  if (alternative) pair.append(original, alternative);
  nav.before(pair);

  function show(view: typeof mode, step: number, playback: "step" | "instant" | "auto" | "gesture" = "step") {
    const animate = playback !== "instant";
    if (mode === "game" || mode === "engine") previous = { mode, step: index };
    fork = null;
    playing = playback === "auto";
    replay.textContent = playing ? "Pause" : "Replay";
    const mine = ++token;
    mode = view;
    index = step;
    solve(null);
    const trying = view === "try", comparing = view === "compare", predicting = view === "predict";
    const reviewing = view === "game" || view === "engine";
    const focusPair = comparing && pair.hidden && el.contains(document.activeElement) && document.activeElement?.matches(":focus-visible");
    const line = view === "engine" ? engine : game;
    if (comparing || (reviewing && step > 1)) unhide();
    const frame = veiled(comparing && !step ? better! : line[step]!, comparing ? 2 : step);
    const choice = comparing ? step === 1 : step > 0;
    stage.playable(null);
    stage.clear();
    pair.hidden = !comparing;
    original.setAttribute("aria-pressed", String(step === 1));
    alternative?.setAttribute("aria-pressed", String(step === 0));
    tracks.hidden = !reviewing || !separate || step < 2;
    recorded.setAttribute("aria-pressed", String(view === "game"));
    possible.setAttribute("aria-pressed", String(view === "engine"));
    if (focusPair) pair.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus();
    meter.hidden = predicting || trying;
    nudge.hidden = !predicting || hidden;
    next.className = predicting || trying ? "control" : "button-primary";
    // While trying, the board is the primary control; Reset appears once there is something to reset.
    next.hidden = trying;
    nav.classList.toggle("is-trying", trying);
    el.classList.toggle("is-trying", trying);
    tail.hidden = trying;
    unveil.hidden = !trying || !hidden;
    hint.hidden = !trying || !d.best || hidden;
    hinted = false;
    hint.textContent = "Hint";
    tryIt.hidden = !reviewing;
    compare.hidden = !better || comparing || predicting || trying || (reviewing && step === 0);
    predict.hidden = !reviewing || step !== 0 || !engine[2] || playing;
    replay.hidden = !reviewing || !predict.hidden;
    back.disabled = reviewing && step === 0;
    const defend = Boolean(danger) && reviewing && step === 0;
    // On the opening frame, group the other ways to work on this position.
    more.hidden = !defend;
    if (defend) {
      more.append(tools);
      if (options.tail?.length) more.append(tail);
    } else if (more.contains(tools)) {
      side.insertBefore(tools, meter);
      if (options.tail?.length) side.insertBefore(tail, more);
    }
    watch.hidden = !defend;
    tryIt.hidden ||= defend;
    back.textContent = reviewing ? "Back" : "Review";
    const last = step === line.length - 1;
    next.textContent = predicting ? "Show reply" : trying ? "Reset position" : comparing ? "Try it yourself"
      : defend ? "Find a better move" : step === 0 ? "See your move" : !last ? (step === 1 ? "See their reply" : "Next move")
      : view === "game" && separate ? "See engine reply" : better ? "Compare moves" : "Try it yourself";
    if (last && !comparing) {
      compare.hidden ||= next.textContent === "Compare moves";
      tryIt.hidden ||= next.textContent === "Try it yourself";
    }
    setMeter(choice ? d.after : d.before, choice);
    const label = "Move " + d.moveNumber + " · ";
    if (predicting) {
      stage.set(d.fenAfter);
      stage.wash(d.played.from, d.played.to);
      source.textContent = label + "After your move";
      const color = owner === "w" ? "b" : "w";
      say("Play as " + (color === "w" ? "White" : "Black"), game[2] ? "Find their reply from the game or the engine." : "The game ended here. Find the engine’s reply.", d.played.san);
      stage.playable({ color, onMove: predictReply });
      focusBoard();
      return;
    }
    if (trying) {
      stage.set(d.fenBefore);
      source.textContent = label + "Practice from your game";
      const side = owner === "w" ? "White" : "Black";
      if (danger) {
        // Same board as the first frame, so the same threat still applies.
        const first = veiled(game[0]!, 0);
        point(first);
        say(hidden ? first.title : "Stop " + danger.san, "Play a move for " + side + ". Your score won’t change.");
      } else say(side + " to move", "Try a move here. Your score won’t change.");
      stage.playable({ color: owner, onMove: move => void attempt(move) });
      focusBoard(lastFrom ?? d.played.from);
      return;
    }
    source.textContent = comparing ? label + "Same starting position"
      : view === "engine" && step >= 2 ? "Engine line · Possible continuation"
      : label + (step === 0 ? (owner === "w" ? "White" : "Black") + " to move" : "In your game");
    // The replay keeps at most five replies, so reaching that cap doesn't imply the game ended.
    const ended = view === "game" && last && d.actual.length < 5 && line.length - 2 === d.actual.length;
    const context = ended ? "The game ended here." : view === "engine" ? "This is a possible reply, outside the recorded game." : "";
    say(frame.title, frame.cue.text || context, frame.move?.san);
    if (!frame.move) {
      stage.set(frame.fen);
      if (d.threat.move) stage.wash(d.threat.move.from, d.threat.move.to);
      point(frame);
    } else {
      const move = frame.move;
      if (!animate && stage.fen === frame.fen) {
        stage.wash(move.from, move.to);
        point(frame);
        return;
      }
      if (stage.fen !== move.before) {
        stage.set(move.before);
        // A newly placed piece needs a painted origin to slide from when changing lines.
        if (animate) stage.el.getBoundingClientRect();
      }
      if (animate && playback !== "gesture") moveSound(move.san);
      void stage.play(move, animate).then(() => { if (mine === token) point(frame); });
    }
  }

  /** Focus the board's tab stop, moved first to a square that means something here when one is given. */
  function focusBoard(square?: string) {
    if (square) stage.rove(square);
    stage.el.querySelector<HTMLButtonElement>('.an-key[tabindex="0"]')?.focus({ preventScroll: true });
  }

  // This is recall, not an engine evaluation. A different legal answer may also work.
  function predictReply(move: MoveRef) {
    const made = new Chess(d.fenAfter).move(move);
    const recorded = game[2]?.move?.lan === made.lan;
    const analysed = engine[2]?.move?.lan === made.lan;
    if (recorded || analysed) {
      const keyboard = stage.el.querySelector(":focus-visible");
      const track = recorded ? "game" : "engine";
      const found = recorded && analysed ? "Game and engine agree" : recorded ? "You found the game reply" : "You found the engine reply";
      const frame = (recorded ? game : engine)[2]!;
      if (frame.cue.targets.length === 2 && frame.cue.from === made.to) {
        findTargets(track, made, found);
        return;
      }
      show(track, 2, "gesture");
      source.textContent = found;
      if (keyboard) next.focus({ preventScroll: true });
      return;
    }
    // Restore the origin even after a drop, which has already moved the sprite.
    show("predict", 1);
    trace(made.from, made.to, "played");
    say(made.san + " is legal", "The analysis shows a different reply. Try another move or reveal it.");
  }

  // Let the player reconstruct the fork one target at a time before drawing both arrows.
  function findTargets(track: "game" | "engine", made: Move, found: string) {
    fork = track;
    unhide();
    stage.playable(null);
    stage.clear();
    void stage.play(made);
    const board = new Chess(made.after);
    const selected = new Set<Square>();
    const targets = (track === "engine" ? engine : game)[2]!.cue.targets;
    const question = "Which two pieces are under attack?";
    source.textContent = found;
    say(question, "Tap two of your pieces attacked by the " + PIECE[made.promotion ?? made.piece] + ".", made.san);
    next.textContent = "Reveal targets";
    nudge.hidden = true;
    stage.pickSquare(question, square => {
      if (selected.has(square)) return;
      const piece = board.get(square);
      if (piece?.color !== owner || !board.attackers(square, made.color).includes(made.to)) {
        say(question, "Trace the attack from " + made.to + ". Try another square.", made.san);
        return;
      }
      if (!targets.includes(square)) {
        say("That " + PIECE[piece.type] + " is attacked too", "Look for a king, queen or rook.", made.san);
        return;
      }
      selected.add(square);
      trace(made.to, square, "threat");
      stage.ring(square, "threat");
      if (selected.size === 1) {
        say("You found the " + PIECE[piece.type], "Find one more piece under attack.", made.san);
        return;
      }
      const keyboard = stage.el.querySelector(":focus-visible");
      show(track, 2, "instant");
      source.textContent = track === "engine" ? "Fork found · Engine line" : "Fork found · In your game";
      if (keyboard) next.focus({ preventScroll: true });
    });
    focusBoard();
  }

  function reveal() {
    if (!d.best) return;
    helped = true;
    const move = new Chess(d.fenBefore).move(d.best.uci);
    if (!hinted) {
      hinted = true;
      stage.ring(move.from, "good");
      say("Look at your " + PIECE[move.piece], "What can it do from " + move.from + "?");
      hint.textContent = "Show move";
    } else {
      stage.arrow(move.from, move.to, "good");
      say(plainMove(move, owner), better?.cue.text ?? "", move.san);
      hint.hidden = true;
      focusBoard();
    }
  }

  async function attempt(move: MoveRef) {
    const fen = stage.fen;
    let made: Move;
    try { made = new Chess(fen).move({ from: move.from, to: move.to, promotion: move.promotion ?? "q" }); }
    catch { return; }
    const mine = ++token;
    // Only a keyboard player gets focus back on the board; a pointer player keeps where they are.
    const keyboard = Boolean(stage.el.querySelector(":focus-visible"));
    const first = fen === d.fenBefore;
    if (first) lastFrom = made.from;
    const assisted = helped || (drill && !hidden);
    hint.hidden = true;
    unveil.hidden = true;
    next.hidden = false;
    stage.playable(null);
    stage.clear();
    const playing = stage.play(move);
    say(plainMove(made, owner), "Checking your move…", made.san);
    let result: TryResult;
    try { [result] = await Promise.all([options.tryMove(fen, made.lan), playing]); }
    catch {
      if (mine === token) {
        show("try", 0);
        say("Couldn’t check your move", "The engine didn’t answer. Try again.");
      }
      return;
    }
    if (mine !== token) return;
    let response: Move | undefined;
    if (result.reply) {
      response = new Chess(stage.fen).move(result.reply.san);
      moveSound(response.san);
      await stage.play(result.reply);
    }
    if (mine !== token) return;
    setMeter(result.win, true);
    meter.hidden = false;
    const verdict = judgeAttempt(d, fen, made.lan, result);
    const ended = verdict === "won" || verdict === "lost" || verdict === "draw" || (!result.reply && verdict === "unclear");
    const gameMove = first && made.lan === d.played.uci;
    // The reply comes from the engine, not the game, and the board shows why it hurts.
    const why = response && explainReply(new Chess(stage.fen), response, owner);
    if (why?.cue.targets.length) point({ fen: stage.fen, title: "", cue: why.cue });
    // Only the threat itself, played on the board, gives the drill away.
    const threatPlayed = Boolean(response && danger && response.lan === danger.uci);
    if (threatPlayed) unhide();
    const stops = danger?.kind === "mate" ? "the checkmate" : "the fork";
    const heading = verdict === "won" ? "You win by checkmate" : verdict === "lost" ? "Checkmate" : verdict === "draw" ? "The position is drawn"
      : !first ? plainMove(made, owner)
      : verdict === "matched" ? "Matches the engine"
      : verdict === "failed" ? (gameMove ? "Your game move " + made.san + " fails" : threatPlayed ? "That doesn’t stop " + stops : "Try another defense")
      : verdict === "unclear" ? "Still in trouble"
      : gameMove ? "That’s the move you played" : "That holds";
    // Name the game move even when the heading is about something else.
    const yours = gameMove && (verdict === "matched" || verdict === "unclear" || ended) ? "You played this in the game. " : "";
    // A defense that held: say why on the real positions, and show only pieces that are on the board now.
    const story = first && danger && (verdict === "matched" || verdict === "held") && !threatPlayed
      ? defenseStory(danger, made, response, owner, !hidden) : null;
    if (story) {
      if (story.cue.good) stage.ring(story.cue.good, "good");
      if (story.cue.route) trace(story.cue.route.from, story.cue.route.to, "threat");
      for (const target of story.cue.targets) stage.ring(target, "threat");
    }
    const reply = !response ? "" : verdict === "failed" || verdict === "lost" ? why!.text : "Engine reply: " + why!.text;
    const text = story ? [yours + story.lead, reply, story.follow].filter(Boolean).join(" ") : yours + reply;
    const pending = Boolean(story?.cue.targets.length);
    say(pending ? "Your move" : heading, text, made.san + (response ? " " + response.san : ""));
    solve(story);
    if (response) source.textContent = "Move " + d.moveNumber + " · Practice · Engine reply";
    stage.cue(response?.to ?? move.to);
    if (!ended) stage.playable({ color: owner, onMove: m => void attempt(m) });
    // The tab stop follows the piece just moved, or the square it was taken on.
    if (!ended) stage.rove(made.to);
    if (first) options.onAttempt?.({
      uci: made.lan, hinted: assisted, verdict, protectedPosition: options.protectedPosition === true,
      ...(danger ? { theme: danger.kind, pending } : {}),
    });
    if (keyboard && document.activeElement === document.body) {
      (ended ? next : stage.el.querySelector<HTMLButtonElement>('.an-key[tabindex="0"]'))?.focus({ preventScroll: true });
    }
  }

  async function run() {
    const track = mode === "engine" ? "engine" : "game";
    const length = (track === "engine" ? engine : game).length;
    for (let i = 0; i < length; i++) {
      show(track, i, i < length - 1 ? "auto" : "step");
      const mine = token;
      await new Promise(resolve => setTimeout(resolve, 1500));
      if (mine !== token || !playing) return;
    }
  }

  show("game", 0, "instant");
  return {
    el, danger,
    /** The page heading for this replay's threat: only its targets while a drill keeps it hidden. */
    heading: () => solved?.heading ?? (danger && (hidden ? danger.concealed : danger.headline)),
    /** True while a drill keeps the threat's attacker and move hidden. */
    concealed: () => hidden,
    /** The heading for a practice defense the board is explaining, until the position changes. */
    solved: () => solved?.heading ?? null,
    stop: () => { token++; },
  };
}
