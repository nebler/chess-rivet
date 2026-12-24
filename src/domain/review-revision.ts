import { createHash } from "node:crypto";
import type { MomentRecord, PositionEvaluation, ReviewRecord } from "./types.ts";

type Scan = Readonly<Record<string, { readonly fen: string; readonly eval: PositionEvaluation }>>;

/**
 * The bank review a result was built from: the PGN, the profile and its fingerprint, and the fence.
 * This is the part the game list can report. It names a review, not the scores inside it.
 */
export function reviewRevision(pgnHash: string, record: Pick<ReviewRecord, "profileId" | "profileFingerprint" | "fence">) {
  return [pgnHash, record.profileId, record.profileFingerprint, record.fence].join(":");
}

/**
 * A hash of everything the sheet reads: every scanned position's score and line, and every lesson.
 * A review can be rescored without a new fence (a repaired scan, a restored database). The scores
 * then differ while `reviewRevision` does not, so the hash is the last part of every revision and
 * with it of every cache key: a result saved for the old scores is never read for the new ones.
 */
export function scoresHash(scan: Scan | undefined, moments: readonly MomentRecord[]) {
  const positions = Object.entries(scan ?? {}).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([key, { fen, eval: e }]) => [key, fen, e.cp, e.mate, e.mateIn ?? null, e.pv]);
  const lessons = [...moments].sort((a, b) => a.ply - b.ply || (a.momentId < b.momentId ? -1 : 1))
    .map(m => [m.ply, m.fen, m.playedUci, m.kind, m.beforeWin, m.afterWin, m.bestUci, m.evidence]);
  return createHash("sha256").update(JSON.stringify([positions, lessons])).digest("hex").slice(0, 16);
}

/** The revision without its scores hash: what `reviewRevision` returned, and what the game list reports. */
export function listedPart(revision: string) {
  return revision.slice(0, revision.lastIndexOf(":"));
}
