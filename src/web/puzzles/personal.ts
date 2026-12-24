import { Chess, type Move, type Square } from "chess.js";
import type { Judgment, Receipt, Submission } from "../../drill/judge.ts";
import type { LineStep } from "../../domain/types.ts";
import { winPercentOfCp } from "../../domain/threats.ts";
import type { OwnAssignment } from "../../puzzles/types.ts";
import { Stage, wait, type MoveRef } from "../analysis/shared/stage.ts";
import { playSound } from "../boardTools.ts";
import type { Credentials } from "../games/api.ts";
import { el } from "../games/dom.ts";
import { PIECE } from "../moveCaption.ts";
import { boardFrame } from "../ui/board-frame.ts";
import { uiButton } from "../ui/button.ts";
import { drillRequest, gameLabel, highlight, leadIn, markMove, nextStep, outcome, punish, resultCard, search } from "./line.ts";

export function position(fen: string, evaluation?: OwnAssignment["evaluation"]) {
  const color = fen.split(" ")[1] === "w" ? "white" : "black";
  const stage = new Stage(color, { coords: true });
  stage.set(fen);
  const frame = boardFrame(stage.el, evaluation ? { evaluation: color, className: "rv-board" } : {});
  function evaluate() {
    if (!evaluation) return;
    const value = (evaluation.mate ?? evaluation.cp) * (color === "white" ? 1 : -1);
    const score = (value > 0 ? "+" : value < 0 ? "-" : "") +
      (evaluation.mate ? "M" + Math.abs(value) : (Math.abs(value) / 100).toFixed(1));
    frame.evaluate(winPercentOfCp(evaluation.cp), score);
  }
  evaluate();
  return { stage, frame, evaluate };
}

type Options = {
  initial?: { move: string; square: string | null; tapped: boolean };
  owner: Credentials;
  assignment: OwnAssignment;
  board: ReturnType<typeof position>;
  prompt: HTMLElement;
  hinted: boolean;
  /** The first move came from the keyboard on another board. */
  keyboard?: boolean;
  onHint: () => void;
  onGrade: (receipt: Receipt) => void;
  finish: (host: HTMLElement, receipt: Receipt) => void;
  skip?: HTMLElement;
  reload: () => void;
  defer?: () => void;
};

/** One scheduled decision, including its follow-ups. A miss locks the score
 * immediately. Practice after that is local and never consumes a second turn. */
