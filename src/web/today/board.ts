import { Chess, type Square } from "chess.js";
import type { TodayPlan } from "../../actors/bank/today.ts";
import type { DailyQueue } from "../../puzzles/types.ts";
import { markAttacks } from "../../puzzles/attacks.ts";
import { costOf } from "../../domain/reason.ts";
import { captureExchange, passPosition } from "../../domain/threats.ts";
import { position, solvePersonal } from "../puzzles/personal.ts";
import { PIECE } from "../moveCaption.ts";
import { explainReply } from "../analysis/shared/lesson.ts";
import type { MoveRef } from "../analysis/shared/stage.ts";
import { ownerJson, type Credentials } from "../games/api.ts";
import { el, link } from "../games/dom.ts";
import { gameUrl } from "../games/routes.ts";
import { takeTurn } from "../rematch/studies.ts";
import { uiButton } from "../ui/button.ts";
import { loadingState } from "../ui/state.ts";
import { day, redistribute, speed, type Session } from "./clock.ts";
import type { RecordBook } from "./record.ts";
import { markPractice } from "./session.ts";

export { position };

type Lesson = NonNullable<TodayPlan["lesson"]>;
type Screen = {
  root: HTMLElement; credentials: Credentials; plan: TodayPlan; book: RecordBook;
  s: Session; save: () => void; next: () => void; redraw: () => void;
  /** The step was opened from the keyboard, so the board gets the focus. */
  keyboard: boolean;
};

function exercise(root: HTMLElement, board: HTMLElement, ...content: HTMLElement[]) {
  const prompt = el("div", ...content);
  prompt.className = "today-prompt";
  prompt.setAttribute("aria-live", "polite");
  const layout = el("section", board, prompt);
  layout.className = "today-exercise";
  root.replaceChildren(layout);
  return prompt;
}

/** Which attacked pieces would really cost something. Counts the trades on each square. */
export function atRisk(fen: string, from: string, targets: readonly string[]) {
  const board = passPosition(new Chess(fen));
  if (!board) return [];
  return board.moves({ square: from as Square, verbose: true })
    .filter(m => m.captured && targets.includes(m.to) && captureExchange(board, m) > 0)
    .map(m => m.to).filter((at, i, all) => all.indexOf(at) === i);
}

/** The boards of the warm-up. Each day starts further down the list, so tomorrow is not today again. */
export function warmItem({ warm }: Pick<TodayPlan, "warm">, done: number, started = Date.now()) {
  return done < warm.length ? warm[(day(started) * 13 + done) % warm.length] : undefined;
}

export function warmup(ctx: Screen) {
  const { root, plan, book, s, save, redraw, next } = ctx;
  const item = warmItem(plan, s.warmDone, s.started);
  if (!item) {
    // A small archive can run out of attacks before the three minutes end.
    redistribute(s);
    next();
    return;
  }
  const { stage, frame } = position(item.fen);
  stage.set(item.start);
  void stage.play(item);
  const yesterday = book.scores[day(s.started) - 1];
  const marks = new Set<string>();
  const board = new Chess(item.fen);
  const instruction = "Tap every piece of yours it could take next, pawns too.";
  const note = el("p", instruction);
  const count = el("small", "0 marked");
  const check = uiButton("Check", () => {
    stage.playable(null);
    stage.clear();
    stage.wash(item.from, item.to);
    const { right, correct, missed, wrong } = markAttacks(item.targets, marks);
    markPractice(book);
    s.warmDone++;
    if (right) s.warmRight++;
    save();
    for (const square of [...correct, ...missed, ...wrong]) {
      const found = correct.includes(square), extra = wrong.includes(square);
      const tone = found ? "good" : extra ? "threat" : "played";
      stage.ring(square, tone);
      stage.tag(square, found ? "✓" : extra ? "×" : "!", tone);
      if (!extra) stage.arrow(item.to, square, tone, { stopShort: true });
    }
    const name = (at: string) => PIECE[board.get(at as Square)!.type] + " on " + at;
    const list = (squares: readonly string[]) => new Intl.ListFormat("en").format(squares.map(name));
    // Seeing the attack is half the job. Say which piece they would win.
    const risk = atRisk(item.fen, item.to, item.targets);
    const same = !wrong.length && missed.length === risk.length && missed.every(at => risk.includes(at as Square));
    note.textContent = [missed.length && "Missed: " + list(missed) + ".", wrong.length && "Not attacked: " + list(wrong) + ".",
      risk.length ? (missed.length && same ? "They could win " + (risk.length > 1 ? "them" : "it") + " next move."
        : "In danger next move: your " + list(risk) + ".") : item.targets.length > 1 ? "All are guarded, so no capture wins anything yet." : "It’s guarded, so taking it wins nothing yet."].filter(Boolean).join(" ");
    stage.el.setAttribute("aria-label", note.textContent);
    title.textContent = right ? "You found them all" : wrong.length && !missed.length ? "Too many marked" : "You missed " + (missed.length === 1 ? "one" : missed.length);
    const proceed = uiButton("Next", redraw, "primary");
    const keyboard = check.matches(":focus-visible");
    controls.replaceChildren(proceed);
    if (keyboard) proceed.focus();
    score.textContent = scoreText();
  }, "primary");
  check.disabled = true;
  const controls = el("div", check, count);
  controls.className = "today-actions";
  const scoreText = () => !s.warmDone ? "From your games" : s.warmRight + " of " + s.warmDone + " correct" + (speed(s) ? " · " + speed(s) + " per minute" : "");
  const score = el("small", scoreText());
  const title = el("h2", "What does the " + PIECE[board.get(item.to as Square)!.type] + " on " + item.to + " attack?");
  exercise(root, frame.el, score, title, note, controls,
    ...(yesterday ? [el("small", "Yesterday · " + yesterday + " per minute")] : []));
  stage.pickSquare(instruction, square => {
    if (board.get(square)?.color !== board.turn()) {
      note.textContent = "Choose one of your pieces. Pawns count too.";
      return;
    }
    note.textContent = instruction;
    if (!marks.delete(square)) marks.add(square);
    stage.el.querySelector(`[data-square="${square}"]`)?.setAttribute("aria-pressed", String(marks.has(square)));
    stage.clear();
    stage.wash(item.from, item.to);
    for (const at of marks) { stage.ring(at, "played"); stage.tag(at, "✓", "played"); }
    count.textContent = marks.size + " marked";
    check.disabled = !marks.size;
  });
  if (ctx.keyboard) stage.el.querySelector<HTMLElement>('.an-key[tabindex="0"]')?.focus({ preventScroll: true });
}

