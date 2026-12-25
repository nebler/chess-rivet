import { Chess, type PieceSymbol, type Square } from "chess.js";
import { markAttacks } from "../../puzzles/attacks.ts";
import { captureExchange, passPosition } from "../../domain/threats.ts";
import { playSound } from "../boardTools.ts";
import { el } from "../games/dom.ts";
import { PIECE } from "../moveCaption.ts";
import { Stage, wait } from "../analysis/shared/stage.ts";
import { boardFrame } from "../ui/board-frame.ts";
import { uiButton } from "../ui/button.ts";
import { exercise, type Screen } from "./board.ts";
import { minute, phase, redistribute } from "./clock.ts";
import { AHEAD, TOP, answered, startLadder, type Ladder } from "./ladder.ts";
import type { Attack, Question, Questions, Win } from "./questions.ts";
import type { RecordBook } from "./record.ts";
import { markPractice } from "./session.ts";

/** Which attacked pieces would really cost something. Counts the trades on each square. */
export function atRisk(fen: string, from: string, targets: readonly string[]) {
  const board = passPosition(new Chess(fen));
  if (!board) return [];
  return board.moves({ square: from as Square, verbose: true })
    .filter(m => m.captured && targets.includes(m.to) && captureExchange(board, m) > 0)
    .map(m => m.to).filter((at, i, all) => all.indexOf(at) === i);
}

/** What the step asks, in a few words. */
export function stepText(step: number) {
  const ahead = AHEAD[step];
  return ahead == null ? "What do they attack?" : !ahead ? "What can be won?" : ahead === 1 ? "Look one move ahead" : "Look " + (step === TOP ? "up to " : "") + ahead + " moves ahead";
}
export const ladderOf = (book: RecordBook, rating: number | null) => book.warm ?? startLadder(rating);
/** After a miss on the first step the next board has a single piece to find. */
const isEasy = (ladder: Ladder) => ladder.step === 0 && ladder.last.endsWith("m");
/** The board on the start screen. It stays the first one of the session. */
export const firstQuestion = (questions: Questions, ladder: Ladder) =>
  questions.prepare(ladder.step, new Set(ladder.seen), isEasy(ladder));

/** The board as it stands, with the player at the bottom, also when it is not their turn. */
export function questionBoard(question: Question) {
  const stage = new Stage(question.owner === "w" ? "white" : "black", { coords: true });
  stage.set(question.start);
  void stage.play(question.last);
  return { stage, frame: boardFrame(stage.el) };
}
type Board = ReturnType<typeof questionBoard>;

const VALUE: Record<PieceSymbol, number> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 100 };
/** Why the piece on this square can be won, or can't, with the piece that takes back. */
export function reasonFor(q: Win, square: Square) {
  const who = q.by === "you" ? "You" : "They";
  const take = q.all.filter(t => t.to === square).sort((a, b) => b.gain - a.gain || VALUE[a.piece] - VALUE[b.piece])[0];
  const name = (type: PieceSymbol) => (q.by === "you" ? "their " : "your ") + PIECE[type] + " on " + square;
  if (!take) {
    const piece = new Chess(q.end).get(square);
    return { text: piece ? who + " can’t take the " + PIECE[piece.type] + " on " + square + "." : square + " is empty" + (q.line.length ? " by then." : ".") };
  }
  const after = new Chess(q.end);
  after.move({ from: take.from, to: square });
  const guard = after.moves({ verbose: true }).filter(m => m.to === square && m.captured).sort((a, b) => VALUE[a.piece] - VALUE[b.piece])[0];
  if (take.gain > 0) return { take, text: who + " can win " + name(take.captured) + ". " + (!guard ? "Nothing guards it."
    : VALUE[take.piece] < VALUE[take.captured] ? "It’s guarded, but worth more than the " + PIECE[take.piece] + " that takes it." : "It has too few guards.") };
  return { take, guard, text: "The " + PIECE[take.captured] + " on " + square + " is guarded. " + (take.gain ? who + " would lose more than " + (q.by === "you" ? "you" : "they") + " win." : "That is only a trade.") };
}

