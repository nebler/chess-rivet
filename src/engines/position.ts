import { Chess } from "chess.js";

/**
 * chess.js accepts positions no game can reach. Stockfish does not answer those with an error: it exits.
 * So a position somebody sends is checked before it gets near a search. Null when the engine would refuse it.
 */
export function searchable(fen: unknown): Chess | null {
  if (typeof fen !== "string" || fen.length > 128) return null;
  let board: Chess;
  try { board = new Chess(fen); } catch { return null; }
  const [, turn, , , half = "0", full = "1"] = fen.trim().split(/\s+/);
  if (Number(half) > 150 || Number(full) > 9999) return null;
  const pieces = board.board().flat().filter(piece => piece !== null);
  for (const color of ["w", "b"] as const) {
    const side = pieces.filter(piece => piece.color === color);
    if (side.length > 16 || side.filter(piece => piece.type === "p").length > 8) return null;
  }
  // The side that just moved may not have left its king to be taken.
  const waiting = pieces.find(piece => piece.type === "k" && piece.color !== turn);
  return waiting && !board.isAttacked(waiting.square, board.turn()) ? board : null;
}
