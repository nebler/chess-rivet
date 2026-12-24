import { Chess, type Move, type Square } from "chess.js";
import type { Stage } from "../analysis/shared/stage.ts";
import { button, el } from "../games/dom.ts";
import { moveText } from "./walk.ts";
import {
  begin,
  branchFinds,
  branchLine,
  branchStart,
  chaseSteps,
  choiceOrder,
  hint,
  judge,
  open,
  respond,
  reveal,
  type Attempt,
  type Branch,
  type Decision,
  type Verdict,
} from "./decision.ts";

/** Slide only moves that actually connect two displayed positions. Jump cuts between
 * diagrams must never invent a move. Stage handles drag, promotion and reduced motion. */
export function showPosition(board: Stage, pos: Chess, last: Move | undefined = pos.history({ verbose: true }).at(-1)) {
  board.playable(null);
  if (last && last.before === board.fen && last.after === pos.fen()) {
    board.clear();
    void board.play(last);
  } else board.set(pos.fen());
}

/** Paint prompt-format marks: "e2h5" an arrow, "h6" a ring, "!" for the opponent's idea. */
export function paintMarks(board: Stage, b: Chess, marks: string[]) {
  for (const mark of marks) {
    if (!mark) continue;
    const tone = mark.startsWith("!") ? "threat" : "good";
    const path = mark.replace("!", "");
    const from = path.slice(0, 2) as Square,
      to = path.slice(2) as Square;
    if (
      to &&
      (b.get(from)?.type === "n" ||
        (!b.get(from) &&
          b.get(to)?.type === "n" &&
          Math.abs(from.charCodeAt(0) - to.charCodeAt(0)) * Math.abs(Number(from[1]) - Number(to[1])) === 2))
    )
      board.knightArrow(from, to, tone);
    else if (to) board.arrow(from, to, tone);
    board.ring(to || from, tone);
  }
}

export interface Asked {
  /** Live feedback line: the prompt, then a hint or a wrong-answer note. */
  readonly message: HTMLElement;
  readonly hint: HTMLButtonElement;
  readonly reveal: HTMLButtonElement;
  /** The option list of a choice decision, otherwise null. */
  readonly choices: HTMLElement | null;
  /** Offers the what-if line for the last wrong response, when the decision has one. Hidden otherwise. */
  readonly branch: HTMLButtonElement;
  attempt(): Attempt;
  /** Put the question back on the board after a what-if, with the attempt as it was. */
  resume(): void;
}

const intros = {
  square: "Tap a square on the board. No move will be played.",
  move: "Tap a piece, then its destination. You can try again.",
  // The options are the instruction. On a phone they need the room below the board.
  choice: "",
};

/**
 * Binds a decision to the board and returns the controls to place in a panel. A wrong response is
 * marked and the question stays open; nothing is revealed until the reader asks for it.
 */
