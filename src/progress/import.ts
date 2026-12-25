import type { RawAccess } from "rivetkit/db";
import { playedKinds } from "./rating.ts";

export type ImportDiscoveryStatus = "not_started" | "discovering" | "index_error" | "empty" | "complete";

export async function getImportProgress(sql: RawAccess, input: {
  playerId: string;
  profileId: string;
  archivesFound: number | null;
  discoveryStarted: boolean;
  indexFailure: { message: string; retryAt: number | null } | null;
  backfillPending: boolean;
  autoReview: boolean;
}) {
  const [counts] = await sql.execute(
    `SELECT COUNT(*) AS found,
            COUNT(r.review_committed_at) AS reviewed,
            COUNT(CASE WHEN r.phase = 'failed' AND r.review_committed_at IS NULL THEN 1 END) AS failed
     FROM games g
     LEFT JOIN reviews r ON r.game_id = g.game_id AND r.pgn_hash = g.pgn_hash AND r.profile_id = ?
     WHERE g.provider = 'chesscom'`,
    input.profileId,
  );
  const left = await sql.execute(
    `SELECT kind.key AS kind, SUM(kind.value) AS games FROM imports, json_each(imports.left_out) kind
     WHERE imports.provider = 'chesscom' GROUP BY kind.key ORDER BY games DESC, kind.key`);
  const gamesFound = Number(counts?.found ?? 0);
  const gamesReviewed = Number(counts?.reviewed ?? 0);
  const gamesFailed = Number(counts?.failed ?? 0);
  let discoveryStatus: ImportDiscoveryStatus;
  if (input.indexFailure) discoveryStatus = "index_error";
  else if (input.backfillPending) discoveryStatus = "discovering";
  else if (input.archivesFound !== null) discoveryStatus = gamesFound === 0 ? "empty" : "complete";
  else discoveryStatus = input.discoveryStarted ? "discovering" : "not_started";

  const discoveryComplete = discoveryStatus === "empty" || discoveryStatus === "complete";
  const remaining = gamesFound - gamesReviewed - gamesFailed;
  let etaSeconds: number | null = null;
  if (discoveryComplete && remaining === 0) {
    etaSeconds = 0;
  } else if (input.autoReview && discoveryComplete && remaining > 0) {
    const [sample] = await sql.execute(
      `SELECT MIN(at) AS first, MAX(at) AS last, COUNT(*) AS samples FROM (
         SELECT r.review_committed_at AS at
         FROM reviews r JOIN games g USING (game_id, pgn_hash)
         WHERE r.profile_id = ? AND r.review_committed_at > 0 AND g.provider = 'chesscom'
         ORDER BY r.review_committed_at DESC LIMIT 20
       )`,
      input.profileId,
    );
    const durationMs = Number(sample?.last) - Number(sample?.first);
    const intervals = Number(sample?.samples) - 1;
    if (intervals > 0 && durationMs > 0) etaSeconds = Math.ceil(remaining * durationMs / intervals / 1_000);
  }
  return {
    playerId: input.playerId,
    gamesFound,
    gamesReviewed,
    gamesFailed,
    /** The speed whose pages have something to show. */
    mostPlayed: (await playedKinds(sql))[0] ?? null,
    /** Games of other kinds of chess, which cannot be checked, and games Chess.com sent without moves. */
    leftOut: left.map(row => ({ kind: String(row.kind), games: Number(row.games) })),
    archivesFound: input.archivesFound,
    backfillPending: input.backfillPending,
    discoveryStatus,
    indexFailure: input.indexFailure,
    etaSeconds,
  };
}
