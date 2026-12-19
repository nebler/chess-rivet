import { Chess, type Square, type Move } from "chess.js";
import { PIECE } from "../../moveCaption.ts";

type Trail = { start: string; moves: number; last?: string; took?: string };

/** Trace only what actually happened up to each position. FEN counters distinguish revisits. */
export function positions(pgn: string) {
  const chess = new Chess();
  try { chess.loadPgn(pgn); } catch { return; }
  const moves = chess.history({ verbose: true });
  const start = moves[0]?.before;
  if (!start) return;
  const seen = new Map<string, number[]>();
  const trail = new Map<string, Map<string, Trail>>();
  let pieces = new Map<string, Trail>();
  for (const piece of new Chess(start).board().flat()) {
    if (piece) pieces.set(piece.square, { start: piece.square, moves: 0 });
  }
  function advance(from: string, to: string, move: Move, rook = false) {
    const piece = pieces.get(from);
    pieces.delete(from);
    if (!piece) return;
    const event = move.before.split(" ")[5] + (move.color === "w" ? "." : "…") + move.san;
    pieces.set(to, { ...piece, moves: piece.moves + 1, last: event,
      ...(move.captured && !rook ? { took: PIECE[move.captured] } : {}) });
  }
  for (const [ply, move] of moves.entries()) {
    const key = move.before.split(" ", 4).join(" ");
    const group = seen.get(key) ?? [];
    group.push(ply);
    seen.set(key, group);
    trail.set(move.before, pieces);
    pieces = new Map(pieces);
    if (move.isEnPassant()) pieces.delete(move.to[0]! + move.from[1]!);
    advance(move.from, move.to, move);
    if (move.isKingsideCastle() || move.isQueensideCastle()) {
      const row = move.from[1]!;
      advance((move.isKingsideCastle() ? "h" : "a") + row, (move.isKingsideCastle() ? "f" : "d") + row, move, true);
    }
  }
  trail.set(chess.fen(), pieces);
  return {
    repeats: (fen: string) => seen.get(fen.split(" ", 4).join(" ")) ?? [],
    history(fen: string, square: Square) {
      const piece = trail.get(fen)?.get(square);
      if (!piece) return;
      if (!piece.last) return "Still on " + piece.start + " since the start of the game.";
      return "Started on " + piece.start + " · Last move " + piece.last +
        (piece.took ? " · Last capture was a " + piece.took : "");
    },
  };
}
