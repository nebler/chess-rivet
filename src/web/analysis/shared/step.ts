import type { Move } from "chess.js";

/** Geometry of one ply. Reverse uses the same capture square even for en passant. */
export function travel(move: Move, reverse: boolean) {
  const shift = (from: string, to: string) => reverse ? { from: to, to: from } : { from, to };
  const slides = [shift(move.from, move.to)];
  const rank = move.from[1];
  if (move.isKingsideCastle()) slides.push(shift("h" + rank, "f" + rank));
  if (move.isQueensideCastle()) slides.push(shift("a" + rank, "d" + rank));
  return {
    slides,
    fen: reverse ? move.before : move.after,
    capture: move.captured ? {
      at: move.isEnPassant() ? move.to[0]! + rank : move.to,
      type: move.captured,
      color: move.color === "w" ? "b" : "w",
    } : null,
    promoteTo: move.promotion && (reverse ? "p" : move.promotion),
  };
}
