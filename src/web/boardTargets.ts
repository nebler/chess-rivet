import type { Chess, Square } from "chess.js";

export type Destination = "move" | "capture";

// En passant lands on an empty square. Count the move's capture, not the
// occupant. All promotion choices for one square share a single marker.
export function legalTargets(board: Chess, from: string) {
  const targets = new Map<string, Destination>();
  for (const move of board.moves({ square: from as Square, verbose: true })) {
    targets.set(move.to, move.captured ? "capture" : "move");
  }
  return targets;
}
