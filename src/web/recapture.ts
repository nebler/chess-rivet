import { Chess, type PieceSymbol, type Square } from "chess.js";

const value: Record<PieceSymbol, number> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 100 };

/** A one-reply material check for tactical captions. A pinned defender may attack a square
 * geometrically even when it cannot legally take back on it. */
export function canTradeAttacker(board: Chess, square: Square): boolean {
  const attacker = board.get(square);
  if (!attacker || board.isGameOver()) return false;
  return board.moves({ verbose: true }).some(move => {
    if (!move.captured) return false;
    const target = move.isEnPassant() ? move.to[0]! + move.from[1] : move.to;
    if (target !== square) return false;
    if (move.piece === "k" || value[move.piece] <= value[attacker.type]) return true;
    return !new Chess(move.after).moves({ verbose: true }).some(reply => reply.to === square && reply.captured);
  });
}
