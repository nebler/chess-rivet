import type { RawAccess } from "rivetkit/db";

export async function getImportProgress(sql: RawAccess, input: {
  playerId: string;
  profileId: string;
  archivesFound: number | null;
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
  const gamesFound = Number(counts?.found ?? 0);
  const gamesReviewed = Number(counts?.reviewed ?? 0);
  const gamesFailed = Number(counts?.failed ?? 0);
  const remaining = gamesFound - gamesReviewed - gamesFailed;
  let etaSeconds: number | null = null;
  if (input.archivesFound !== null && !input.backfillPending && remaining === 0) {
    etaSeconds = 0;
  } else if (input.autoReview && !input.backfillPending && remaining > 0) {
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
    archivesFound: input.archivesFound,
    backfillPending: input.backfillPending,
    etaSeconds,
  };
}
