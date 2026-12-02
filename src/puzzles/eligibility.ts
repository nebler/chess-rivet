import type { MomentRecord } from "../domain/types.ts";

export function isTrainableMoment(moment: MomentRecord): boolean {
  const { evidence, kind, motif, bestUci, playedUci } = moment;
  if (!bestUci || bestUci === playedUci || evidence.bestLine[0]?.uci !== bestUci) return false;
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