/** One board of the warm-up. It gets harder or easier with the answers, on the way and from day to day. */
export async function warmup(ctx: Screen) {
  const { book, s, questions, next, root, plan } = ctx, block = s.index;
  const ladder = ladderOf(book, plan.warm.rating), seen = new Set(ladder.seen);
  let question = await questions.take(ladder.step, seen, isEasy(ladder));
  // Every board of a few games was used. Only the ones of this session stay out.
  question ??= questions.next(ladder.step, new Set(ladder.seen.slice(-Math.max(1, s.warmDone))));
  if (s.index !== block || phase(s) !== "warm" || !root.isConnected) return;
  if (!question) {
    if (ladder.step) {
      // Rare: no board for this step in any game. An easier one is better than none.
      book.warm = { ...ladder, step: ladder.step - 1, last: "" };
      return warmup(ctx);
    }
    redistribute(s);
    next();
    return;
  }
  // The next board is looked for while this one is solved, so it is there at once.
  seen.add(question.id);
  void questions.prepare(ladder.step, seen);
  const board = questionBoard(question), { stage } = board, started = s.warmMs;
  const done = (right: boolean) => {
    // The squares are about to go, and the focus with them.
    ctx.keyboard = !!root.querySelector(":focus-visible");
    stage.playable(null);
    playSound(right ? "correct" : "miss");
    markPractice(book);
    s.warmDone++;
    if (right) s.warmRight++;
    // With the clock at zero nobody measures, so that answer is never a quick one.
    const after = book.warm = answered(ladder, question.id, right, s.left ? s.warmMs - started : Infinity);
    ctx.save();
    void questions.prepare(after.step, new Set(after.seen), isEasy(after));
  };
  if (question.kind === "attack") attack(ctx, board, question, isEasy(ladder), done);
  else win(ctx, board, question, done);
  if (ctx.keyboard) stage.el.querySelector<HTMLElement>('.an-key[tabindex="0"]')?.focus({ preventScroll: true });
}

const scoreText = ({ s }: Screen) => s.warmDone ? s.warmRight + " of " + s.warmDone + " right" : "From your games";
/** The way on. After a right answer the next board comes by itself; a miss waits until it was looked at. */
function goOn(ctx: Screen, controls: HTMLElement) {
  const proceed = uiButton("Next", () => { proceed.disabled = true; ctx.redraw(); }, "primary");
  controls.replaceChildren(proceed);
  if (ctx.keyboard) proceed.focus();
  return async () => {
    await wait(1100);
    if (proceed.isConnected && !proceed.disabled && !ctx.s.paused && ctx.s.left >= minute / 2) proceed.click();
  };
}
function actions(...content: HTMLElement[]) {
  const controls = el("div", ...content);
  controls.className = "today-actions";
  return controls;
}

function attack(ctx: Screen, { stage, frame }: Board, q: Attack, easy: boolean, done: (right: boolean) => void) {
  const { last, targets } = q, board = new Chess(q.fen), marks = new Set<string>();
  const instruction = easy ? "It attacks one of your pieces. Tap it." : "Tap every piece of yours it could take next, pawns too.";
  const note = el("p", instruction), count = el("small", "0 marked"), score = el("small", scoreText(ctx));
  const title = el("h2", "What does the " + PIECE[board.get(last.to)!.type] + " on " + last.to + " attack?");
  const answer = () => {
    const { right, correct, missed, wrong } = markAttacks(targets, marks);
    done(right);
    stage.clear();
    stage.wash(last.from, last.to);
    for (const square of [...correct, ...missed, ...wrong]) {
      const found = correct.includes(square), extra = wrong.includes(square);
      const tone = found ? "good" : extra ? "threat" : "played";
      stage.ring(square, tone);
      stage.tag(square, found ? "✓" : extra ? "×" : "!", tone);
      if (!extra) stage.arrow(last.to, square, tone, { stopShort: true });
    }
    const name = (at: string) => PIECE[board.get(at as Square)!.type] + " on " + at;
    const list = (squares: readonly string[]) => new Intl.ListFormat("en").format(squares.map(name));
    // Seeing the attack is half the job. Say which piece they would win.
    const risk = atRisk(q.fen, last.to, targets);
    const same = !wrong.length && missed.length === risk.length && missed.every(at => risk.includes(at as Square));
    note.textContent = [missed.length && "Missed: " + list(missed) + ".", wrong.length && "Not attacked: " + list(wrong) + ".",
      risk.length ? (missed.length && same ? "They could win " + (risk.length > 1 ? "them" : "it") + " next move."
        : "In danger next move: your " + list(risk) + ".") : targets.length > 1 ? "All are guarded, so no capture wins anything yet." : "It’s guarded, so taking it wins nothing yet."].filter(Boolean).join(" ");
    stage.el.setAttribute("aria-label", note.textContent);
    title.textContent = right ? "You found " + (targets.length > 1 ? "them all" : "it") : wrong.length && !missed.length ? "Too many marked" : "You missed " + (missed.length === 1 ? "one" : missed.length);
    score.textContent = scoreText(ctx);
    const proceed = goOn(ctx, controls);
    if (right) void proceed();
  };
  const check = uiButton("Check", answer, "primary");
  check.disabled = true;
  const controls = actions(...(easy ? [] : [check, count]));
  exercise(ctx.root, frame.el, score, title, note, controls);
  stage.pickSquare(instruction, square => {
    if (board.get(square)?.color !== board.turn()) {
      note.textContent = "Choose one of your pieces. Pawns count too.";
      return;
    }
    note.textContent = instruction;
    if (!marks.delete(square)) marks.add(square);
    if (easy) { answer(); return; }
    stage.el.querySelector(`[data-square="${square}"]`)?.setAttribute("aria-pressed", String(marks.has(square)));
    stage.clear();
    stage.wash(last.from, last.to);
    for (const at of marks) { stage.ring(at, "played"); stage.tag(at, "✓", "played"); }
    count.textContent = marks.size + " marked";
    check.disabled = !marks.size;
  });
}

