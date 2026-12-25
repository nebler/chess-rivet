import type { Level } from "../domain/level.ts";
import type { MomentRecord } from "../domain/types.ts";
import { MOVE_TOLERANCE } from "../domain/threats.ts";
import { CONVERSION_WIN } from "../domain/classify-conversion.ts";
import { costOf, missedBy, outweighs, pointOf } from "../domain/reason.ts";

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

/** Was there a mate or material to win? A question against the clock needs an answer the player can recognise. */
export function wasWinning({ fen, playedSan, bestSan, evidence }: Pick<MomentRecord, "fen" | "playedSan" | "bestSan" | "evidence">) {
  const best = evidence.bestLine.map(step => step.san);
  if ([bestSan, ...best].some(san => san?.endsWith("#"))) return true;
  try { return !!missedBy(fen, playedSan, best, evidence.punishLine.map(step => step.san), "you"); }
  catch { return false; }
}

/** Can the board show what this mistake cost, or what it missed? Anything else is only a number to a beginner. */
export function hasPoint({ fen, playedSan, evidence }: Pick<MomentRecord, "fen" | "playedSan" | "evidence">) {
  const reply = evidence.punishLine.map(step => step.san), best = evidence.bestLine.map(step => step.san);
  if ([...reply, ...best].some(san => san.endsWith("#"))) return true;
  try { return !!costOf(fen, playedSan, reply, "your") || !!missedBy(fen, playedSan, best, reply, "you") ||
    !!pointOf(fen, playedSan, best, reply, "your")?.missed; }
  catch { return false; }
}

/** A mistake without a simple reason on the board is no lesson for a beginner. It is one for a strong player when the game
 * was still open and the move changed it: then both lines are played out. */
export const teaches = (hard: boolean, before: number, drop: number, level: Level) => !hard || level > 1 && before >= 30 && drop >= 12;

/** One look is enough: a piece that could simply be taken, now by them or before by you, or a checkmate on the board. */
export function isPlain({ fen, playedSan, evidence }: Pick<MomentRecord, "fen" | "playedSan" | "evidence">) {
  const reply = evidence.punishLine.map(step => step.san), best = evidence.bestLine.map(step => step.san);
  if (reply[0]?.endsWith("#") || best[0]?.endsWith("#")) return true;
  try {
    const cost = costOf(fen, playedSan, reply, "your"), missed = missedBy(fen, playedSan, best, reply, "you");
    const lesson = outweighs(missed, cost) ? missed : cost;
    return !!lesson && lesson.at === 0 && !lesson.mate && (lesson.end === 0 || lesson.end === 1 && lesson.kind === "taken") && ["taken", "moved-into", "ignored"].includes(lesson.kind);
  } catch { return false; }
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
