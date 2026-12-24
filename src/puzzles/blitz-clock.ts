import { Chess } from "chess.js";
import type { BlitzPuzzle } from "./blitz.ts";

// Long enough to look at every check and capture once. The player can make it shorter.
export const MOVE_MS = 15_000;

export function moveSeconds(player: string) {
  try {
    const value = Number(localStorage.getItem("chess-rivet:blitz:seconds:" + encodeURIComponent(player)));
    if (Number.isInteger(value) && value >= 1 && value <= 60) return value;
  } catch { /* Local storage is optional. */ }
  return MOVE_MS / 1000;
}

export function blitzTurn(puzzle: BlitzPuzzle, start: number, durationMs = MOVE_MS) {
  const end = start + durationMs;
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