function win(ctx: Screen, { stage, frame }: Board, q: Win, done: (right: boolean) => void) {
  const { last, line, answer } = q, you = q.by === "you", ahead = line.length;
  const score = el("small", scoreText(ctx));
  const title = el("h2", "What can " + (you ? "you" : "they") + " win " + (ahead ? "after this?" : you ? "now?" : "next?"));
  const moves = el("ol", ...line.map(move => {
    const item = el("li", move.san);
    item.dataset.color = move.color;
    return item;
  }));
  moves.className = "today-line";
  moves.setAttribute("aria-label", "Moves to play in your head");
  const note = el("p", ahead ? "Play it in your head. Then tap the square." : "Tap " + (you ? "their piece you can take" : "your piece they can take") + " and come out ahead.");
  const nothing = uiButton("Nothing", () => void finish(null));
  const controls = actions(nothing);
  exercise(ctx.root, frame.el, score, title, ...(ahead ? [moves] : []), note, controls);
  // One or two moves are drawn, for whoever is new to the letters. Further ahead arrows would only cover each other.
  if (ahead <= 2) for (const move of line) stage.arrow(move.from, move.to, move.color === q.owner ? "good" : "threat");
  async function finish(square: Square | null) {
    const right = square === (answer?.to ?? null);
    done(right);
    stage.clear();
    stage.wash(last.from, last.to);
    if (square) { stage.ring(square, right ? "good" : "threat"); stage.tag(square, right ? "✓" : "×", right ? "good" : "threat"); }
    title.textContent = right ? answer ? "Right" : "Right, nothing" : answer ? "No, look at " + answer.to : "Nothing this time";
    // What was tapped comes first: that is the thought that went wrong.
    note.textContent = [square && !right && reasonFor(q, square).text, answer ? reasonFor(q, answer.to).text : right && "Every capture is a trade or loses more."].filter(Boolean).join(" ");
    score.textContent = scoreText(ctx);
    const proceed = goOn(ctx, controls);
    if (ahead) await wait(250);
    for (const [i, move] of line.entries()) {
      if (!stage.el.isConnected) return;
      moves.children[i]?.setAttribute("aria-current", "step");
      moves.children[i - 1]?.removeAttribute("aria-current");
      await stage.play(move);
      if (i < ahead - 1) await wait(120);
    }
    if (!stage.el.isConnected) return;
    const tone = you ? "good" : "threat";
    if (answer) {
      stage.ring(answer.to, tone);
      stage.arrow(answer.from, answer.to, tone, { stopShort: true });
    }
    if (square && !right) {
      const { take, guard } = reasonFor(q, square);
      stage.tag(square, "×", "threat");
      if (take && guard) stage.mark({ kind: "bar", from: guard.from, to: square, by: you ? "them" : "you" });
    }
    stage.el.setAttribute("aria-label", title.textContent + ". " + note.textContent);
    if (right) await proceed();
  }
  stage.pickSquare(title.textContent + " " + note.textContent, square => void finish(square));
}