export function solvePersonal(options: Options) {
  const { owner, assignment: a, board: { stage, frame, evaluate }, prompt, skip } = options;
  const root = new Chess(a.fen), us = root.turn();
  const side = us === "w" ? "White" : "Black";
  const title = el("h2"), note = el("p"), actions = el("div"), card = el("div"), footer = el("div");
  const origin = el("small", gameLabel(a.context));
  origin.className = "line-origin";
  prompt.classList.add("line-prompt");
  actions.className = "line-actions";
  card.className = "line-result";
  footer.className = "line-footer";
  title.setAttribute("role", "status");
  prompt.replaceChildren(origin, title, note, card, actions, footer);
  const history = a.context.leadIn;
  let hinted = options.hinted;
  let square: string | null = null;
  let input: Submission | undefined;
  let receipt: Receipt | undefined;
  const played: Move[] = [];
  let rest: readonly LineStep[] = [];
  let keyboard = !!options.keyboard;
  const focus = () => {
    if (keyboard) stage.el.querySelector<HTMLElement>('.an-key[tabindex="0"]')?.focus({ preventScroll: true });
  };
  function lock(message: string) {
    keyboard ||= !!stage.el.querySelector(":focus-visible");
    stage.playable(null);
    title.textContent = message;
    note.textContent = "";
    actions.replaceChildren();
    prompt.setAttribute("aria-busy", "true");
  }
  function show(heading: string, text: string, ...buttons: HTMLElement[]) {
    prompt.removeAttribute("aria-busy");
    title.textContent = heading;
    note.textContent = text;
    actions.replaceChildren(...buttons);
  }
  function hint() {
    hinted = true;
    if (!receipt) options.onHint();
  }
  function run(work: () => Promise<void>) {
    void work().catch(() => {
      if (!stage.el.isConnected) return;
      show("Couldn’t check the line", "Retry this step without playing the move again.",
        uiButton("Retry", () => { lock("Checking…"); run(work); }, "primary"), ...(skip ? [skip] : []));
    });
  }
  async function commit() {
    if (receipt) return true;
    const answer = await drillRequest<Receipt | { status: "expired" | "indeterminate" }>(owner, "attempts", { ...input, hinted });
    if (!stage.el.isConnected) return false;
    if (answer.status !== "graded") { ungraded(answer.status); return false; }
    receipt = answer;
    options.onGrade(answer);
    return true;
  }
  function ungraded(status: string) {
    const defer = options.defer;
    card.replaceChildren();
    show("Move not graded", status === "indeterminate" ? "The engine couldn’t confirm that move." : "This position needs to reload.",
      uiButton("Reload position", options.reload), ...(skip ? [skip] : []),
      ...(defer && status === "indeterminate" ? [uiButton("Defer for today", defer)] : []));
  }
  async function start() {
    lock("How the position arose");
    frame.evaluate(null);
    stage.set(a.fen);
    await leadIn(stage, history);
    if (!stage.el.isConnected) return;
    choose();
  }
  function choose() {
    stage.set(a.fen);
    evaluate();
    highlight(stage, history?.moves.at(-1));
    square = null;
    const again = uiButton("Replay game moves", () => run(start), "quiet");
    const help = uiButton("Show hint", () => {
      hint();
      if (help.textContent === "Show hint") {
        const from = a.hints.square as Square | null;
        const piece = !a.needsSquare && from ? root.get(from) : undefined;
        if (piece) stage.ring(from!, "good");
        note.textContent = piece ? "Look at your " + PIECE[piece.type] + " on " + from + "." : a.hints.threat;
        help.textContent = "Show answer";
      } else {
        if (!a.needsSquare || square) help.remove();
        if (a.needsSquare && !square && a.hints.square) {
          stage.ring(a.hints.square, "good");
          note.textContent = "Tap your " + PIECE[root.get(a.hints.square as Square)!.type] + " on " + a.hints.square + " first.";
        } else if (a.hints.answer) {
          const best = new Chess(a.fen).move(a.hints.answer);
          stage.clear();
          stage.arrow(best.from, best.to, "good");
          note.textContent = "Try " + best.san + " from " + best.from + ".";
        }
      }
    });
    const controls = [help, ...(skip ? [skip] : []), ...(history?.moves.length ? [again] : [])];
    const move = () => {
      show(a.clearAnswer ? "Find the best move" : "Find a better move",
        side + " to move · " + (square ? "Marked " + square + ". Can you keep it safe?" : a.kind === "missed-tactic" ? "What can you win here? Check your captures and checks." : "What does their last move attack? Is your move safe?"),
        ...controls);
      if (square) actions.prepend(uiButton("Change square", choose, "quiet"));
      stage.playable({ color: us, onMove: play });
      focus();
    };
    if (!a.needsSquare) { move(); return; }
    show("Mark the threatened piece", side + " to move · Tap your threatened piece, then play a safe move.", ...controls);
    stage.pickSquare("Which of your pieces is under attack?", picked => {
      if (root.get(picked)?.color !== us) { note.textContent = "Tap one of your " + side.toLowerCase() + " pieces."; return; }
      square = picked;
      stage.ring(picked, "played");
      move();
    });
    focus();
  }

  function play(choice: MoveRef) {
    const made = new Chess(stage.fen).move(choice);
    lock("Checking " + made.san + "…");
    stage.clear();
    frame.evaluate(null);
    // The player just made this move, so it lands quickly.
    const landed = stage.play(made, !!played.length || !!receipt || !options.initial || options.initial.tapped, 120).then(() => {
      // Mate and stalemate are facts of the position. The engine still grades the move.
      const board = new Chess(made.after);
      if (!stage.el.isConnected || prompt.getAttribute("aria-busy") !== "true" || !(board.isCheckmate() || board.isStalemate())) return;
      title.textContent = (board.isCheckmate() ? "Checkmate" : "Stalemate") + " · " + made.san;
      note.textContent = markMove(stage, made, us);
    });
    if (!input) input = { assignmentId: a.id, attemptId: crypto.randomUUID(), square, move: made.lan };
    run(async () => {
      let passed: boolean;
      let branch: readonly LineStep[];
      if (!played.length && !receipt) {
        // The engine checks the move while it travels.
        const [verdict] = await Promise.all([
          drillRequest<Judgment | { status: "expired" }>(owner, "preview", input), landed]);
        if (!stage.el.isConnected) return;
        if (verdict.status !== "graded") { ungraded(verdict.status); return; }
        passed = verdict.movePassed;
        branch = verdict.candidateLine;
        if (passed && (hinted || verdict.squarePassed === false) && !await commit()) return;
      } else if (rest[0]?.uci === made.lan) {
        await landed;
        if (!stage.el.isConnected) return;
        passed = true;
        branch = rest;
      } else {
        const [checked] = await Promise.all([search(owner, made.before, made.lan), landed]);
        if (!stage.el.isConnected) return;
        passed = checked.accepted && (played.length > 0 || made.san !== a.context.playedSan);
        branch = checked.line;
      }
      if (!passed) {
        if (!receipt && played.length) hint();
        playSound("miss");
        if (stage.fen !== made.after) stage.set(made.after);
        // Save the miss while the reply is played. An attempt that can't be graded stops the reply.
        let stopped = false;
        const saved = commit().then(graded => { stopped = !graded; return graded; }, error => { stopped = true; throw error; });
        // Going on is possible as soon as the reply has landed. A longer line plays out until then.
        await Promise.all([saved, punish(stage, owner, made, branch.slice(1), () => stage.el.isConnected && !stopped, reason => {
          title.textContent = reason.title;
          note.textContent = reason.text;
          void saved.then(graded => {
            if (!graded || !stage.el.isConnected) return;
            if (!played.length) rest = receipt?.bestLine ?? [];
            const retry = uiButton("Try again", () => {
              stopped = true;
              footer.replaceChildren();
              stage.set(made.before);
              if (!played.length) choose(); else follow();
            }, "primary");
            show(reason.title, reason.text + " In your game you played " + a.context.playedSan + ".", retry);
            if (receipt) options.finish(footer, receipt);
            if (keyboard) retry.focus();
          }, () => { /* `run` reports it. */ });
        })]);
        return;
      }
      rest = branch.slice(1);
      played.push(made);
      title.textContent = "Good move · " + made.san;
      note.textContent = markMove(stage, made, us, false, true);
      stage.badge(made.to, "good");
      run(progress);
    });
  }
  async function progress() {
    // Long enough to read "Good move" before their reply takes its place.
    const pause = wait(rest.length > 1 ? 900 : 300);
    rest = await nextStep(owner, played, rest);
    if (!stage.el.isConnected) return;
    if (!rest.length) {
      // What happened on the board is known. Show it while the attempt is saved.
      const result = outcome(played);
      show(result.title, result.text);
      prompt.setAttribute("aria-busy", "true");
      resultCard(stage, played, card);
      if (!await commit() || !receipt) return;
      const grade = receipt.squarePassed === false ? "The threatened piece was on " + receipt.threatenedSquare + "."
        : receipt.clean ? "Solved without help." : !receipt.movePassed ? "Found it on retry." : "Solved with help.";
      const refutation = receipt.punishLine?.[1];
      const game = "In your game you played " + a.context.playedSan +
        (refutation ? ", allowing " + refutation.san : "") + ".";
      show(result.title, result.text + " " + grade + " " + game);
      options.finish(footer, receipt);
      playSound("correct");
      if (keyboard) card.querySelector("button")?.focus({ preventScroll: true });
      return;
    }
    if (new Chess(stage.fen).turn() === us) { follow(); return; }
    const reply = new Chess(stage.fen).move(rest[0]!.uci);
    await pause;
    if (!stage.el.isConnected) return;
    stage.clear();
    title.textContent = "Their reply · " + reply.san;
    note.textContent = "";
    await stage.play(reply);
    if (!stage.el.isConnected) return;
    stage.arrow(reply.from, reply.to, "played", { stopShort: true });
    played.push(reply);
    rest = rest.slice(1);
    run(progress);
  }
  function follow() {
    const last = played.at(-1)!;
    const expected = new Chess(stage.fen).move(rest[0]!.uci);
    const help = uiButton("Show hint", () => {
      hint();
      lock("Saving your attempt…");
      run(async () => {
        if (!await commit()) return;
        follow();
        stage.ring(expected.from, "good");
        note.textContent = "Look for a move with your " + PIECE[expected.piece] + " on " + expected.from + ".";
        actions.replaceChildren(uiButton("Show answer", () => {
          stage.arrow(expected.from, expected.to, "good");
          note.textContent = "Play " + expected.san + ".";
        }), ...(skip ? [skip] : []));
      });
    });
    show("They played " + last.san, side + " to move · " + (last.san.endsWith("+") ? "Get out of check." : "How do you follow up?"),
      help, ...(skip ? [skip] : []));
    stage.playable({ color: us, onMove: play });
    focus();
  }
  if (options.initial) {
    square = options.initial.square;
    play(new Chess(a.fen).move(options.initial.move));
  } else run(start);
}
