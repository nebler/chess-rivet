import { migrateDrills } from "./drills.ts";
import { migrateLines } from "./lines.ts";
import type { RawAccess } from "rivetkit/db";
import { coachResult, modeOf, type CoachResult } from "../../domain/coach.ts";

async function ensureColumn(
  sql: RawAccess,
  table: string,
  column: string,
  definition: string,
): Promise<void> {
  const cols = await sql.execute(`PRAGMA table_info(${table})`);
  const exists = cols.some((c) => String(c.name) === column);
  if (!exists) {
    await sql.execute(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

/**
 * Idempotent per-actor SQLite schema for mistakeBank[playerId].
 * Covers Step 1 (imports, games, schedule config, timeline) and
 * Step 3 (resumable reviews, evaluations, moments).
 */
export async function migrateBankSchema(sql: RawAccess): Promise<void> {
  await migrateDrills(sql);
  await migrateLines(sql);
  await sql.execute(`CREATE TABLE IF NOT EXISTS coach_results (
    lesson TEXT PRIMARY KEY, completed_at INTEGER NOT NULL, result TEXT NOT NULL
  )`);
  await sql.execute(`CREATE TABLE IF NOT EXISTS coach_attempts (
    lesson TEXT NOT NULL, completed_at INTEGER NOT NULL, result TEXT NOT NULL,
    PRIMARY KEY (lesson, completed_at)
  )`);
  // The mode decides which rows are kept as the first test, the first study and the latest answer.
  await ensureColumn(sql, "coach_attempts", "mode", "TEXT NOT NULL DEFAULT 'test'");
  await sql.execute(`INSERT OR IGNORE INTO coach_attempts(lesson, completed_at, result)
    SELECT lesson, completed_at, result FROM coach_results`);
  // Older walkthroughs were saved as reveals with no mode. Read them as studies, not tests.
  const legacy = await sql.execute(`SELECT lesson, completed_at, result FROM coach_attempts
    WHERE mode = 'test' AND lesson LIKE 'spot:%' AND result NOT LIKE '%"mode"%' AND result LIKE '%"revealed":true%'`);
  for (const row of legacy) {
    let parsed: CoachResult | null = null;
    try {
      parsed = coachResult(JSON.parse(String(row.result)));
    } catch {}
    if (parsed && modeOf(parsed) === "study")
      await sql.execute(`UPDATE coach_attempts SET mode = 'study' WHERE lesson = ? AND completed_at = ?`,
        row.lesson, row.completed_at);
  }
  await sql.execute(`
    CREATE TABLE IF NOT EXISTS bank_config (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      provider TEXT NOT NULL,
      account TEXT NOT NULL,
      poll_interval_ms INTEGER NOT NULL,
      poll_generation INTEGER NOT NULL DEFAULT 0,
      config_generation INTEGER NOT NULL DEFAULT 0,
      poll_fence INTEGER NOT NULL DEFAULT 0,
      poll_lease_until INTEGER NOT NULL DEFAULT 0,
      index_failures INTEGER NOT NULL DEFAULT 0,
      index_next_poll_at INTEGER NOT NULL DEFAULT 0,
      index_last_error TEXT,
      last_poll_at INTEGER,
      next_poll_at INTEGER,
      profile_id TEXT NOT NULL,
      auto_review INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL
    )
  `);

  await ensureColumn(sql, "bank_config", "config_generation", "INTEGER NOT NULL DEFAULT 0");
  await ensureColumn(sql, "bank_config", "poll_fence", "INTEGER NOT NULL DEFAULT 0");
  await ensureColumn(sql, "bank_config", "poll_lease_until", "INTEGER NOT NULL DEFAULT 0");
  await ensureColumn(sql, "bank_config", "index_failures", "INTEGER NOT NULL DEFAULT 0");
  await ensureColumn(sql, "bank_config", "index_next_poll_at", "INTEGER NOT NULL DEFAULT 0");
  await ensureColumn(sql, "bank_config", "index_last_error", "TEXT");
  await ensureColumn(sql, "bank_config", "archive_months", "INTEGER");
  await ensureColumn(sql, "bank_config", "discovery_started", "INTEGER NOT NULL DEFAULT 0");
  await ensureColumn(sql, "bank_config", "backfill_pending", "INTEGER NOT NULL DEFAULT 0");
  // When a page last asked for something. A player who stays away is not asked about on Chess.com every few minutes.
  await ensureColumn(sql, "bank_config", "used_at", "INTEGER");

  await sql.execute(`
    CREATE TABLE IF NOT EXISTS imports (
      provider TEXT NOT NULL,
      account TEXT NOT NULL,
      month TEXT NOT NULL,
      etag TEXT,
      last_modified TEXT,
      next_poll_at INTEGER NOT NULL,
      last_poll_at INTEGER,
      failures INTEGER NOT NULL DEFAULT 0,
      last_error TEXT,
      PRIMARY KEY (provider, account, month)
    )
  `);

  await sql.execute(`
    CREATE TABLE IF NOT EXISTS games (
      game_id TEXT PRIMARY KEY,
      provider TEXT NOT NULL,
      external_id TEXT NOT NULL,
      pgn_hash TEXT NOT NULL,
      pgn TEXT NOT NULL,
      played_at INTEGER NOT NULL,
      color TEXT NOT NULL,
      result TEXT NOT NULL,
      termination TEXT NOT NULL,
      rated INTEGER NOT NULL,
      time_control TEXT NOT NULL,
      time_class TEXT,
      my_rating INTEGER NOT NULL,
      opponent_rating INTEGER NOT NULL,
      opponent TEXT NOT NULL,
      opening TEXT NOT NULL,
      url TEXT NOT NULL,
      imported_at INTEGER NOT NULL,
      UNIQUE (provider, external_id)
    )
  `);

  await ensureColumn(sql, "games", "nemesis_commit", "TEXT");
  // How many games of a month are not in `games`, by the name of their rules, as JSON. Empty until the month is read again.
  await ensureColumn(sql, "imports", "left_out", "TEXT");

  await sql.execute(`
    CREATE INDEX IF NOT EXISTS idx_games_played
    ON games (played_at DESC, game_id DESC)
  `);

  await sql.execute(`CREATE INDEX IF NOT EXISTS idx_games_rated
    ON games (played_at DESC, game_id DESC) WHERE rated = 1`);
  await sql.execute(`CREATE INDEX IF NOT EXISTS idx_games_rated_rapid
    ON games (played_at DESC, game_id DESC) WHERE rated = 1 AND time_class = 'rapid'`);
  await sql.execute(`CREATE INDEX IF NOT EXISTS idx_games_rematch
    ON games (played_at DESC, game_id DESC) WHERE provider = 'rematch'`);

  await sql.execute(`
    CREATE TABLE IF NOT EXISTS reviews (
      game_id TEXT NOT NULL,
      pgn_hash TEXT NOT NULL,
      profile_id TEXT NOT NULL,
      profile_fingerprint TEXT,
      phase TEXT NOT NULL,
      cursor INTEGER NOT NULL DEFAULT 0,
      total_steps INTEGER NOT NULL DEFAULT 0,
      lease_until INTEGER NOT NULL DEFAULT 0,
      fence INTEGER NOT NULL DEFAULT 0,
      retry_at INTEGER NOT NULL DEFAULT 0,
      attempts INTEGER NOT NULL DEFAULT 0,
      error TEXT,
      completed_at INTEGER,
      nemesis_commit_hash TEXT,
      PRIMARY KEY (game_id, pgn_hash, profile_id)
    )
  `);

  await ensureColumn(sql, "reviews", "profile_fingerprint", "TEXT");
  await ensureColumn(sql, "reviews", "engine_retries", "INTEGER NOT NULL DEFAULT 0");
  await ensureColumn(sql, "reviews", "scan_version", "INTEGER NOT NULL DEFAULT 1");
  await ensureColumn(sql, "reviews", "confirmation_profile", "TEXT");
  await ensureColumn(sql, "reviews", "confirmation_yields", "INTEGER NOT NULL DEFAULT 0");
  await ensureColumn(sql, "reviews", "confirmation_exact_json", "TEXT");
  await ensureColumn(sql, "reviews", "review_committed_at", "INTEGER");
  await ensureColumn(sql, "reviews", "insights_json", "TEXT");
  await ensureColumn(sql, "reviews", "insights_version", "INTEGER NOT NULL DEFAULT 0");
  await sql.execute(`UPDATE reviews SET insights_version = 1 WHERE insights_version = 0 AND insights_json IS NOT NULL`);
  await sql.execute(`CREATE INDEX IF NOT EXISTS idx_review_commit_time
    ON reviews (profile_id, review_committed_at DESC) WHERE review_committed_at IS NOT NULL`);

  await sql.execute(`
    CREATE INDEX IF NOT EXISTS idx_reviews_work
    ON reviews (phase, retry_at, lease_until)
  `);

  // The sort key is present only for the current PGN revision.
  await ensureColumn(sql, "reviews", "game_played_at", "INTEGER");
  await sql.execute(`CREATE TRIGGER IF NOT EXISTS reviews_set_game_played_at AFTER INSERT ON reviews
    BEGIN
      UPDATE reviews SET game_played_at = (
        SELECT played_at FROM games WHERE game_id = new.game_id AND pgn_hash = new.pgn_hash
      ) WHERE game_id = new.game_id AND pgn_hash = new.pgn_hash AND profile_id = new.profile_id;
    END`);
  await sql.execute(`CREATE TRIGGER IF NOT EXISTS games_update_review_played_at
    AFTER UPDATE OF pgn_hash, played_at ON games
    BEGIN
      UPDATE reviews SET game_played_at = CASE WHEN pgn_hash = new.pgn_hash THEN new.played_at END
      WHERE game_id = new.game_id;
    END`);
  await sql.execute(`UPDATE reviews SET game_played_at = g.played_at FROM games g
    WHERE reviews.game_id = g.game_id AND reviews.pgn_hash = g.pgn_hash AND reviews.game_played_at IS NULL`);
  await sql.execute(`CREATE INDEX IF NOT EXISTS idx_review_claim
    ON reviews (profile_id, phase, game_played_at DESC, game_id DESC)
    WHERE game_played_at IS NOT NULL AND phase IN ('queued', 'scanning', 'nemesis_pending')`);
  await sql.execute(`CREATE INDEX IF NOT EXISTS idx_review_due_at
    ON reviews (profile_id, phase, MAX(lease_until, retry_at))
    WHERE game_played_at IS NOT NULL AND phase IN ('queued', 'scanning', 'nemesis_pending')`);
  await sql.execute(`CREATE INDEX IF NOT EXISTS idx_review_scan_slots
    ON reviews (profile_id, lease_until DESC) WHERE game_played_at IS NOT NULL AND phase = 'scanning'`);
  await sql.execute(`CREATE INDEX IF NOT EXISTS idx_games_chesscom_played
    ON games (played_at DESC, game_id DESC) WHERE provider = 'chesscom'`);

  await sql.execute(`
    CREATE TABLE IF NOT EXISTS evaluations (
      game_id TEXT NOT NULL,
      pgn_hash TEXT NOT NULL,
      profile_id TEXT NOT NULL,
      step_key TEXT NOT NULL,
      fen TEXT NOT NULL,
      cp INTEGER NOT NULL,
      mate INTEGER NOT NULL,
      mate_in INTEGER,
      pv TEXT NOT NULL,
      nodes INTEGER,
      evaluated_at INTEGER NOT NULL,
      PRIMARY KEY (game_id, pgn_hash, profile_id, step_key)
    )
  `);

  await sql.execute(`
    CREATE TABLE IF NOT EXISTS moments (
      moment_id TEXT NOT NULL,
      revision_id TEXT NOT NULL,
      game_id TEXT NOT NULL,
      pgn_hash TEXT NOT NULL,
      profile_id TEXT NOT NULL,
      ply INTEGER NOT NULL,
      move_number INTEGER NOT NULL,
      kind TEXT NOT NULL,
      tags TEXT NOT NULL,
      pattern_key TEXT NOT NULL,
      before_win INTEGER NOT NULL,
      after_win INTEGER NOT NULL,
      drop_points INTEGER NOT NULL,
      fen TEXT NOT NULL,
      played_uci TEXT NOT NULL,
      played_san TEXT NOT NULL,
      best_uci TEXT,
      best_san TEXT,
      evidence_json TEXT NOT NULL,
      PRIMARY KEY (moment_id, revision_id)
    )
  `);

  await ensureColumn(sql, "moments", "motif", "TEXT");
  await ensureColumn(sql, "moments", "side", "TEXT");
  await ensureColumn(sql, "moments", "phase", "TEXT");

  await sql.execute(`
    CREATE INDEX IF NOT EXISTS idx_moments_game
    ON moments (game_id, revision_id, ply)
  `);

  await sql.execute(`
    CREATE TABLE IF NOT EXISTS timeline (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      game_id TEXT,
      step TEXT NOT NULL,
      at INTEGER NOT NULL,
      ref TEXT,
      detail TEXT
    )
  `);

  await sql.execute(`
    CREATE INDEX IF NOT EXISTS idx_timeline_recent
    ON timeline (at DESC, id DESC)
  `);

  await sql.execute(`
    CREATE INDEX IF NOT EXISTS idx_timeline_game
    ON timeline (game_id, at ASC, id ASC)
  `);

  // The timeline also covers failed and superseded reviews with zero moments.
  await sql.execute(`
    UPDATE reviews
    SET review_committed_at = (
      SELECT MIN(t.at) FROM timeline t
      WHERE t.game_id = reviews.game_id AND t.step = 'reviewCommitted'
        AND t.ref = reviews.pgn_hash || ':' || reviews.profile_id
    )
    WHERE review_committed_at IS NULL AND phase != 'queued' AND phase != 'scanning'
  `);
  await sql.execute(`
    UPDATE reviews
    SET review_committed_at = COALESCE(completed_at, 0)
    WHERE review_committed_at IS NULL AND phase IN ('nemesis_pending', 'completed')
  `);

  // Restore reviews that exhausted the old retry budget on transient engine errors.
  await sql.execute(`
    UPDATE reviews
    SET phase = CASE WHEN review_committed_at IS NULL THEN 'queued' ELSE 'nemesis_pending' END,
        retry_at = MAX(retry_at, unixepoch() * 1000 + 5000), attempts = 0, engine_retries = 1, lease_until = 0
    WHERE phase = 'failed' AND (
      error = 'Engine request timed out in queue'
      OR error = 'Engine evaluation deadline exceeded'
      OR error LIKE 'Engine lane "%" is busy%'
      OR error LIKE 'Stockfish exited unexpectedly%'
    )
  `);
}
