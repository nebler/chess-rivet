import type { MomentRecord } from "../domain/types.ts";
import { MOVE_TOLERANCE } from "../domain/threats.ts";
import { CONVERSION_WIN } from "../domain/classify-conversion.ts";

/** Grade the game move against the stored search, using the judge's tolerance.
 * A proven lost win and a newly allowed mate fail even at a small score change. */
export function playedMovePasses(moment: MomentRecord) {
  const { evidence, kind, beforeWin, afterWin } = moment;
  if (kind === "thrown-win" && evidence.conversion) {
    return evidence.conversion.source !== "tablebase" && afterWin >= CONVERSION_WIN;
  }
  const allowsMate = (evidence.mateAfter ?? 0) < 0 && (evidence.mateBefore ?? 0) >= 0;
  return !allowsMate && beforeWin - afterWin <= MOVE_TOLERANCE;
}

export function isTrainableMoment(moment: MomentRecord): boolean {
  const { evidence, kind, motif, bestUci, playedUci } = moment;
  if (!bestUci || bestUci === playedUci || evidence?.bestLine?.[0]?.uci !== bestUci || playedMovePasses(moment)) return false;
  if (evidence.classifierVersion === "game-sheet-v1") return true;
  switch (kind) {
    case "missed-threat": return Boolean(evidence.threat?.uci);
    case "thrown-win": return Boolean(evidence.conversion?.source);
    case "missed-tactic": return Boolean(motif?.length && evidence.explanation?.length);
    case "blunder":
      if (evidence.tacticalLesson !== undefined) return evidence.tacticalLesson === true;
      // Preserve older attack puzzles whose evidence predates the lesson flag.
      return moment.side !== "defend" && Boolean(
        (moment.bestSan?.endsWith("#") && motif?.includes("mateIn1")) ||
        (evidence.explanation?.length && motif?.some((theme) => theme === "mateIn1" || theme === "hangingPiece")),
      );
    default: return false;
  }
}
