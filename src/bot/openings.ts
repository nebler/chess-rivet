import { Chess, DEFAULT_POSITION } from "chess.js";
import type { Color, GameOutcome } from "../domain/types.ts";
import type { OpeningSample } from "./strategy.ts";

export function openingSample(
  pgn: string, name: string, color: Color, result: GameOutcome, missedInOpening = false,
): OpeningSample | undefined {
  if (!name.trim() || /^unknown(?: opening)?$/i.test(name.trim())) return undefined;
  const board = new Chess();
  try {
    board.loadPgn(pgn);
  } catch {
    return undefined;
  }
  const moves = board.history({ verbose: true }).slice(0, 4);
  if (moves.length < 4 || moves[0]?.before !== DEFAULT_POSITION) return undefined;
  return { name, color, moves: moves.map(({ lan }) => lan), lost: result === "loss", missedInOpening };
}
