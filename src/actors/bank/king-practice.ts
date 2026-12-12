import { Chess } from "chess.js";
import type { RawAccess } from "rivetkit/db";
import type { KingPosition } from "../../domain/king-practice.ts";

type Sql = Pick<RawAccess, "execute">;
export type KingGame = Pick<KingPosition, "gameId" | "playedAt" | "color" | "opponent"> & { pgn: string };

async function firstLesson(sql: Sql, profileId: string, now: number) {
  // Consumed assignments expire after 30 minutes. Daily items keep the exact
  // revision. For older standalone drills require a unique match to BOTH
  // the actual move and the mating line recorded in the graded receipt.
  const rows = await sql.execute(`
    WITH grades AS MATERIALIZED (
      SELECT a.id, a.committed_at,
        coalesce(d.moment_id, json_extract(i.position, '$.momentId')) AS moment_id,
        coalesce(d.revision_id, json_extract(i.position, '$.revisionId')) AS revision_id,
        json_extract(a.receipt, '$.bestLine[0].uci') AS mate,
        json_extract(a.receipt, '$.bestLine[0].fen') AS finish,
        json_extract(a.receipt, '$.punishLine[0].uci') AS played
      FROM drill_attempts a
      LEFT JOIN drill_assignments d ON d.id = a.assignment_id
      LEFT JOIN puzzle_daily_items i ON i.assignment_id = a.assignment_id AND i.source = 'own'
      WHERE a.committed_at BETWEEN 1 AND ? AND json_extract(a.receipt, '$.status') = 'graded'
        AND coalesce(json_extract(a.receipt, '$.bestLine[0].san'), '#') LIKE '%#'
        AND (d.id IS NOT NULL OR i.id IS NOT NULL OR ? IN (
          SELECT p.profile_id FROM puzzle_results p WHERE p.attempt_id = a.id
        ))
      ORDER BY a.committed_at, a.id LIMIT 64
    ), sources AS (
      SELECT a.id, a.committed_at, m.moment_id, m.revision_id
      FROM grades a JOIN moments m USING (moment_id, revision_id)
      WHERE m.profile_id = ? AND m.best_san LIKE '%#'
      UNION ALL
      SELECT a.id, a.committed_at, m.moment_id, m.revision_id
      FROM grades a JOIN moments m ON m.best_uci = a.mate AND m.played_uci = a.played
        AND json_extract(m.evidence_json, '$.bestLine[0].fen') = a.finish
      WHERE a.moment_id IS NULL AND m.profile_id = ? AND m.best_san LIKE '%#'
        AND EXISTS (SELECT 1 FROM grades WHERE moment_id IS NULL)
      GROUP BY a.id HAVING count(*) = 1
    )
    SELECT s.committed_at, m.fen, m.ply, m.best_uci, m.played_uci,
      g.game_id, g.color, g.opponent, g.played_at
    FROM sources s JOIN moments m USING (moment_id, revision_id)
    JOIN games g USING (game_id, pgn_hash)
    WHERE g.color IN ('white', 'black') AND g.played_at > 0 AND g.played_at < CAST(s.committed_at / 1000 AS INTEGER)
    ORDER BY s.committed_at, s.id LIMIT 8`, now, profileId, profileId, profileId);
  for (const row of rows) {
    const lesson: KingPosition = {
      gameId: String(row.game_id), playedAt: Number(row.played_at), opponent: String(row.opponent),
      color: row.color === "black" ? "black" : "white", ply: Number(row.ply),
      fen: String(row.fen), mate: String(row.best_uci), played: String(row.played_uci),
    };
    try {
      const board = new Chess(lesson.fen);
      if (board.turn() !== lesson.color[0]) continue;
      if (board.move(lesson.mate).lan !== lesson.mate || !board.isCheckmate()) continue;
      board.undo();
      if (board.move(lesson.played).lan !== lesson.played || board.isCheckmate()) continue;
      return { lesson, second: Math.floor(Number(row.committed_at) / 1000) };
    } catch {
      // Ignore damaged legacy positions rather than inventing a lesson.
    }
  }
  return null;
}

export async function kingPracticeSource(sql: Sql, profileId: string, now: number) {
  const practice = await firstLesson(sql, profileId, now);
  if (!practice) return null;
  // Seek from the boundary using idx_games_rated. Leave room for records
  // rejected during replay, and cap actor responses even with annotated PGNs.
  async function games(second: number, after: boolean): Promise<KingGame[]> {
    const order = after ? "ASC" : "DESC";
    const rows = await sql.execute(`
      SELECT g.game_id, g.color, g.opponent, g.played_at, g.pgn
      FROM games g INDEXED BY idx_games_rated JOIN reviews r USING (game_id, pgn_hash)
      WHERE g.rated = 1 AND g.provider = 'chesscom' AND g.time_class = 'blitz'
        AND g.color IN ('white', 'black') AND g.played_at BETWEEN ? AND ?
        AND r.profile_id = ? AND r.review_committed_at IS NOT NULL
        AND length(CAST(g.pgn AS BLOB)) BETWEEN 1 AND 8192
      ORDER BY g.played_at ${order}, g.game_id ${order} LIMIT 24`,
      after ? second + 1 : 1, after ? Math.floor(now / 1000) : second - 1, profileId);
    return rows.map(row => ({
      gameId: String(row.game_id), opponent: String(row.opponent), playedAt: Number(row.played_at),
      color: row.color === "black" ? "black" : "white", pgn: String(row.pgn),
    }));
  }
  return { ...practice, before: await games(practice.second, false), after: await games(practice.second, true) };
}

export type KingSource = Awaited<ReturnType<typeof kingPracticeSource>>;