function replay(ctx: Screen, lesson: Lesson) {
  if (ctx.s.study) {
    const resume = link("Resume replay", ctx.s.study, "control");
    return resume;
  }
  return takeTurn(ctx.credentials, lesson.origin, "Replay vs Nemesis");
}

export async function duePosition(ctx: Screen, lesson?: Lesson) {
  const { root, plan, credentials, s, next, redraw, save, keyboard } = ctx;
  const id = lesson?.momentId ?? (s.current && plan.queue.includes(s.current) ? s.current
    : plan.queue.find(key => !s.attempted.includes(key)));
  if (!id) { redistribute(s); next(); return; }
  s.current = id;
  save();
  const waiting = loadingState({ board: true, label: "Setting up the board" });
  root.replaceChildren(waiting);
  const { assignment } = await ownerJson<DailyQueue>(credentials, "drills/next?momentId=" + encodeURIComponent(id));
  if (!waiting.isConnected) return;
  if (!assignment || assignment.source !== "own" || (lesson && lesson.fen !== assignment.fen)) {
    if (lesson) { redistribute(s); next(); return; }
    s.attempted.push(id);
    delete s.current;
    redraw();
    return;
  }
  const board = position(assignment.fen);
  const { stage, frame } = board;
  const side = new Chess(assignment.fen).turn();
  const heading = el("h2"), safety = el("p"), actions = el("div");
  actions.className = "today-actions";
  const prompt = exercise(root, frame.el, heading, safety, actions);
  const skip = uiButton("Skip this one", () => {
    if (lesson) { next(); return; }
    if (!s.attempted.includes(id)) s.attempted.push(id);
    delete s.current;
    delete s.hinted;
    save();
    redraw();
  }, "quiet");
  const defend = () => solvePersonal({
    owner: credentials, assignment, board, prompt, skip, keyboard, reload: redraw, hinted: s.hinted === id,
    onHint() { s.hinted = id; save(); },
    onGrade(receipt) {
      markPractice(ctx.book);
      if (receipt.clean) s.solved++; else s.missed++;
      s.attempted.push(id);
      if (lesson) s.lessonDone = true;
      delete s.current;
      delete s.hinted;
      save();
    },
    finish(host) {
      const buttons = el("div");
      buttons.className = "today-actions";
      if (lesson) buttons.append(replay(ctx, lesson));
      buttons.append(uiButton(lesson ? "Next step" : "Next position", lesson ? next : redraw, "primary"));
      host.replaceChildren(buttons);
      const origin = assignment.context.origin;
      if (origin) host.append(link("Explore in Games", gameUrl(origin.gameId, origin.ply), "review-link"));
    },
  });
  if (!lesson) { defend(); return; }
  frame.evaluate(null);
  const original = new Chess(lesson.fen).move(lesson.san);
  await stage.play(original);
  if (!prompt.isConnected) return;
  heading.textContent = "What did you allow?";
  safety.textContent = "You played " + lesson.san + " against " + lesson.opponent + ". Now move for " + (side === "w" ? "Black" : "White") + ": how do they punish it?";
  const predict = async (choice?: MoveRef) => {
    stage.playable(null);
    actions.replaceChildren();
    const correct = choice && choice.from + choice.to + (choice.promotion ?? "") === lesson.reply.uci;
    if (choice && !correct) {
      await stage.play(choice);
      stage.set(original.after);
    }
    stage.arrow(lesson.reply.from, lesson.reply.to, "threat");
    await stage.play(lesson.reply);
    heading.textContent = (correct ? "You saw it: " : "They play ") + lesson.reply.san;
    const board = new Chess(original.after);
    const reply = board.move(lesson.reply.san);
    const explanation = explainReply(board, reply, side);
    for (const target of explanation.cue.targets) stage.ring(target, explanation.cue.tone);
    // A recapture alone hides the cost, as when a pawn takes a guarded knight.
    const behind = captureExchange(new Chess(original.after), reply) > 0 && board.moves({ verbose: true }).some(m => m.to === reply.to);
    // The reason the board can prove, with the moves that follow. The older explanations only see this one reply.
    const why = costOf(lesson.fen, lesson.san, lesson.line, "your")?.text;
    safety.textContent = why ?? (behind ? reply.san + " takes your " + PIECE[reply.captured!] + ". Even if you take back, you lose more than you win."
      : explanation.text || "Go back one turn and find a better move than " + lesson.san + ".");
    actions.replaceChildren(uiButton("Find a better move", defend, "primary"));
  };
  stage.playable({ color: side === "w" ? "b" : "w", onMove: predict });
  actions.replaceChildren(uiButton("Show reply", () => void predict(), "quiet"));
}
