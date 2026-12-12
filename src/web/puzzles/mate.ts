import { Chess, type Square } from "chess.js";
import { PIECE } from "../moveCaption.ts";

/** Only mark constraints visible in the final position. A back-rank label needs a
 * rook/queen on the rank and a full wall of the defender's own pawns. */
export function mateDiagram(board: Chess) {
  if (!board.isCheckmate()) return null;
  const side = board.turn(), attackers = side === "w" ? "b" : "w";
  const king = board.board().flat().find(p => p?.color === side && p.type === "k")!.square;
  const checkers = board.attackers(king, attackers);
  const from = checkers[0]!;
  const piece = PIECE[board.get(from)!.type];
  const adjacent = ([-1, 0, 1]).flatMap(dx => [-1, 0, 1].map(dy =>
    String.fromCharCode(king.charCodeAt(0) + dx) + (Number(king[1]) + dy)))
    .filter((s): s is Square => /^[a-h][1-8]$/.test(s) && s !== king);
  const front = adjacent.filter(s => s[1] !== king[1]);
  const backRank = king[1] === (side === "w" ? "1" : "8") && from[1] === king[1]
    && (piece === "rook" || piece === "queen") && front.every(s => {
      const p = board.get(s);
      return p?.color === side && p.type === "p";
    });
  const guarded = adjacent.filter(s => !board.get(s) &&
    board.attackers(s, attackers).some(at => board.get(at)?.type === "k"));
  const text = checkers.length > 1 ? "Double check. The king has no escape."
    : backRank ? `Back-rank mate. The ${piece} checks along the rank. The king’s own pawns block its escape.`
    : guarded.length ? `The ${piece} gives check. The attacking king covers ${guarded.join(" and ")}.`
    : `The ${piece} on ${from} gives check. No move can save the king.`;
  return { king, checkers, marked: backRank ? front : guarded, text };
}
