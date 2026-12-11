import type { RawAccess } from "rivetkit/db";
import { eligible } from "../puzzles/eligible-sql.ts";
import type { MomentKind, MomentMotif, TimeClass } from "../domain/types.ts";

export const DEFAULT_PROGRESS_GAMES = 30;
export const MAX_PROGRESS_GAMES = 500;
export const DEFAULT_PROGRESS_WEEKS = 12;
export const MAX_PROGRESS_WEEKS = 104;

export interface ProgressCounts {
  gamesReviewed: number;
  moments: number;
  byKind: Partial<Record<MomentKind, number>>;
  byMotif: Partial<Record<MomentMotif, number>>;
}

export type ProgressSelection = TimeClass | "rematch";

export interface PlayerProgress {
  previous?: ProgressCounts;
  practiceTargets?: Record<string, string>;
  playerId: string;
  profileId: string;
  totals: ProgressCounts;
  weekly: Array<ProgressCounts & { weekStart: string }>;
  lastGames: ProgressCounts & { limit: number };
  practiceByTheme: Array<{ theme: string; attempts: number; clean: number }>;
}

function emptyCounts(): ProgressCounts {
  return {
    gamesReviewed: 0,
    moments: 0,
    byKind: { "missed-threat": 0, "thrown-win": 0, blunder: 0 },
    byMotif: {},
  };
}

export async function getPlayerProgress(
  sql: RawAccess,
  input: { playerId: string; profileId: string; games: number; weeks: number; now: number; selection?: ProgressSelection },
): Promise<PlayerProgress> {
  const { playerId, profileId, games, weeks, now } = input;
  const selection = input.selection ?? null;
  const filter = `(? IS NULL OR (? = 'rematch' AND g.provider = 'rematch')
    OR (g.provider = 'chesscom' AND g.rated = 1 AND g.time_class = ?))`;
  const nowSeconds = Math.floor(now / 1000);
  return sql.transaction(async (tx) => {
    const rows = await tx.execute(
      `WITH reviewed AS (
        SELECT g.game_id, g.pgn_hash, g.played_at,
          date(g.played_at, 'unixepoch', 'weekday 0', '-6 days') AS week_start
        FROM games g JOIN reviews r USING (game_id, pgn_hash)
        WHERE r.profile_id = ? AND r.review_committed_at IS NOT NULL AND ${filter}
      ),
      recent AS (
        SELECT game_id, pgn_hash FROM reviewed ORDER BY played_at DESC, game_id DESC LIMIT ?
      ),
      prior AS (
        SELECT game_id, pgn_hash FROM reviewed ORDER BY played_at DESC, game_id DESC LIMIT ? OFFSET ?
      ),
      buckets AS (
        SELECT game_id, pgn_hash, 'total' AS bucket FROM reviewed
        UNION ALL
        SELECT game_id, pgn_hash, 'recent' FROM recent
        UNION ALL
        SELECT game_id, pgn_hash, 'previous' FROM prior
        UNION ALL
        SELECT game_id, pgn_hash, week_start FROM reviewed
        WHERE week_start BETWEEN
          date(?, 'unixepoch', 'weekday 0', '-6 days', printf('-%d days', (? - 1) * 7))
          AND date(?, 'unixepoch', 'weekday 0', '-6 days')
      ),
      bucket_moments AS (
        SELECT b.bucket, m.moment_id, m.revision_id, m.kind, m.motif
        FROM buckets b JOIN moments m USING (game_id, pgn_hash)
        WHERE m.profile_id = ?
      )
      SELECT bucket, 'games' AS metric, '' AS label, count(*) AS amount
      FROM buckets GROUP BY bucket
      UNION ALL
      SELECT bucket, 'kind', kind, count(*) FROM bucket_moments GROUP BY bucket, kind
      UNION ALL
      SELECT bucket, 'motif', motif, count(*) FROM (
        SELECT DISTINCT bucket, moment_id, revision_id, tag.value AS motif
        FROM bucket_moments, json_each(bucket_moments.motif) tag
      ) GROUP BY bucket, motif
      ORDER BY bucket, metric, label`,
      profileId, selection, selection, selection, games, selection ? games : 0, games, nowSeconds, weeks, nowSeconds, profileId,
    );

    const targets = selection ? await tx.execute(
      `WITH ranked AS (
        SELECT tag.value AS theme, m.moment_id,
          row_number() OVER (PARTITION BY tag.value ORDER BY g.played_at DESC, m.drop_points DESC, m.moment_id) AS rank
        FROM games g JOIN reviews r USING (game_id, pgn_hash)
        JOIN moments m USING (game_id, pgn_hash, profile_id), json_each(m.motif) tag
        WHERE r.profile_id = ? AND r.review_committed_at IS NOT NULL AND ${filter} AND ${eligible}
      ) SELECT theme, moment_id FROM ranked WHERE rank = 1`,
      profileId, selection, selection, selection,
    ) : [];
    const previous = emptyCounts();
    const totals = emptyCounts();
    const lastGames = { ...emptyCounts(), limit: games };
    const byWeek = new Map<string, ProgressCounts & { weekStart: string }>();
    for (const row of rows) {
      const bucket = String(row.bucket);
      let counts = bucket === "total" ? totals : bucket === "recent" ? lastGames : bucket === "previous" ? previous : byWeek.get(bucket);
      if (!counts) {
        const week = { ...emptyCounts(), weekStart: bucket };
        byWeek.set(bucket, week);
        counts = week;
      }
      const amount = Number(row.amount);
      switch (row.metric) {
        case "games":
          counts.gamesReviewed = amount;
          break;
        case "kind":
          counts.byKind[row.label as MomentKind] = amount;
          counts.moments += amount;
          break;
        case "motif":
          counts.byMotif[row.label as MomentMotif] = amount;
          break;
      }
    }

    const [resultsTable] = await tx.execute(
      "SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'puzzle_results'",
    );
    const practice = await tx.execute(
      `WITH results AS (
        SELECT a.id AS attempt_id, coalesce(tag.value, 'untagged') AS theme,
          coalesce(json_extract(a.receipt, '$.clean'),
            json_extract(a.receipt, '$.movePassed') = 1
              AND coalesce(json_extract(a.receipt, '$.squarePassed'), 1) != 0) AS clean
        FROM drill_attempts a
        JOIN drill_assignments d ON d.id = a.assignment_id
        JOIN moments m USING (moment_id, revision_id)
        LEFT JOIN json_each(m.motif) tag
        WHERE json_extract(a.receipt, '$.status') = 'graded'
        ${resultsTable ? `AND NOT EXISTS (SELECT 1 FROM puzzle_results p WHERE p.attempt_id = a.id)
          UNION ALL
          SELECT attempt_id, theme, clean FROM puzzle_results` : ""}
      )
      SELECT theme, count(DISTINCT attempt_id) AS attempts,
        count(DISTINCT CASE WHEN clean THEN attempt_id END) AS clean
      FROM results GROUP BY theme ORDER BY theme`,
    );

    return {
      ...(selection && { previous, practiceTargets: Object.fromEntries(targets.map(row => [String(row.theme), String(row.moment_id)])) }),
      playerId, profileId, totals, lastGames, weekly: [...byWeek.values()],
      practiceByTheme: practice.map((row) => ({
        theme: String(row.theme), attempts: Number(row.attempts), clean: Number(row.clean),
      })),
    };
  });
}
