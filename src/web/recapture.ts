import { Chess, type Move, type PieceSymbol, type Square } from "chess.js";

const value: Record<PieceSymbol, number> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 100 };

/** Check the immediate trade before calling a defended piece a fork target. */
export function profitableCapture(capture: Move): boolean {
  if (!capture.captured || capture.captured === "k") return false;
  if (value[capture.captured] > value[capture.piece] || capture.promotion) return true;
  const after = new Chess(capture.after);
  return !after.moves({ verbose: true }).some(reply => reply.captured && reply.to === capture.to);
}

/** Targets worth highlighting. A pin can prevent a capture even when the
 * piece attacks the square geometrically. Check still counts. */
export function threatenedSquares(board: Chess, move: Move): Set<Square> {
  const targets = new Set<Square>();
  const king = board.findPiece({ type: "k", color: board.turn() })[0];
  if (king && board.attackers(king, move.color).includes(move.to)) targets.add(king);
  const fields = board.fen().split(" ");
  fields[1] = move.color;
  fields[3] = "-";
  const sameSide = new Chess(fields.join(" "));
  for (const capture of sameSide.moves({ square: move.to, verbose: true })) {
    if (profitableCapture(capture)) targets.add(capture.to);
  }
  return targets;
}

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
