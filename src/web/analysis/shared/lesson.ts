import { captureExchange, passPosition } from "../../../domain/threats.ts";
import { canTradeAttacker, profitableCapture, threatenedSquares } from "../../recapture.ts";
import { Chess, type Color, type Move, type Square } from "chess.js";
import { PIECE } from "../../moveCaption.ts";

/** What the board marks: pieces of this very position, never of a later one. */
export interface Cue {
  text: string;
  tone: "threat" | "good" | "played";
  from?: Square | undefined;
  targets: Square[];
}

export function immediate(board: Chess, move: Move, owner: Color): Cue {
  const tone = move.color === owner ? "good" : "threat";
  const side = move.color === owner ? "their" : "your";
  const pieces = board.board().flat().filter(p => p !== null).filter(p => p.color !== move.color);
  const king = pieces.find(p => p.type === "k")!;
  if (board.isCheckmate()) return { text: move.color === owner ? "Checkmate. They have no legal reply." : "Checkmate. You have no legal reply.",
    tone, from: board.attackers(king.square, move.color)[0], targets: [king.square] };
  if (board.isDraw()) return { text: "The position is drawn.", tone, targets: [] };
  const threats = threatenedSquares(board, move);
  const major = pieces.filter(p => "kqr".includes(p.type) && threats.has(p.square))
    .sort((a, b) => "kqr".indexOf(a.type) - "kqr".indexOf(b.type));
  const [a, b] = major;
  if (a && b && !canTradeAttacker(board, move.to)) {
    const pair = a.type === b.type ? "both " + side + " " + PIECE[a.type] + "s" : side + " " + PIECE[a.type] + " and " + PIECE[b.type];
    return { text: "A fork. The " + PIECE[move.promotion ?? move.piece] + " attacks " + pair + " at once.",
      tone, from: move.to, targets: [a.square, b.square] };
  }
  if (board.isCheck()) {
    const replies = board.moves({ verbose: true });
    const only = replies.length === 1 ? replies[0]!.san : null;
    const text = move.color === owner
      ? (only ? "Check. Their only legal reply is " + only + "." : "They must get out of check.")
      : (only ? "Check. Your only legal reply is " + only + "." : "You must get out of check.");
    return { text, tone, from: board.attackers(king.square, move.color)[0], targets: [king.square] };
  }
  if (a) return { text: "The " + PIECE[move.promotion ?? move.piece] + " now attacks " + side + " " + PIECE[a.type] + ".",
    tone, from: move.to, targets: [a.square] };
  if (move.captured && move.color !== owner) {
    const response = board.moves({ verbose: true }).find(m => m.to === move.to && m.captured);
    if (response) return {
      text: "Your " + PIECE[response.piece] + " on " + response.from + " can take back.",
      tone: "good", from: response.from, targets: [move.to],
    };
    return { text: "You can’t take the " + PIECE[move.promotion ?? move.piece] + " back right away.",
      tone, targets: [move.to] };
  }
  return { text: "", tone, targets: [] };
}

/**
 * Why the engine's reply hurts, drawn on the board after it: a verified fork names both targets, and
 * checks every legal king escape before claiming the other target can still be taken.
 */
export function explainReply(board: Chess, reply: Move, owner: Color): { text: string; cue: Cue } {
  const cue = immediate(board, reply, owner);
  const [first, second] = cue.targets;
  if (!first || !second || cue.from !== reply.to) {
    // Look one move ahead with the defender passing. Only describe a legal
    // capture that wins the exchange on that square, never a guaranteed loss.
    const pass = passPosition(board);
    if (pass) {
      const captures = pass.moves({ verbose: true }).filter(m => m.captured);
      const best = captures.map(move => ({ move, gain: captureExchange(pass, move) }))
        .filter(({ gain }) => gain > 0)
        .sort((a, b) => Number(b.move.from === reply.to) - Number(a.move.from === reply.to) || b.gain - a.gain)[0]?.move;
      if (best) {
        const text = "Their " + PIECE[best.piece] + " on " + best.from + " threatens to take your " + PIECE[best.captured!] + " on " + best.to + ".";
        return { text, cue: { text, tone: "threat", from: best.from, targets: [best.to] } };
      }
    }
    return { text: cue.text || "What does their " + PIECE[reply.promotion ?? reply.piece] + " attack from " + reply.to + "?", cue };
  }
  const a = board.get(first)!.type;
  const b = board.get(second)!.type;
  const pair = a === b ? "both your " + PIECE[a] + "s" : "your " + PIECE[a] + " and " + PIECE[b];
  // Even a king move can uncover a countercheck. Verify a legal capture, not just an attack ray.
  const canAlwaysTake = a === "k" && board.moves({ verbose: true }).every(move => {
    const next = new Chess(move.after);
    return !next.isGameOver() && next.moves({ verbose: true, square: reply.to })
      .some(capture => capture.to === second && capture.captured === b && profitableCapture(capture));
  });
  const attacker = PIECE[reply.promotion ?? reply.piece];
  const after = canAlwaysTake ? " Whatever you play, the " + attacker + " can still take your " + PIECE[b] + "." : "";
  return { text: reply.san + " forks " + pair + "." + after, cue };
}
