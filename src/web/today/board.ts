import { Chess } from "chess.js";
import type { TodayPlan } from "../../actors/bank/today.ts";
import type { DailyQueue } from "../../puzzles/types.ts";
import { costOf } from "../../domain/reason.ts";
import { captureExchange } from "../../domain/threats.ts";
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
import { redistribute, type Session } from "./clock.ts";
import type { Questions } from "./questions.ts";
import type { RecordBook } from "./record.ts";
import { markPractice } from "./session.ts";

export { position };

type Lesson = NonNullable<TodayPlan["lesson"]>;
export type Screen = {
  root: HTMLElement; credentials: Credentials; plan: TodayPlan; book: RecordBook;
  /** The boards of the warm-up. */
  questions: Questions;
  s: Session; save: () => void; next: () => void; redraw: () => void;
  /** The step was opened from the keyboard, so the board gets the focus. */
  keyboard: boolean;
};

export function exercise(root: HTMLElement, board: HTMLElement, ...content: HTMLElement[]) {
  const prompt = el("div", ...content);
  prompt.className = "today-prompt";
  prompt.setAttribute("aria-live", "polite");
  const layout = el("section", board, prompt);
  layout.className = "today-exercise";
  root.replaceChildren(layout);
  // On a phone the last tap was below the board. The next one starts with the whole board in view.
  const bar = document.querySelector(".today-bar");
  if (bar && board.getBoundingClientRect().top < bar.getBoundingClientRect().bottom) scrollTo({ top: 0, behavior: "instant" });
  return prompt;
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
  const skip = uiButton("Skip", () => {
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
      if (origin) buttons.append(link("See the game", gameUrl(origin.gameId, origin.ply), "review-link"));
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
      // A question is no answer to "what did you allow".
      : explanation.text && !explanation.text.endsWith("?") ? explanation.text : "Nothing falls at once, but your position gets harder.");
    actions.replaceChildren(uiButton("Find a better move", defend, "primary"));
  };
  stage.playable({ color: side === "w" ? "b" : "w", onMove: predict });
  actions.replaceChildren(uiButton("Show reply", () => void predict(), "quiet"));
}
