import { Chess } from "chess.js";
import { playLine, terminalScore } from "../domain/threats.ts";
import type { EngineService, PositionEvaluation } from "../domain/types.ts";
import { equivalent } from "../puzzles/alternatives.ts";
import { moveUci } from "./judge.ts";

/** Read-only. The stored PV covers the normal path. Only search when it ends
 * mid-tactic, or the player tries another legal move. Never splice two PVs. */
export async function continuation(engine: EngineService, fen: string, move?: string) {
  const board = new Chess(fen);
  if (board.isGameOver()) return { line: [], accepted: false };
  const search = (searchMove?: string) => engine.evaluate({
    fen, lane: "judge", searchMove, searchNodes: 100_000, requestKey: crypto.randomUUID(), deadlineMs: 8000,
  });
  const steps = (pv: readonly string[]) => playLine(new Chess(fen), pv, 16).steps;
  if (!move) return { line: steps((await search()).pv), accepted: true };
  moveUci(board, move);
  const end = terminalScore(board);
  const terminal: PositionEvaluation | null = end && { ...end, cp: -end.cp, pv: [move], mateIn: end.mate ? 1 : null };
  const [best, played] = await Promise.all([search(), terminal ?? search(move)]);
  if (!best.pv.length || played.pv[0] !== move) throw Error("No engine line");
  return { line: steps(played.pv), accepted: best.pv[0] === move || equivalent(best, played) };
}