export function askOnBoard(o: {
  board: Stage;
  fen: string;
  decision: Decision;
  intro?: string;
  revealLabel?: string;
  /** The first event worth storing: the first response, or a reveal before any response. */
  onFirst?: (a: Attempt) => void;
  /** Called after any wrong response, once the board shows it. */
  onMiss?: (a: Attempt, v: Verdict) => void;
  /** A sound alternative outside a technique exercise is feedback only. */
  alternative?: (v: Verdict) => string | undefined;
  restoreMarks?: () => void;
  /** A lesson can illustrate its own idea before showing the move. */
  idea?: () => string;
  /** When several answers work, hint the same one as the upcoming demonstration. */
  example?: string;
  /** A lesson with its own mistake diagram handles the move and retry. */
  previewMiss?: (v: Verdict, retry: () => void) => void;
  onSolve: (a: Attempt, v: Verdict) => void;
  onReveal: (a: Attempt) => void;
  /** The reader chose to play out the line after a wrong response. */
  onBranch?: (b: Branch, v: Verdict) => void;
}): Asked {
  const { board, fen, decision: d } = o;
  let attempt = begin();
  const message = el("p", o.intro ?? intros[d.kind]);
  message.hidden = !message.textContent;
  const pos = new Chess(fen);
  function note(v: Verdict) {
    if (v.note) return v.note;
    if (d.miss) return v.label + ": " + d.miss + " Try again, or take a hint.";
    if (d.kind === "square") {
      const empty = !pos.get(v.key as Square) && d.answers.every((a) => pos.get(a));
      return v.key + (empty ? " is empty." : " isn’t it.") + " Try another square, or take a hint.";
    }
    if (d.kind === "move")
      return v.label + " is legal, but it isn’t the idea. Try another move, or take a hint.";
    return "Not this one. Try another, or take a hint.";
  }
  let missed: Verdict | undefined;
  const branchButton = button("", () => {
    const b = missed && d.branches?.[missed.key];
    if (b && open(attempt)) o.onBranch?.(b, missed!);
  });
  branchButton.hidden = true;
  branchButton.classList.add("cs-branch");
  function offer(v: Verdict | undefined) {
    const b = v && o.onBranch && d.branches?.[v.key];
    branchButton.hidden = !b;
    if (b) branchButton.textContent = b.label;
  }
  function markMiss(v: Verdict) {
    board.clear();
    if (d.kind === "move") {
      // Take the move back so the question is asked in the same position. Play stays enabled.
      board.set(fen);
      o.restoreMarks?.();
      const m = new Chess(fen).move(v.label);
      paintMarks(board, pos, ["!" + m.from + m.to]);
    } else if (d.kind === "square") board.ring(v.key, "threat");
  }
  function take(v: Verdict | null) {
    if (!v || !open(attempt)) return;
    resetHint();
    const alternative = !v.correct && d.kind === "move" && o.alternative?.(v);
    if (alternative) {
      board.clear();
      board.set(fen);
      o.restoreMarks?.();
      const m = new Chess(fen).move(v.label);
      board.arrow(m.from, m.to, "played");
      missed = undefined;
      offer(undefined);
      message.textContent = alternative;
      message.hidden = false;
      return;
    }
    const firstEvent = !attempt.responses.length;
    attempt = respond(attempt, v);
    if (firstEvent) o.onFirst?.(attempt);
    if (v.correct) {
      o.onSolve(attempt, v);
      return;
    }
    if (!o.previewMiss) markMiss(v);
    missed = v;
    offer(v);
    message.textContent = note(v);
    message.hidden = false;
    // The square keys stay in place, so keyboard focus stays on the square just tried.
    o.onMiss?.(attempt, v);
    o.previewMiss?.(v, () => {
      missed = undefined;
      message.textContent = o.intro ?? intros[d.kind];
      resume();
    });
  }
  let choices: HTMLElement | null = null;
  if (d.kind === "choice") {
    choices = el(
      "div",
      ...choiceOrder(d.options.length).map((index) => {
        const option = d.options[index]!;
        const b = button(option.label, () => {
          if (!open(attempt)) return;
          if (!option.correct) {
            b.disabled = true;
            b.setAttribute("aria-pressed", "true");
            b.classList.add("is-wrong");
          }
          take(judge(fen, d, { kind: "choice", index }));
          // A disabled button drops keyboard focus; keep it on the remaining options.
          if (b.disabled) b.parentElement?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
        });
        return b;
      }),
    );
    choices.className = "cs-choices";
  }
  function bind() {
    if (d.kind === "square")
      board.pickSquare(d.question, (square) => take(judge(fen, d, { kind: "square", square })));
    else if (d.kind === "move") {
      const question = "Play as " + side(pos) + ". " + d.question;
      board.playable({
        color: pos.turn(),
        onMove: (m) => take(judge(fen, d, { kind: "move", from: m.from, to: m.to, promotion: m.promotion })),
      });
      board.el.setAttribute("aria-label", question + ". " + board.el.getAttribute("aria-label"));
    } else board.playable(null);
  }
  bind();
  let level = 0;
  function resetHint() {
    level = 0;
    hintButton.textContent = "Hint";
  }
  const hintButton = button("Hint", () => {
    if (!open(attempt)) return;
    attempt = hint(attempt);
    // Reset selection too. Clearing destination dots alone leaves invisible legal targets.
    board.playable(null);
    board.clear();
    o.restoreMarks?.();
    bind();
    level = (level + 1) % (d.kind === "choice" ? 2 : 3);
    message.hidden = false;
    hintButton.textContent = "Hide hint";
    if (!level) {
      resetHint();
      if (missed) markMiss(missed);
      message.textContent = missed ? note(missed) : o.intro ?? intros[d.kind];
      message.hidden = !message.textContent;
    } else if (d.kind === "move") {
      const m = new Chess(fen).move(o.example ?? d.answers[0]!);
      board.rove(m.from);
      if (level === 1) {
        hintButton.textContent = "Show move";
        if (o.idea) message.textContent = o.idea();
        else {
          board.ring(m.from, "good");
          message.textContent = d.cue + " Start on " + m.from + ".";
        }
      } else {
        paintMarks(board, pos, [m.from + m.to]);
        message.textContent = "Play " + m.san + " · " + m.from + " → " + m.to + ".";
      }
    } else if (d.kind === "square") {
      const target = d.answers[0]!;
      if (level === 1) {
        hintButton.textContent = "Show square";
        for (const file of "abcdefgh") board.shade(file + target[1]);
        message.textContent = d.cue + " Look along rank " + target[1] + ".";
      } else {
        board.ring(target, "good");
        board.rove(target);
        message.textContent = "Tap " + target + ".";
      }
    } else {
      const named = (d.cue + " " + d.question).match(/[a-h][1-8]/g);
      for (const square of new Set(named ?? pos.findPiece({ color: pos.turn(), type: "p" })))
        board.ring(square, "good");
      message.textContent = d.cue;
    }
    // Keep the board and help row together when a long cue expands on a phone.
    const top = board.el.getBoundingClientRect().top;
    const over = hintButton.getBoundingClientRect().bottom + 8 - innerHeight;
    if (top < 0 || over > 0) window.scrollBy({ top: Math.min(top, Math.max(0, over)), behavior: "instant" });
    if (hintButton.matches(":focus-visible")) {
      const target =
        choices?.querySelector<HTMLButtonElement>("button:not(:disabled)") ??
        board.el.querySelector<HTMLButtonElement>('.an-key[tabindex="0"]');
      target?.focus({ preventScroll: true });
    }
  });
  const revealButton = button(o.revealLabel ?? "Show why", () => {
    if (!open(attempt)) return;
    const firstEvent = !attempt.responses.length;
    attempt = reveal(attempt);
    board.playable(null);
    if (firstEvent) o.onFirst?.(attempt);
    o.onReveal(attempt);
  });
  function resume() {
    board.playable(null);
    board.set(fen);
    if (missed) {
      resetHint();
      message.textContent = note(missed);
      markMiss(missed);
    } else o.restoreMarks?.();
    bind();
  }
  return {
    message,
    hint: hintButton,
    reveal: revealButton,
    choices,
    branch: branchButton,
    attempt: () => attempt,
    resume,
  };
}

