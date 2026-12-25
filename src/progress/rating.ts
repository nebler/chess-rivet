import type { RawAccess } from "rivetkit/db";
import type { TimeClass } from "../domain/types.ts";

/** What somebody plays now, not what they played three years ago. */
const RECENT = 100;

/** The kinds of rated Chess.com games of this player, the one played most of late first. */
export async function playedKinds(sql: RawAccess): Promise<TimeClass[]> {
  const rows = await sql.execute(`SELECT time_class AS kind, SUM(place <= ${RECENT}) AS recent, COUNT(*) AS games, MAX(played_at) AS last FROM (
      SELECT time_class, played_at, ROW_NUMBER() OVER (ORDER BY played_at DESC, game_id DESC) AS place
      FROM games WHERE provider='chesscom' AND rated=1 AND time_class IS NOT NULL
    ) GROUP BY time_class ORDER BY recent DESC, games DESC, last DESC`);
  return rows.map(row => String(row.kind) as TimeClass);
}

/**
 * The rating after the latest rated Chess.com game of this kind. Without one of this kind, or without a kind,
 * of the kind played most of late: a 900 bullet player can be a 2050 in daily games, and the last game
 * played must not decide which of the two practice is made for. Null before the first rated game.
 */
export async function playerRating(sql: RawAccess, selection?: string | null): Promise<number | null> {
  for (const kind of new Set([...selection ? [selection] : [], ...await playedKinds(sql)])) {
    const [row] = await sql.execute(`SELECT my_rating FROM games WHERE provider='chesscom' AND rated=1 AND my_rating > 0
      AND time_class=? ORDER BY played_at DESC, game_id DESC LIMIT 1`, kind);
    if (row) return Number(row.my_rating);
  }
  return null;
}
