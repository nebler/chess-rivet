import { Chess } from "chess.js";
import type { BlitzPuzzle } from "./blitz.ts";

export const MOVE_MS = 5000;

export function blitzTurn(puzzle: BlitzPuzzle, start: number) {
  const end = start + MOVE_MS;
  let closed = false;
  return {
    remaining: (now: number) => Math.max(0, end - now),
    // Both input and animation frames check the same deadline. A throttled
    // background tab must never give another move or extra time.
    submit(now: number, uci?: string) {
      if (closed) return;
      if (now >= end) {
        closed = true;
        return { result: "timeout" as const, played: null };
      }
      if (!uci) return;
      const board = new Chess(puzzle.fen);
      const played = board.move(uci);
      closed = true;
      const correct = played.lan === puzzle.solution || board.isCheckmate();
      return { result: correct ? "correct" as const : "miss" as const, played };
    },
  };
}