const side = (b: Chess) => (b.turn() === "w" ? "White" : "Black");

/**
 * Play a branch on the board: the reader moves for the side to play, or asks to see the answer,
 * then steps through the rest of the line. Unscored. Returns the panel content to show.
 */
export function branchOnBoard(o: {
  board: Stage;
  fen: string;
  branch: Branch;
  /** The colour at the bottom of the board, for role lines. */
  orientation: "White" | "Black";
  setRole: (text: string) => void;
  back: { label: string; run: () => void };
}): HTMLElement {
  const { board, branch: br } = o;
  const start = branchStart(o.fen, br);
  const mover = side(start);
  const panel = el("div");
  panel.className = "cs-whatif";
  const tag = el("small", br.optional ? "Optional side line · not forced" : "Possible line · unscored");
  tag.className = "cs-tag";
  const backButton = () => button(o.back.label, () => {
    board.playable(null);
    o.back.run();
  });
  function frame(pos: Chess, washLast = true) {
    showPosition(board, pos);
    const last = pos.history({ verbose: true }).at(-1);
    if (last && washLast) board.wash(last.from, last.to);
  }
  function asking(note?: string, pos = start, played: string[] = []) {
    frame(pos);
    const setup = pos.history({ verbose: true });
    for (const m of setup.slice(-2)) board.ring(m.to, "played");
    const role = "Play as " + mover + " · " + o.orientation + " at bottom";
    o.setRole(role);
    const chase = br.chase && chaseSteps(pos, br.chase);
    const pushes = (branchLine(br).length - setup.length) / 2;
    const count = chase ? "King needs " + chase.remaining + " steps · Pawn needs " +
      pushes + (pushes === 1 ? " push" : " pushes") : "";
    const message = el("p", note ?? (count || "Move on the board, or show the answer. This board is unscored."));
    function advance(san: string, found: boolean) {
      if (!chase) return step(san, 0, found);
      const line = branchLine(br);
      const push = line[setup.length + 1]!;
      const moves = [...played, san, push];
      const next = new Chess(o.fen);
      for (const move of [...line.slice(0, start.history().length), ...moves]) next.move(move);
      if (next.history().length === line.length) step(moves[0]!, moves.length - 1, found, next.history());
      else asking(undefined, next, moves);
    }
    const show = button("Show " + mover + "’s move", () => advance(chase?.answers[0] ?? br.answers[0]!, false));
    show.className = "button-primary";
    panel.replaceChildren(tag, el("h3", br.ask), message, actionsRow(backButton(), show));
    board.playable({
      color: pos.turn(),
      onMove: (m) => {
        let san: string;
        try {
          san = new Chess(pos.fen()).move({ from: m.from, to: m.to, promotion: m.promotion ?? "q" }).san;
        } catch {
          return;
        }
        if (chase ? chase.answers.includes(san) : branchFinds(br, san)) advance(san, true);
        else asking(chase ? san + " leaves the king too far away. Count the files as well as the ranks." :
          san + " is legal. Try the idea above, or show the example.", pos, played);
      },
    });
    const keys = board.el.getAttribute("aria-label");
    board.el.setAttribute("aria-label", role + ". " + br.ask + " " + keys);
    board.el.querySelector<HTMLElement>('.an-key[tabindex="0"]')?.focus({ preventScroll: true });
  }
  /** Show the line up to the answer plus `k` of the moves after it. */
  function step(answer: string, k: number, found: boolean, line = branchLine(br, answer)) {
    const shown = line.slice(0, start.history().length + 1 + k);
    const pos = new Chess(o.fen);
    for (const san of shown) pos.move(san);
    frame(pos);
    const last = pos.history({ verbose: true }).at(-1)!;
    const tone = (last.color === "w") === (o.orientation === "White") ? "good" : "threat";
    if (last.piece === "n") board.knightArrow(last.from, last.to, tone);
    else board.arrow(last.from, last.to, tone);
    const end = shown.length === line.length;
    if (end) paintMarks(board, pos, (br.marks ?? "").split(" "));
    const label = "What if · " + last.san + " · " + (pos.isGameOver() ? "Game over" : side(pos) + " to move");
    o.setRole(label);
    board.el.setAttribute("aria-label", label + " · " + o.orientation + " at bottom");
    const heading = (k === 0 ? (found ? "Found it · " : "") : "") + (pos.isCheckmate() ? "Checkmate · " + last.san : moveText(last));
    const more = button("Next · " + line[shown.length], () => step(answer, k + 1, found, line));
    more.className = "button-primary";
    const back = backButton();
    if (end) back.className = "button-primary";
    panel.replaceChildren(
      tag,
      el("h3", heading),
      el("p", end ? br.explain : "Keep going to see where the line ends."),
      actionsRow(...(k ? [button("Previous move", () => step(answer, k - 1, found, line))] : [button("Try it again", () => asking())]), end ? back : more),
    );
    (end ? back : more).focus({ preventScroll: true });
  }
  asking();
  return panel;
}

function actionsRow(...children: Node[]) {
  const r = el("div", ...children);
  r.className = "cs-row cs-actions";
  return r;
}
