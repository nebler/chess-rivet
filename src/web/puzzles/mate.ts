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
  const adjacent = neighbours(king);
  const front = adjacent.filter(s => s[1] !== king[1]);
  const backRank = king[1] === (side === "w" ? "1" : "8") && from[1] === king[1]
    && (piece === "rook" || piece === "queen") && front.every(s => {
      const p = board.get(s);
      return p?.color === side && p.type === "p";
    });
  const guarded = adjacent.filter(s => !board.get(s) &&
    board.attackers(s, attackers).some(at => board.get(at)?.type === "k"));
  const action = piece === "queen" || piece === "rook" || piece === "bishop"
    ? from[1] === king[1] ? "checks along rank " + king[1]
      : from[0] === king[0] ? "checks down the " + king[0] + "-file" : "checks along the diagonal"
    : "gives check";
  const rays = guarded.map(to => ({ from: board.attackers(to, attackers).find(at => board.get(at)?.type === "k")!, to }));
  const text = checkers.length > 1 ? "Double check. The king has no escape."
    : backRank ? `Back-rank mate. The ${piece} checks along the rank. The king’s own pawns block its escape.`
    : guarded.length ? `The ${piece} ${action}. The attacking king covers ${guarded.join(" and ")}.`
    : `The ${piece} on ${from} ${action}. No move can save the king.`;
  // Once the king steps aside, the same sliding check reaches across its old square.
  const coveredRank = backRank ? adjacent.filter(s => s[1] === king[1] && !board.get(s)) : [];
  return { king, checkers, backRank, piece, coveredRank, marked: backRank ? front : guarded, rays: backRank ? [] : rays, text };
}

function neighbours(king: Square) {
  return ([-1, 0, 1]).flatMap(dx => [-1, 0, 1].map(dy =>
    String.fromCharCode(king.charCodeAt(0) + dx) + (Number(king[1]) + dy)))
    .filter((s): s is Square => /^[a-h][1-8]$/.test(s) && s !== king);
}

/** A single witness per empty escape square keeps the diagram readable. */
export function stalemateDiagram(board: Chess) {
  if (!board.isStalemate()) return null;
  const side = board.turn();
  const king = board.board().flat().find(p => p?.color === side && p.type === "k")!.square;
  const guards = new Map<Square, Square[]>();
  for (const to of neighbours(king)) {
    if (board.get(to)) continue;
    const [from] = board.attackers(to, side === "w" ? "b" : "w");
    if (from) guards.set(from, [...(guards.get(from) ?? []), to]);
  }
  const rays = Array.from(guards).flatMap(([from, squares]) => squares.map(to => ({ from, to })));
  const text = Array.from(guards, ([from, squares]) =>
    `The ${PIECE[board.get(from)!.type]} on ${from} covers ${squares.join(", ")}.`
  ).join(" ");
  return { rays, text: `No check and no legal moves. It’s a draw. ${text}`.trim() };
}
