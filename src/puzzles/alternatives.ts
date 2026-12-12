import { Chess } from "chess.js";
import type { EngineService, PositionEvaluation } from "../domain/types.ts";
import { terminalScore, winChance } from "../domain/threats.ts";
import { moveUci } from "../drill/judge.ts";

export function equivalent(best: PositionEvaluation, candidate: PositionEvaluation) {
  if (candidate.mate) return candidate.cp > 0;
  if (best.mate) return false;
  // A small search fluctuation is fine. In a won position, allow a different
  // conversion only if the advantage stays decisive.
  const drop = Math.max(0, best.cp - candidate.cp);
  return (drop <= 40 || candidate.cp >= 350) && winChance(best.cp) - winChance(candidate.cp) <= 4;
}

/** The recorded line and immediate mates need no engine. Other moves are
 * compared at the same root, from the same side, outside a SQL transaction. */
export async function checkAlternative(engine: EngineService | undefined, fen: string, solution: string, move: string) {
  const board = new Chess(fen);
  const target = moveUci(board, solution);
  board.undo();
  const played = moveUci(board, move);
  if (move === solution || board.isCheckmate()) return true;
  if (target.san.endsWith("#")) return false;
  if (!engine) return null;
  const terminal = terminalScore(board);
  const evaluate = (searchMove?: string) => engine.evaluate({
    fen, lane: "judge", searchMove, searchNodes: 100_000, requestKey: crypto.randomUUID(), deadlineMs: 4000,
  });
  try {
    const [best, candidate] = await Promise.all([evaluate(), terminal ?? evaluate(played.lan)]);
    if (!best.pv.length || (!terminal && candidate.pv[0] !== move)) return null;
    return best.pv[0] === move || equivalent(best, candidate);
  } catch { return null; }
}
