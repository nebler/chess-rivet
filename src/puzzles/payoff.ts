import { Chess, type Move } from "chess.js";
import { captureExchange, material, passPosition } from "../domain/threats.ts";
import type { LineStep } from "../domain/types.ts";

export function gain(fen: string, board: Chess) {
  const root = new Chess(fen);
  return (material(board, root.turn()) - material(root, root.turn())) / 100;
}

function loose(board: Chess) {
  return board.moves({ verbose: true }).some(m => m.captured && captureExchange(board, m) > 0);
}

export function exposed(board: Chess, us: Move["color"]) {
  const opponent = board.turn() === us ? passPosition(board) : board;
  return !!opponent && loose(opponent);
}

/** Wait for the reply before counting a capture. Follow checks, recaptures and
 * the rest of a known mating sequence, but don't drill unrelated quiet moves. */
export function settled(fen: string, played: readonly Move[], rest: readonly LineStep[]) {
  const last = played.at(-1)!;
  const board = new Chess(last.after);
  if (board.isGameOver()) return true;
  if (rest.some(m => m.san.endsWith("#"))) return false;
  if (played.length < 2 || board.isCheck()) return false;
  const next = rest[0];
  if (next && /[x+=]/.test(next.san)) return false;
  if (last.captured && loose(board)) return false;
  if (played.length % 2 && last.captured && !next) return false;
  if (gain(fen, board) > 0) {
    return !exposed(board, played[0]!.color);
  }
  if (rest.slice(0, 3).some(m => /[x+=]/.test(m.san))) return false;
  return played.length >= 3 && (!last.captured || !!next);
}
