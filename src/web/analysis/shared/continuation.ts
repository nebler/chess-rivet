import { Chess } from "chess.js";
import type { MomentReplay } from "../../../server/analysis/moment.ts";
import { plainMove, PIECE } from "../../moveCaption.ts";
import { immediate, type Frame } from "./lesson.ts";

/** Each branch starts from its own first move. Truncate unverified continuations. */
export function continuation(first: Frame, steps: MomentReplay["actual"]) {
  const frames = [{ ...first }];
  const board = new Chess(first.fen);
  const owner = first.move!.color;
  for (const step of steps) {
    if (board.isGameOver()) break;
    const only = board.moves().length === 1;
    let move;
    try { move = board.move(step.uci); } catch { break; }
    if (move.after !== step.fen) break;
    const cue = immediate(board, move, owner);
    if (only && !board.isCheckmate()) cue.text = "The only legal reply. " + cue.text;
    if (board.isCheckmate() && move.color === owner) {
      const guard = board.attackers(move.to, owner)[0];
      if (guard && board.get(guard)) {
        cue.text = "Your " + PIECE[board.get(guard)!.type] + " on " + guard + " guards " + move.to + ". The king has no escape.";
        cue.from = guard;
        cue.targets = [move.to];
      }
    }
    frames.push({ fen: move.after, move, title: plainMove(move, owner), cue });
  }
  return frames;
}

/** Let the board earn the next arrow. A route is drawn only once the blocker has moved. */
export function explainSequence(frames: Frame[], previous: string | null) {
  const [first, reply, payoff] = frames;
  const check = first?.move, answer = reply?.move, finish = payoff?.move;
  if (!first || !reply || !payoff || !check || !answer || !finish) return;
  const checked = new Chess(first.fen);
  if (!checked.inCheck() || checked.moves().length !== 1) return;
  const king = checked.findPiece({ type: "k", color: answer.color })[0]!;
  const closed = answer.piece !== "k" && finish.san.endsWith("#") && first.cue.targets.includes(answer.to)
    && first.cue.via === finish.to;
  if (closed) {
    const guard = checked.attackers(check.to, check.color)[0];
    const by = guard && checked.get(guard);
    first.cue = guard && by && checked.attackers(king, check.color).includes(check.to)
      ? { tone: "good", from: guard, targets: [check.to], text: "Your " + PIECE[by.type] + " guards " + check.to + ". The king can’t take your " + PIECE[check.piece] + "." }
      : { tone: "good", targets: [king], text: "Check. There’s only one legal reply." };
    reply.cue = { tone: "good", targets: [answer.to], text: "Their only reply puts the " + PIECE[answer.piece] + " on " + answer.to + ", blocking the escape. Play checkmate." };
  } else if (answer.piece === "k" && finish.captured && finish.from === check.to && first.cue.via === finish.to && first.cue.targets.includes(king)) {
    const before = previous && new Chess(previous);
    const opened = before && first.cue.targets.find(s => before.get(s)?.color === answer.color && !checked.get(s));
    const text = opened && before ? "Their " + PIECE[before.get(opened)!.type] + " left " + opened + ". " : "";
    first.cue = { tone: "good", targets: opened ? [king, opened] : [king],
      text: text + "The check forces the king off " + king + ". Look behind it." };
    reply.cue = { tone: "good", targets: [finish.to],
      text: "The only legal reply. The path to their " + PIECE[finish.captured] + " on " + finish.to + " is clear. Play the capture." };
  } else return;
  frames.length = 3;
  return closed ? "mate" : "capture";
}
