import { coachRecalls } from "../actors/bank/recalls.ts";
import { evidence } from "./evidence.ts";
import type { RawAccess } from "rivetkit/db";
import { cleanAttempt, practiceHistory, practiceIndex, practiceQueue, readyPositions, type PracticeCache, type PracticeIndex } from "../actors/bank/practice.ts";
import { MOMENT_MOTIFS, type MomentKind, type MomentMotif, type TimeClass } from "../domain/types.ts";

export const DEFAULT_PROGRESS_GAMES = 30;
export const MAX_PROGRESS_GAMES = 500;
export const DEFAULT_PROGRESS_WEEKS = 12;
export const MAX_PROGRESS_WEEKS = 104;

/** How far back the rating line on Progress goes. */
const RATING_GAMES = 30;

export interface ProgressCounts {
  gamesReviewed: number;
  moments: number;
  byKind: Partial<Record<MomentKind, number>>;
  byMotif: Partial<Record<MomentMotif, number>>;
}

export type ProgressSelection = TimeClass | "rematch";

export interface ThemeRecurrence {
  theme: string;
  startedAt: number;
  gamesPerSide: number;
  beforeAffected: number;
  afterAffected: number;
  availableBefore: number;
  availableAfter: number;
}

export interface PlayerProgress {
  recurrence?: ThemeRecurrence[];
  evidence?: ReturnType<typeof evidence>;
  /** Your rating after each of the latest rated games of this kind, oldest first. */
  ratings?: number[];
  previous?: ProgressCounts;
  practiceTargets?: Record<string, string>;
  practicePending?: boolean;
  ownPractice?: ReturnType<typeof practiceQueue>;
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
  bank: object = sql,
  practiceCache?: PracticeCache,
  prepared?: PracticeIndex,
): Promise<PlayerProgress> {
  const { playerId, profileId, games, weeks, now } = input;
  const selection = input.selection ?? null;
  const filter = `(? IS NULL OR (? = 'rematch' AND g.provider = 'rematch')
    OR (g.provider = 'chesscom' AND g.rated = 1 AND g.time_class = ?))`;
  const nowSeconds = Math.floor(now / 1000);
  const positions = prepared ?? await practiceIndex(sql, bank, playerId, profileId, practiceCache);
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

    const history = positions && await practiceHistory(tx);
    const ownPractice = positions && practiceQueue(positions, history!, now);
    // The next board of each theme that practice would give now. Never one that was just solved.
    const times = new Map(positions?.reviewed.map(g => [g.gameId, g.time]));
    const targets = new Map<string, string>();
    if (selection && positions) for (const { item } of readyPositions(positions.positions, history!, now)) {
      if (times.get(item.gameId) !== selection) continue;
      for (const theme of item.focus.themes) if (!targets.has(theme)) targets.set(theme, item.momentId);
    }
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
    const scores = await tx.execute(
      `WITH results AS (
        SELECT a.id AS attempt_id, a.committed_at, m.profile_id, coalesce(tag.value, 'untagged') AS theme,
          (${cleanAttempt}) AS clean
        FROM drill_attempts a
        JOIN drill_assignments d ON d.id = a.assignment_id
        JOIN moments m USING (moment_id, revision_id)
        LEFT JOIN json_each(m.motif) tag
        WHERE json_extract(a.receipt, '$.status') = 'graded'
        ${resultsTable ? `AND NOT EXISTS (SELECT 1 FROM puzzle_results p WHERE p.attempt_id = a.id)
          UNION ALL
          SELECT attempt_id, committed_at, profile_id, theme, clean FROM puzzle_results` : ""}
      )
      SELECT theme, json_group_array(DISTINCT committed_at) FILTER (WHERE profile_id = ? AND committed_at > 0) AS dates,
        count(DISTINCT attempt_id) AS attempts,
        count(DISTINCT CASE WHEN clean THEN attempt_id END) AS clean
      FROM results GROUP BY theme ORDER BY theme`, profileId,
    );

    const practice = scores.map(row => ({ theme: String(row.theme), attempts: Number(row.attempts),
      clean: Number(row.clean), dates: JSON.parse(String(row.dates)) as number[] }));
    for (const r of await coachRecalls(tx)) {
      let row = practice.find(item => item.theme === r.theme);
      if (!row) {
        row = { theme: r.theme, attempts: 0, clean: 0, dates: [] };
        practice.push(row);
      }
      row.attempts++;
      row.clean += Number(r.clean);
      row.dates.push(r.at);
    }

    // Pair the nearest games around the practice with the most balanced
    // sample, preferring the newest in a tie. A very early first attempt
    // can otherwise permanently limit all later comparisons.
    // played_at is in seconds, so the boundary second is ambiguous. Import
    // and review times can be much later than the actual game.
    // Catalog tags such as "advantage" have no corresponding review
    // classifier. They cannot meaningfully be reported as zero recurrence.
    const trained = practice.filter(row => row.dates.length > 0 && MOMENT_MOTIFS.some(name => name === row.theme));
    const rated = selection && selection !== "rematch";
    const played = rated && trained.length ? await tx.execute(
      `SELECT g.played_at, json_group_array(DISTINCT tag.value) FILTER (WHERE tag.value IS NOT NULL) AS themes
       FROM games g JOIN reviews r USING (game_id, pgn_hash)
       LEFT JOIN moments m USING (game_id, pgn_hash, profile_id)
       LEFT JOIN json_each(m.motif) tag ON true
       WHERE r.profile_id = ? AND r.review_committed_at IS NOT NULL AND ${filter}
       GROUP BY g.game_id, g.pgn_hash ORDER BY g.played_at, g.game_id`,
      profileId, selection, selection, selection,
    ) : [];
    const reviewed = played.map(row => ({ at: Number(row.played_at), themes: JSON.parse(String(row.themes)) as string[] }));
    const recurrence = rated ? trained.map(row => {
      const theme = String(row.theme);
      let startedAt = Math.min(...row.dates);
      let bestSize = 0;
      for (const date of row.dates) {
        const second = Math.floor(date / 1000);
        const size = Math.min(games, reviewed.filter(g => g.at < second).length, reviewed.filter(g => g.at > second).length);
        if (size > bestSize || (size > 0 && size === bestSize && date > startedAt)) {
          bestSize = size;
          startedAt = date;
        }
      }
      const second = Math.floor(startedAt / 1000);
      const before = reviewed.filter(g => g.at < second);
      const after = reviewed.filter(g => g.at > second);
      const n = Math.min(before.length, after.length, games);
      return {
        theme, startedAt, gamesPerSide: n, availableBefore: before.length, availableAfter: after.length,
        beforeAffected: before.slice(before.length - n).filter(g => g.themes.includes(theme)).length,
        afterAffected: after.slice(0, n).filter(g => g.themes.includes(theme)).length,
      };
    }).sort((a, b) => b.gamesPerSide - a.gamesPerSide || b.startedAt - a.startedAt) : undefined;

    const ratings = rated ? await tx.execute(
      `SELECT g.my_rating AS rating FROM games g WHERE ${filter} AND g.my_rating > 0
       ORDER BY g.played_at DESC, g.game_id DESC LIMIT ?`, selection, selection, selection, RATING_GAMES,
    ) : [];

    return {
      ...(rated && { ratings: ratings.map(row => Number(row.rating)).reverse() }),
      ...(ownPractice ? { ownPractice } : { practicePending: true }),
      ...(recurrence && { recurrence }),
      ...(rated && positions && { evidence: evidence(positions.reviewed.filter(g => g.scanned && g.time === selection),
        trained.map(r => ({ theme: r.theme, startedAt: Math.min(...r.dates) })), games) }),
      ...(selection && { previous, practiceTargets: Object.fromEntries(targets) }),
      playerId, profileId, totals, lastGames, weekly: [...byWeek.values()],
      practiceByTheme: practice.map((row) => ({
        theme: String(row.theme), attempts: Number(row.attempts), clean: Number(row.clean),
      })),
    };
  });
}
