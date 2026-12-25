import { publishDrill, saveConversionEntry } from "./drills.ts";
import type { RawAccess } from "rivetkit/db";
import { GAME_INSIGHTS_VERSION } from "../../review/insights.ts";
import type { ConfirmationProfile } from "../../domain/classify.ts";
import type { ConversionEntry, ExactConversionProbe } from "../../domain/classify-conversion.ts";
import { classifyIncomingGame } from "../../domain/game-identity.ts";
import {
  DEFAULT_ANALYSIS_PROFILE,
  type Color,
  type GameOutcome,
  type GameInsight,
  type GameRecord,
  type ImportCursorRecord,
  type ImportedGame,
  type MomentEvidence,
  type MomentKind,
  type MomentRecord,
  type PositionEvaluation,
  type Provider,
  type ReviewPhase,
  type ReviewRecord,
  type TimeClass,
  type TimelineRecord,
  type TimelineStep,
} from "../../domain/types.ts";
import type { MonthPollResult, MonthValidator } from "../../import/chesscom.ts";

export const DEFAULT_POLL_INTERVAL_MS = 5 * 60_000;
export const DEFAULT_IMPORT_CHUNK_SIZE = 100;
const FULL_DEPTH_GAMES = 50;

export type ExactConfirmationResults = Record<string, NonNullable<Awaited<ReturnType<ExactConversionProbe>>> | null>;

export type GameSelection = "rated-rapid" | "rated" | "rematch";

export interface BankConfig {
  readonly provider: Provider;
  readonly account: string;
  readonly pollIntervalMs: number;
  readonly pollGeneration: number;
  readonly configGeneration: number;
  readonly pollFence: number;
  readonly pollLeaseUntil: number;
  readonly indexFailures: number;
  readonly indexNextPollAt: number;
  readonly indexLastError: string | null;
  readonly archiveMonths: number | null;
  readonly discoveryStarted: boolean;
  readonly backfillPending: boolean;
  readonly lastPollAt: number | null;
  readonly nextPollAt: number | null;
  readonly profileId: string;
  readonly autoReview: boolean;
  readonly createdAt: number;
  /** When a page last asked for something. */
  readonly usedAt: number;
}

export type ClaimPollResult =
  | { readonly status: "stale_generation"; readonly config: BankConfig }
  | { readonly status: "already_in_flight"; readonly config: BankConfig }
  | {
      readonly status: "claimed";
      readonly pollFence: number;
      readonly configGeneration: number;
      readonly config: BankConfig;
    };

export interface UpsertPollInput {
  readonly provider: Provider;
  readonly account: string;
  readonly profileId: string;
  readonly now: number;
  readonly nextPollAt: number | null;
  readonly months: ReadonlyArray<MonthPollResult>;
  readonly monthNextPollAt: ReadonlyMap<string, number>;
  readonly indexError: string | null;
  readonly indexStatus?: "ok" | "rate_limited" | "error" | "backed_off";
  readonly indexNextPollAt?: number;
  readonly archiveMonths?: number;
  readonly backfillPending?: boolean;
  readonly pollFence?: number;
  readonly expectedConfigGeneration?: number;
  readonly chunkSize?: number;
  readonly onAfterImportChunk?: (info: {
    readonly month: string;
    readonly chunkIndex: number;
    readonly totalChunks: number;
    readonly gamesInChunk: number;
  }) => void | Promise<void>;
}

export interface UpsertPollOutput {
  readonly staleFence?: boolean;
  readonly imported: number;
  readonly skipped: number;
  readonly revised: number;
  readonly enqueuedReviews: number;
  readonly totalGames: number;
  readonly pollGeneration: number;
  readonly nextPollAt: number | null;
  readonly chunksCommitted?: number;
}

export interface StoredEvaluation {
  readonly stepKey: string;
  readonly fen: string;
  readonly eval: PositionEvaluation;
  readonly evaluatedAt: number;
}

/** Normalize SQLite integer values (which may be bigint in some bindings) to number. */
export function num(v: unknown, fallback = 0): number {
  if (v === null || v === undefined) return fallback;
  if (typeof v === "bigint") return Number(v);
  if (typeof v === "number") return v;
  const n = Number(v);
  return Number.isNaN(n) ? fallback : n;
}

function nullableNum(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  return num(v);
}

function str(v: unknown, fallback = ""): string {
  if (v === null || v === undefined) return fallback;
  return String(v);
}

function nullableStr(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  return String(v);
}

function mapConfig(row: Record<string, unknown>): BankConfig {
  return {
    provider: str(row.provider, "chesscom") as Provider,
    account: str(row.account),
    pollIntervalMs: num(row.poll_interval_ms, DEFAULT_POLL_INTERVAL_MS),
    pollGeneration: num(row.poll_generation, 0),
    configGeneration: num(row.config_generation, 0),
    pollFence: num(row.poll_fence, 0),
    pollLeaseUntil: num(row.poll_lease_until, 0),
    indexFailures: num(row.index_failures, 0),
    indexNextPollAt: num(row.index_next_poll_at, 0),
    indexLastError: nullableStr(row.index_last_error),
    archiveMonths: nullableNum(row.archive_months),
    discoveryStarted: num(row.discovery_started) !== 0 || row.last_poll_at != null,
    backfillPending: num(row.backfill_pending) !== 0,
    lastPollAt: nullableNum(row.last_poll_at),
    nextPollAt: nullableNum(row.next_poll_at),
    profileId: str(row.profile_id, DEFAULT_ANALYSIS_PROFILE.profileId),
    autoReview: num(row.auto_review, 1) !== 0,
    createdAt: num(row.created_at),
    usedAt: num(row.used_at, num(row.created_at)),
  };
}

function mapImportRow(row: Record<string, unknown>): ImportCursorRecord {
  return {
    provider: str(row.provider, "chesscom") as Provider,
    account: str(row.account),
    month: str(row.month),
    etag: nullableStr(row.etag),
    lastModified: nullableStr(row.last_modified),
    nextPollAt: num(row.next_poll_at),
    lastPollAt: nullableNum(row.last_poll_at),
    failures: num(row.failures, 0),
    lastError: nullableStr(row.last_error),
  };
}

function mapGameRow(row: Record<string, unknown>): GameRecord {
  return {
    gameId: str(row.game_id),
    provider: str(row.provider, "chesscom") as Provider,
    externalId: str(row.external_id),
    pgnHash: str(row.pgn_hash),
    pgn: str(row.pgn),
    playedAt: num(row.played_at),
    color: str(row.color) as Color,
    result: str(row.result) as GameOutcome,
    termination: str(row.termination),
    rated: num(row.rated, 1) !== 0,
    timeControl: str(row.time_control),
    timeClass: nullableStr(row.time_class) as TimeClass | null,
    myRating: num(row.my_rating),
    opponentRating: num(row.opponent_rating),
    opponent: str(row.opponent),
    opening: str(row.opening),
    url: str(row.url),
    ...(row.nemesis_commit != null ? { nemesisCommit: str(row.nemesis_commit) } : {}),
    importedAt: num(row.imported_at),
    reviewPhase: nullableStr(row.review_phase) as ReviewPhase | null,
    reviewRevision: nullableStr(row.review_revision),
    momentCount: num(row.moment_count, 0),
  };
}

function mapReviewRow(row: Record<string, unknown>): ReviewRecord {
  return {
    gameId: str(row.game_id),
    pgnHash: str(row.pgn_hash),
    profileId: str(row.profile_id),
    profileFingerprint: nullableStr(row.profile_fingerprint),
    phase: str(row.phase) as ReviewPhase,
    cursor: num(row.cursor, 0),
    totalSteps: num(row.total_steps, 0),
    leaseUntil: num(row.lease_until, 0),
    fence: num(row.fence, 0),
    retryAt: num(row.retry_at, 0),
    attempts: num(row.attempts, 0),
    error: nullableStr(row.error),
    completedAt: nullableNum(row.completed_at),
    nemesisCommitHash: nullableStr(row.nemesis_commit_hash),
  };
}

/** Eligibility for callers that request work across profiles. */
function buildCrossProfileEligibility(scanSlots: number, opts: {
  readonly gameId?: string;
}): {
  readonly join: string;
  readonly clauses: string[];
  readonly args: unknown[];
} {
  const clauses = [`r.phase IN ('queued', 'scanning', 'nemesis_pending')`];
  // Keep the current scan ahead of queued games, including between slices.
  clauses.push(`(r.phase != 'queued' OR NOT EXISTS (
    SELECT 1 FROM reviews s JOIN games sg USING (game_id, pgn_hash)
    WHERE s.phase = 'scanning' AND s.profile_id = r.profile_id
    LIMIT 1 OFFSET ?
  ))`);
  const args: unknown[] = [scanSlots - 1];
  if (opts.gameId) {
    clauses.push(`r.game_id = ?`);
    args.push(opts.gameId);
  }
  return {
    join: `JOIN games g ON g.game_id = r.game_id AND g.pgn_hash = r.pgn_hash`,
    clauses,
    args,
  };
}

const REVIEW_WORK_PHASES = ["nemesis_pending", "scanning", "queued"] as const;
const ACTIVE_REVIEW_WORK = "r.game_played_at IS NOT NULL AND r.phase IN ('queued', 'scanning', 'nemesis_pending')";
const SCAN_SLOTS = `SELECT s.lease_until FROM reviews s
  WHERE s.profile_id = ? AND s.game_played_at IS NOT NULL AND s.phase = 'scanning'`;

function mapMomentRow(row: Record<string, unknown>): MomentRecord {
  return {
    momentId: str(row.moment_id),
    revisionId: str(row.revision_id),
    gameId: str(row.game_id),
    pgnHash: str(row.pgn_hash),
    profileId: str(row.profile_id),
    ply: num(row.ply),
    moveNumber: num(row.move_number),
    kind: str(row.kind) as MomentKind,
    tags: JSON.parse(str(row.tags, "[]")) as MomentKind[],
    patternKey: str(row.pattern_key),
    ...(row.motif != null ? { motif: JSON.parse(str(row.motif)) as NonNullable<MomentRecord["motif"]> } : {}),
    ...(row.side != null ? { side: row.side as NonNullable<MomentRecord["side"]> } : {}),
    ...(row.phase != null ? { phase: row.phase as NonNullable<MomentRecord["phase"]> } : {}),
    beforeWin: num(row.before_win),
    afterWin: num(row.after_win),
    drop: num(row.drop_points),
    fen: str(row.fen),
    playedUci: str(row.played_uci),
    playedSan: str(row.played_san),
    bestUci: nullableStr(row.best_uci),
    bestSan: nullableStr(row.best_san),
    evidence: JSON.parse(str(row.evidence_json, "{}")) as MomentEvidence,
  };
}

function mapTimelineRow(row: Record<string, unknown>): TimelineRecord {
  return {
    id: num(row.id),
    gameId: nullableStr(row.game_id),
    step: str(row.step) as TimelineStep,
    at: num(row.at),
    ref: nullableStr(row.ref),
    detail: nullableStr(row.detail),
  };
}

/** The profile filter of the three per-game sub-selects in listGames and getGame, with its parameters in order. */
function reviewOf(profileId: string | undefined) {
  return profileId === undefined ? { review: "", moments: "", params: [] as string[] }
    : { review: "AND r.profile_id = ?", moments: "AND m.profile_id = ?", params: [profileId, profileId, profileId] };
}

export class BankStore {
  readonly #sql: RawAccess;

  constructor(sql: RawAccess, private readonly scanSlots = 1) {
    this.#sql = sql;
  }

  async getConfig(): Promise<BankConfig | null> {
    const rows = await this.#sql.execute(`SELECT * FROM bank_config WHERE id = 1`);
    const row = rows[0];
    return row ? mapConfig(row) : null;
  }

  async ensureConfig(defaults: {
    provider?: Provider;
    account: string;
    pollIntervalMs: number;
    profileId: string;
    autoReview: boolean;
    now: number;
  }): Promise<BankConfig> {
    return this.#sql.transaction(async (tx) => {
      const existing = await tx.execute(`SELECT * FROM bank_config WHERE id = 1`);
      if (existing[0]) return mapConfig(existing[0]);

      const nextPollAt = defaults.now + defaults.pollIntervalMs;
      await tx.execute(
        `INSERT INTO bank_config (
          id, provider, account, poll_interval_ms, poll_generation,
          last_poll_at, next_poll_at, profile_id, auto_review, created_at
        ) VALUES (1, ?, ?, ?, 1, NULL, ?, ?, ?, ?)`,
        defaults.provider ?? "chesscom",
        defaults.account.trim().toLowerCase(),
        defaults.pollIntervalMs,
        nextPollAt,
        defaults.profileId,
        defaults.autoReview ? 1 : 0,
        defaults.now,
      );
      const rows = await tx.execute(`SELECT * FROM bank_config WHERE id = 1`);
      return mapConfig(rows[0]!);
    });
  }

  async updateConfig(patch: {
    provider?: Provider;
    account?: string;
    pollIntervalMs?: number;
    nextPollAt?: number;
    profileId?: string;
    autoReview?: boolean;
    now: number;
  }): Promise<BankConfig> {
    return this.#sql.transaction(async (tx) => {
      const existingRows = await tx.execute(`SELECT * FROM bank_config WHERE id = 1`);
      const current = existingRows[0] ? mapConfig(existingRows[0]) : null;
      const provider = patch.provider ?? current?.provider ?? "chesscom";
      const account = (patch.account ?? current?.account ?? "").trim().toLowerCase();
      const pollIntervalMs = patch.pollIntervalMs ?? current?.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
      // Only a real interval change moves the persisted deadline. Re-sending the same configuration (as the
      // production entry point does on every start) must keep the saved deadline, or restarts keep postponing polls.
      const intervalChanged = patch.pollIntervalMs !== undefined && patch.pollIntervalMs !== current?.pollIntervalMs;
      const nextPollAt =
        patch.nextPollAt ??
        (intervalChanged
          ? patch.now + pollIntervalMs
          : (current?.nextPollAt ?? patch.now + pollIntervalMs));
      const profileId = patch.profileId ?? current?.profileId ?? DEFAULT_ANALYSIS_PROFILE.profileId;
      const autoReview = patch.autoReview ?? current?.autoReview ?? true;
      if (
        current !== null &&
        patch.nextPollAt === undefined &&
        current.provider === provider &&
        current.account === account &&
        current.pollIntervalMs === pollIntervalMs &&
        current.profileId === profileId &&
        current.autoReview === autoReview
      ) {
        // Unchanged configuration: no generation bump, no lease reset, no new deadline.
        return current;
      }
      const pollGeneration = (current?.pollGeneration ?? 0) + 1;
      const configGeneration = (current?.configGeneration ?? 0) + 1;
      const accountChanged =
        current !== null && (current.account !== account || current.provider !== provider);

      if (!current) {
        await tx.execute(
          `INSERT INTO bank_config (
            id, provider, account, poll_interval_ms, poll_generation, config_generation,
            poll_fence, poll_lease_until, index_failures, index_next_poll_at, index_last_error,
            last_poll_at, next_poll_at, profile_id, auto_review, created_at
          ) VALUES (1, ?, ?, ?, ?, ?, 0, 0, 0, 0, NULL, NULL, ?, ?, ?, ?)`,
          provider,
          account,
          pollIntervalMs,
          pollGeneration,
          configGeneration,
          nextPollAt,
          profileId,
          autoReview ? 1 : 0,
          patch.now,
        );
      } else {
        await tx.execute(
          `UPDATE bank_config
           SET provider = ?, account = ?, poll_interval_ms = ?,
               poll_generation = ?, config_generation = ?, poll_lease_until = 0,
               index_failures = CASE WHEN ? THEN 0 ELSE index_failures END,
               index_next_poll_at = CASE WHEN ? THEN 0 ELSE index_next_poll_at END,
               index_last_error = CASE WHEN ? THEN NULL ELSE index_last_error END,
               last_poll_at = CASE WHEN ? THEN NULL ELSE last_poll_at END,
               archive_months = CASE WHEN ? THEN NULL ELSE archive_months END,
               discovery_started = CASE WHEN ? THEN 0 ELSE discovery_started END,
               backfill_pending = CASE WHEN ? THEN 0 ELSE backfill_pending END,
               next_poll_at = ?, profile_id = ?, auto_review = ?
           WHERE id = 1`,
          provider,
          account,
          pollIntervalMs,
          pollGeneration,
          configGeneration,
          accountChanged ? 1 : 0,
          accountChanged ? 1 : 0,
          accountChanged ? 1 : 0,
          accountChanged ? 1 : 0,
          accountChanged ? 1 : 0,
          accountChanged ? 1 : 0,
          accountChanged ? 1 : 0,
          nextPollAt,
          profileId,
          autoReview ? 1 : 0,
        );
      }

      const rows = await tx.execute(`SELECT * FROM bank_config WHERE id = 1`);
      return mapConfig(rows[0]!);
    });
  }

  async startImport(now: number): Promise<void> {
    await this.#sql.execute(
      `UPDATE bank_config
       SET discovery_started = 1,
           next_poll_at = MIN(COALESCE(next_poll_at, ?), ?),
           poll_generation = poll_generation + (next_poll_at IS NULL OR next_poll_at > ?)
       WHERE id = 1 AND archive_months IS NULL AND (last_poll_at IS NULL OR next_poll_at IS NULL) AND poll_lease_until <= ?`,
      now, now, now, now,
    );
  }

  /** Somebody is here. If the next look at Chess.com is far away or not planned, it is due now. True when that changed. */
  async markUsed(now: number): Promise<boolean> {
    await this.#sql.execute("UPDATE bank_config SET used_at = ? WHERE id = 1", now);
    const rows = await this.#sql.execute(
      `UPDATE bank_config SET next_poll_at = ?, poll_generation = poll_generation + 1
       WHERE id = 1 AND (index_failures = 0 OR (next_poll_at IS NULL AND archive_months IS NOT NULL)) AND last_poll_at IS NOT NULL AND poll_lease_until <= ?
         AND (next_poll_at IS NULL OR next_poll_at > ? + poll_interval_ms) RETURNING id`, now, now, now);
    return rows.length > 0;
  }

  /**
   * Claim the poll lease in SQLite BEFORE performing any network I/O (P1-3).
   * Atomically verifies generation staleness and active lease, increments `poll_fence`,
   * and sets `poll_lease_until = now + leaseMs`.
   */
  async claimPoll(opts: {
    now: number;
    leaseMs: number;
    force?: boolean;
    incomingGeneration?: number;
  }): Promise<ClaimPollResult> {
    return this.#sql.transaction(async (tx) => {
      const rows = await tx.execute(`SELECT * FROM bank_config WHERE id = 1`);
      if (!rows[0]) {
        throw new Error("bank_config row missing; call ensureConfig before claimPoll");
      }
      const cfg = mapConfig(rows[0]);

      if (
        !opts.force &&
        opts.incomingGeneration !== undefined &&
        opts.incomingGeneration < cfg.pollGeneration &&
        cfg.nextPollAt !== null &&
        cfg.nextPollAt > opts.now
      ) {
        return { status: "stale_generation", config: cfg };
      }

      if (cfg.pollLeaseUntil > opts.now) {
        return { status: "already_in_flight", config: cfg };
      }

      const nextFence = cfg.pollFence + 1;
      const leaseUntil = opts.now + Math.max(100, opts.leaseMs);
      await tx.execute(
        `UPDATE bank_config SET poll_fence = ?, poll_lease_until = ?, discovery_started = 1
         WHERE id = 1 AND poll_fence = ?`,
        nextFence,
        leaseUntil,
        cfg.pollFence,
      );

      const updatedRows = await tx.execute(`SELECT * FROM bank_config WHERE id = 1`);
      const updated = mapConfig(updatedRows[0]!);
      if (updated.pollFence !== nextFence) {
        return { status: "already_in_flight", config: updated };
      }

      return {
        status: "claimed",
        pollFence: nextFence,
        configGeneration: updated.configGeneration,
        config: updated,
      };
    });
  }

  /** Release an active poll lease if the caller still owns `pollFence`. */
  async releasePollClaim(pollFence: number): Promise<void> {
    await this.#sql.execute(
      `UPDATE bank_config SET poll_lease_until = 0 WHERE id = 1 AND poll_fence = ?`,
      pollFence,
    );
  }

  async getMonthValidators(provider: Provider, account: string): Promise<Map<string, MonthValidator>> {
    const rows = await this.#sql.execute(
      `SELECT month, etag, last_modified, failures, next_poll_at
       FROM imports
       WHERE provider = ? AND account = ?`,
      provider,
      account.toLowerCase(),
    );
    const map = new Map<string, MonthValidator>();
    for (const row of rows) {
      map.set(str(row.month), {
        etag: nullableStr(row.etag),
        lastModified: nullableStr(row.last_modified),
        failures: num(row.failures, 0),
        nextPollAt: num(row.next_poll_at, 0),
      });
    }
    return map;
  }

  async listImports(): Promise<ImportCursorRecord[]> {
    const rows = await this.#sql.execute(
      `SELECT * FROM imports ORDER BY month DESC`,
    );
    return rows.map(mapImportRow);
  }

  /**
   * Commit a Chess.com archive poll:
   * - conditionally fenced against `pollFence` and `expectedConfigGeneration` (P1-3)
   * - commits games in bounded chunks (`chunkSize`, default 100), advancing each month's
   *   `imports` validator ONLY AFTER all chunks for that month are durable (P2)
   * - persists index and per-month retry/backoff state while preserving `backed_off` months (P1-7)
   * - writes a timeline "poll" row and advances `last_poll_at`, `next_poll_at`, `poll_generation`
   */
  async commitPollResult(input: UpsertPollInput): Promise<UpsertPollOutput> {
    const acct = input.account.toLowerCase();
    const chunkSize = Math.max(1, Math.trunc(input.chunkSize ?? DEFAULT_IMPORT_CHUNK_SIZE));

    const checkFenceInTx = async (tx: RawAccess): Promise<BankConfig | null> => {
      const rows = await tx.execute(`SELECT * FROM bank_config WHERE id = 1`);
      const cfg = rows[0] ? mapConfig(rows[0]) : null;
      if (!cfg) return null;
      if (input.pollFence !== undefined && cfg.pollFence !== input.pollFence) {
        return null;
      }
      if (
        input.expectedConfigGeneration !== undefined &&
        cfg.configGeneration !== input.expectedConfigGeneration
      ) {
        return null;
      }
      return cfg;
    };

    const makeStaleResult = async (): Promise<UpsertPollOutput> => {
      const [cfg, counts] = await Promise.all([this.getConfig(), this.getCounts()]);
      return {
        staleFence: true,
        imported: 0,
        skipped: 0,
        revised: 0,
        enqueuedReviews: 0,
        totalGames: counts.games,
        pollGeneration: cfg?.pollGeneration ?? 0,
        nextPollAt: cfg?.nextPollAt ?? input.nextPollAt,
        chunksCommitted: 0,
      };
    };

    let imported = 0;
    let skipped = 0;
    let revised = 0;
    let enqueuedReviews = 0;
    let chunksCommitted = 0;

    // Phase 1: Durably commit games in chunks BEFORE advancing any month validator.
    for (const m of input.months) {
      if (m.status !== "ok" || m.games.length === 0) continue;
      const totalChunks = Math.ceil(m.games.length / chunkSize);
      for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex++) {
        const slice = m.games.slice(chunkIndex * chunkSize, (chunkIndex + 1) * chunkSize);
        const chunkOutcome = await this.#sql.transaction(async (tx) => {
          const cfg = await checkFenceInTx(tx);
          if (!cfg) return null;

          let chunkImported = 0;
          let chunkSkipped = 0;
          let chunkRevised = 0;
          let chunkEnqueued = 0;

          for (const g of slice) {
            const outcome = await this.#upsertGameInTx(tx, g, input.profileId, input.now);
            if (outcome === "insert") {
              chunkImported++;
              chunkEnqueued++;
            } else if (outcome === "update_revised_pgn") {
              chunkRevised++;
              chunkEnqueued++;
            } else {
              chunkSkipped++;
            }
          }
          return { chunkImported, chunkSkipped, chunkRevised, chunkEnqueued };
        });

        if (!chunkOutcome) {
          return makeStaleResult();
        }

        imported += chunkOutcome.chunkImported;
        skipped += chunkOutcome.chunkSkipped;
        revised += chunkOutcome.chunkRevised;
        enqueuedReviews += chunkOutcome.chunkEnqueued;
        chunksCommitted++;

        await input.onAfterImportChunk?.({
          month: m.month,
          chunkIndex,
          totalChunks,
          gamesInChunk: slice.length,
        });
      }
    }

    // Phase 2: All game chunks are durable — conditionally advance month validators,
    // index retry state, bank_config schedule, and timeline in one final transaction.
    const finalized = await this.#sql.transaction(async (tx) => {
      const cfg = await checkFenceInTx(tx);
      if (!cfg) return null;

      for (const m of input.months) {
        // Never overwrite persisted failure/next_poll_at state for months skipped due to backoff.
        if (m.status === "backed_off") continue;

        const existingImportRows = await tx.execute(
          `SELECT failures FROM imports WHERE provider = ? AND account = ? AND month = ?`,
          input.provider,
          acct,
          m.month,
        );
        const prevFailures = existingImportRows[0] ? num(existingImportRows[0].failures, 0) : 0;
        const nextFailures = m.status === "ok" || m.status === "not_modified" ? 0 : prevFailures + 1;
        const monthNext = input.monthNextPollAt.get(m.month) ?? input.nextPollAt ?? input.now;

        await tx.execute(
          `INSERT INTO imports (
            provider, account, month, etag, last_modified,
            next_poll_at, last_poll_at, failures, last_error, left_out
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT (provider, account, month) DO UPDATE SET
            etag = excluded.etag,
            last_modified = excluded.last_modified,
            next_poll_at = excluded.next_poll_at,
            last_poll_at = excluded.last_poll_at,
            failures = excluded.failures,
            last_error = excluded.last_error,
            left_out = COALESCE(excluded.left_out, left_out)`,
          input.provider,
          acct,
          m.month,
          m.etag,
          m.lastModified,
          monthNext,
          input.now,
          nextFailures,
          m.error,
          m.leftOut ? JSON.stringify(m.leftOut) : null,
        );
      }

      const indexStatus =
        input.indexStatus ?? (input.indexError ? "error" : "ok");
      let nextIndexFailures = cfg.indexFailures;
      let nextIndexPollAt = cfg.indexNextPollAt;
      let nextIndexLastError = cfg.indexLastError;

      if (indexStatus === "ok") {
        nextIndexFailures = 0;
        nextIndexPollAt = 0;
        nextIndexLastError = null;
      } else if (indexStatus === "rate_limited" || indexStatus === "error") {
        nextIndexFailures = cfg.indexFailures + 1;
        nextIndexPollAt = input.indexNextPollAt ?? input.nextPollAt ?? 0;
        nextIndexLastError = input.indexError;
      }
      // If indexStatus === "backed_off", keep existing index retry state untouched.

      const nextGen = cfg.pollGeneration + 1;

      await tx.execute(
        `UPDATE bank_config
         SET last_poll_at = ?, next_poll_at = ?, poll_generation = ?, poll_lease_until = 0,
             index_failures = ?, index_next_poll_at = ?, index_last_error = ?,
             archive_months = COALESCE(?, archive_months),
             backfill_pending = COALESCE(?, backfill_pending)
         WHERE id = 1`,
        input.now,
        input.nextPollAt,
        nextGen,
        nextIndexFailures,
        nextIndexPollAt,
        nextIndexLastError,
        input.archiveMonths ?? null,
        input.backfillPending === undefined ? null : Number(input.backfillPending),
      );

      const summaryDetail = JSON.stringify({
        account: acct,
        imported,
        skipped,
        revised,
        chunksCommitted,
        months: input.months.map((m) => ({
          month: m.month,
          status: m.status,
          count: m.games.length,
        })),
        ...(input.indexError ? { indexError: input.indexError } : {}),
        ...(indexStatus === "backed_off" ? { indexBackedOff: true } : {}),
      });

      await tx.execute(
        `INSERT INTO timeline (game_id, step, at, ref, detail) VALUES (NULL, 'poll', ?, ?, ?)`,
        input.now,
        `${input.provider}:${acct}`,
        summaryDetail,
      );

      const countRows = await tx.execute(`SELECT COUNT(*) AS cnt FROM games`);
      const totalGames = countRows[0] ? num(countRows[0].cnt, 0) : 0;

      return {
        staleFence: false,
        imported,
        skipped,
        revised,
        enqueuedReviews,
        totalGames,
        pollGeneration: nextGen,
        nextPollAt: input.nextPollAt,
        chunksCommitted,
      };
    });

    if (!finalized) {
      return makeStaleResult();
    }
    return finalized;
  }

  async importGame(game: ImportedGame, profileId: string, now: number): Promise<void> {
    await this.#sql.transaction((tx) => this.#upsertGameInTx(tx, game, profileId, now));
  }

  async #upsertGameInTx(
    tx: RawAccess,
    game: ImportedGame,
    profileId: string,
    now: number,
  ): Promise<"insert" | "skip_duplicate" | "update_revised_pgn"> {
    const existingRows = await tx.execute(
      `SELECT game_id, pgn_hash FROM games WHERE provider = ? AND external_id = ?`,
      game.provider,
      game.externalId,
    );
    const existing = existingRows[0]
      ? { pgnHash: str(existingRows[0].pgn_hash) }
      : null;

    const action = classifyIncomingGame(existing, game.pgnHash);

    if (action === "skip_duplicate") {
      return "skip_duplicate";
    }

    if (action === "insert") {
      await tx.execute(
        `INSERT INTO games (
          game_id, provider, external_id, pgn_hash, pgn, played_at, color,
          result, termination, rated, time_control, time_class,
          my_rating, opponent_rating, opponent, opening, url, imported_at, nemesis_commit
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        game.gameId,
        game.provider,
        game.externalId,
        game.pgnHash,
        game.pgn,
        game.playedAt,
        game.color,
        game.result,
        game.termination,
        game.rated ? 1 : 0,
        game.timeControl,
        game.timeClass,
        game.myRating,
        game.opponentRating,
        game.opponent,
        game.opening,
        game.url,
        now,
        game.nemesisCommit ?? null,
      );
    } else {
      await tx.execute(
        `UPDATE games
         SET pgn_hash = ?, pgn = ?, played_at = ?, color = ?, result = ?,
             termination = ?, rated = ?, time_control = ?, time_class = ?,
             my_rating = ?, opponent_rating = ?, opponent = ?, opening = ?, url = ?
         WHERE provider = ? AND external_id = ?`,
        game.pgnHash,
        game.pgn,
        game.playedAt,
        game.color,
        game.result,
        game.termination,
        game.rated ? 1 : 0,
        game.timeControl,
        game.timeClass,
        game.myRating,
        game.opponentRating,
        game.opponent,
        game.opening,
        game.url,
        game.provider,
        game.externalId,
      );

      // Explicitly mark pending reviews for superseded PGN revisions so they are
      // never claimed or counted as due work.
      await tx.execute(
        `UPDATE reviews
         SET phase = 'superseded', fence = fence + 1, lease_until = 0, error = 'superseded by newer PGN revision'
         WHERE game_id = ? AND pgn_hash != ? AND phase IN ('queued', 'scanning', 'nemesis_pending')`,
        game.gameId,
        game.pgnHash,
      );

      await tx.execute(
        `UPDATE reviews
         SET phase = CASE WHEN review_committed_at IS NULL THEN 'queued' ELSE 'nemesis_pending' END,
             fence = fence + 1, lease_until = 0, retry_at = 0, error = NULL
         WHERE game_id = ? AND pgn_hash = ? AND phase = 'superseded'`,
        game.gameId,
        game.pgnHash,
      );
    }

    // Enqueue a versioned review row idempotently for (game_id, pgn_hash, profile_id).
    await tx.execute(
      `INSERT OR IGNORE INTO reviews (
        game_id, pgn_hash, profile_id, phase, cursor, total_steps,
        lease_until, fence, retry_at, attempts
      ) VALUES (?, ?, ?, 'queued', 0, 0, 0, 0, 0, 0)`,
      game.gameId,
      game.pgnHash,
      profileId,
    );

    return action;
  }

  /**
   * `profileId` limits the review phase, the review revision and the moment count to that
   * analysis profile: the one whose review the pages show. Without it they describe whichever
   * profile finished last, which is another review once a game has been checked under two.
   */
  async listGames(opts?: { limit?: number; offset?: number; selection?: GameSelection; profileId?: string }): Promise<GameRecord[]> {
    const own = reviewOf(opts?.profileId);
    const limit = Math.max(1, Math.min(500, opts?.limit ?? 100));
    const offset = Math.max(0, opts?.offset ?? 0);
    const filter =
      opts?.selection === "rated-rapid" ? "WHERE g.rated = 1 AND g.time_class = 'rapid'"
      : opts?.selection === "rated" ? "WHERE g.rated = 1"
      : opts?.selection === "rematch" ? "WHERE g.provider = 'rematch'"
      : "";
    const rows = await this.#sql.execute(
      `SELECT
         g.*,
         (SELECT r.phase FROM reviews r
          WHERE r.game_id = g.game_id AND r.pgn_hash = g.pgn_hash ${own.review}
          ORDER BY r.completed_at DESC NULLS LAST LIMIT 1) AS review_phase,
         (SELECT r.profile_id || ':' || COALESCE(r.profile_fingerprint, '') || ':' || r.fence FROM reviews r
          WHERE r.game_id = g.game_id AND r.pgn_hash = g.pgn_hash ${own.review}
          ORDER BY r.completed_at DESC NULLS LAST LIMIT 1) AS review_revision,
         (SELECT COUNT(*) FROM moments m
          WHERE m.game_id = g.game_id AND m.pgn_hash = g.pgn_hash ${own.moments}) AS moment_count
       FROM games g
       ${filter}
       ORDER BY g.played_at DESC, g.game_id DESC
       LIMIT ? OFFSET ?`,
      ...own.params,
      limit,
      offset,
    );
    return rows.map(mapGameRow);
  }

  async getGame(gameId: string, profileId?: string): Promise<GameRecord | null> {
    const own = reviewOf(profileId);
    const rows = await this.#sql.execute(
      `SELECT
         g.*,
         (SELECT r.phase FROM reviews r
          WHERE r.game_id = g.game_id AND r.pgn_hash = g.pgn_hash ${own.review}
          ORDER BY r.completed_at DESC NULLS LAST LIMIT 1) AS review_phase,
         (SELECT r.profile_id || ':' || COALESCE(r.profile_fingerprint, '') || ':' || r.fence FROM reviews r
          WHERE r.game_id = g.game_id AND r.pgn_hash = g.pgn_hash ${own.review}
          ORDER BY r.completed_at DESC NULLS LAST LIMIT 1) AS review_revision,
         (SELECT COUNT(*) FROM moments m
          WHERE m.game_id = g.game_id AND m.pgn_hash = g.pgn_hash ${own.moments}) AS moment_count
       FROM games g
       WHERE g.game_id = ?`,
      ...own.params,
      gameId,
    );
    return rows[0] ? mapGameRow(rows[0]) : null;
  }

  async getCounts(): Promise<{
    games: number;
    reviewsQueued: number;
    reviewsScanning: number;
    reviewsNemesisPending: number;
    reviewsCompleted: number;
    reviewsFailed: number;
    reviewsSuperseded: number;
    moments: number;
  }> {
    const gameRows = await this.#sql.execute(`SELECT COUNT(*) AS cnt FROM games`);
    const reviewRows = await this.#sql.execute(
      `SELECT phase, COUNT(*) AS cnt FROM reviews GROUP BY phase`,
    );
    const momentRows = await this.#sql.execute(`SELECT COUNT(*) AS cnt FROM moments`);

    const byPhase = new Map<string, number>();
    for (const r of reviewRows) {
      byPhase.set(str(r.phase), num(r.cnt, 0));
    }

    return {
      games: gameRows[0] ? num(gameRows[0].cnt, 0) : 0,
      reviewsQueued: byPhase.get("queued") ?? 0,
      reviewsScanning: byPhase.get("scanning") ?? 0,
      reviewsNemesisPending: byPhase.get("nemesis_pending") ?? 0,
      reviewsCompleted: byPhase.get("completed") ?? 0,
      reviewsFailed: byPhase.get("failed") ?? 0,
      reviewsSuperseded: byPhase.get("superseded") ?? 0,
      moments: momentRows[0] ? num(momentRows[0].cnt, 0) : 0,
    };
  }

  async enqueueReview(gameId: string, profileId: string): Promise<ReviewRecord | null> {
    return this.#sql.transaction(async (tx) => {
      const gameRows = await tx.execute(
        `SELECT game_id, pgn_hash FROM games WHERE game_id = ?`,
        gameId,
      );
      if (!gameRows[0]) return null;
      const pgnHash = str(gameRows[0].pgn_hash);

      await tx.execute(
        `INSERT OR IGNORE INTO reviews (
          game_id, pgn_hash, profile_id, phase, cursor, total_steps,
          lease_until, fence, retry_at, attempts
        ) VALUES (?, ?, ?, 'queued', 0, 0, 0, 0, 0, 0)`,
        gameId,
        pgnHash,
        profileId,
      );
      const revRows = await tx.execute(
        `SELECT * FROM reviews WHERE game_id = ? AND pgn_hash = ? AND profile_id = ?`,
        gameId,
        pgnHash,
        profileId,
      );
      return revRows[0] ? mapReviewRow(revRows[0]) : null;
    });
  }

  async #pickReviewForProfile(
    tx: RawAccess,
    opts: { profileId: string; gameId?: string; now: number; ignoreLease?: boolean },
  ): Promise<Record<string, unknown> | undefined> {
    const [active] = await tx.execute(
      `SELECT COUNT(*) AS count FROM (${SCAN_SLOTS} AND s.lease_until > ? LIMIT ?)`,
      opts.profileId, opts.now, this.scanSlots + 1,
    );
    const activeScans = num(active?.count);
    for (const phase of REVIEW_WORK_PHASES) {
      const clauses = ["r.profile_id = ?", "r.phase = ?", ACTIVE_REVIEW_WORK, "r.retry_at <= ?"];
      const args: unknown[] = [opts.profileId, phase, opts.now];
      if (opts.gameId) {
        clauses.push("r.game_id = ?");
        args.push(opts.gameId);
      }
      if (!opts.ignoreLease) {
        clauses.push("r.lease_until <= ?");
        args.push(opts.now);
      }
      if (activeScans >= this.scanSlots && phase !== "nemesis_pending") {
        if (phase === "queued" || !opts.ignoreLease || activeScans > this.scanSlots) break;
        // A targeted lease takeover can reuse the candidate's existing slot.
        clauses.push("r.lease_until > ?");
        args.push(opts.now);
      }
      if (phase === "queued") {
        clauses.push(`NOT EXISTS (${SCAN_SLOTS} LIMIT 1 OFFSET ?)`);
        args.push(opts.profileId, this.scanSlots - 1);
      }
      const [picked] = await tx.execute(
        `SELECT r.* FROM reviews r ${opts.gameId ? "" : "INDEXED BY idx_review_claim"}
         WHERE ${clauses.join(" AND ")}
         ORDER BY r.game_played_at DESC, r.game_id DESC LIMIT 1`,
        ...args,
      );
      if (picked) return picked;
    }
  }

  async #pickReviewAcrossProfiles(
    tx: RawAccess,
    opts: { gameId?: string; now: number; ignoreLease?: boolean },
  ): Promise<Record<string, unknown> | undefined> {
    const eligibility = buildCrossProfileEligibility(this.scanSlots, opts);
    const clauses = [...eligibility.clauses];
    const args: unknown[] = [...eligibility.args];
    if (!opts.ignoreLease) {
      clauses.push(`r.lease_until <= ?`);
      args.push(opts.now);
    }
    // Older banks can have more scanning rows than available slots.
    clauses.push(`(r.phase = 'nemesis_pending' OR NOT EXISTS (
      SELECT 1 FROM reviews s JOIN games sg USING (game_id, pgn_hash)
      WHERE s.phase = 'scanning' AND s.profile_id = r.profile_id
        AND s.game_id != r.game_id AND s.lease_until > ?
      LIMIT 1 OFFSET ?
    ))`);
    args.push(opts.now, this.scanSlots - 1);
    clauses.push(`r.retry_at <= ?`);
    args.push(opts.now);

    const candidates = await tx.execute(
      `SELECT r.* FROM reviews r
       ${eligibility.join}
       WHERE ${clauses.join(" AND ")}
       ORDER BY
         CASE r.phase
           WHEN 'nemesis_pending' THEN 0
           WHEN 'scanning' THEN 1
           ELSE 2
         END ASC,
         g.played_at DESC,
         r.game_id DESC
       LIMIT 1`,
      ...args,
    );
    return candidates[0];
  }

  /**
   * Claim the next runnable review whose lease is expired and retryAt <= now.
   * Atomically increments `fence` and sets `lease_until = now + leaseMs`.
   */
  async claimReviewSlice(opts: {
    now: number;
    leaseMs: number;
    gameId?: string;
    profileId?: string;
    profileFingerprint?: string;
    scanVersion?: number;
    ignoreLease?: boolean;
  }): Promise<{
    review: ReviewRecord;
    game: GameRecord;
    backfill: boolean;
    confirmationProfile: ConfirmationProfile | null;
    confirmationYields: number;
    exactConfirmationResults: ExactConfirmationResults;
  } | null> {
    return this.#sql.transaction(async (tx) => {
      const picked = opts.profileId
        ? await this.#pickReviewForProfile(tx, { ...opts, profileId: opts.profileId })
        : await this.#pickReviewAcrossProfiles(tx, opts);
      if (!picked) return null;

      const gameId = str(picked.game_id);
      const pgnHash = str(picked.pgn_hash);
      const profileId = str(picked.profile_id);
      const prevFence = num(picked.fence, 0);
      const nextFence = prevFence + 1;
      const nextPhase = str(picked.phase) === "queued" ? "scanning" : str(picked.phase);
      if (nextPhase === "scanning" && opts.scanVersion !== undefined &&
          num(picked.scan_version) !== opts.scanVersion) {
        await tx.execute(
          "DELETE FROM evaluations WHERE game_id = ? AND pgn_hash = ? AND profile_id = ?",
          gameId, pgnHash, profileId,
        );
        await tx.execute(
          `UPDATE reviews SET scan_version = ?, cursor = 0, total_steps = 0,
             confirmation_profile = NULL, confirmation_yields = 0, confirmation_exact_json = NULL
           WHERE game_id = ? AND pgn_hash = ? AND profile_id = ?`,
          opts.scanVersion, gameId, pgnHash, profileId,
        );
      }
      const leaseUntil = opts.now + opts.leaseMs;
      const storedFingerprint = nullableStr(picked.profile_fingerprint);
      const nextFingerprint = storedFingerprint ?? opts.profileFingerprint ?? null;

      await tx.execute(
        `UPDATE reviews
         SET phase = ?, fence = ?, lease_until = ?, error = NULL, profile_fingerprint = COALESCE(profile_fingerprint, ?)
         WHERE game_id = ? AND pgn_hash = ? AND profile_id = ? AND fence = ?`,
        nextPhase,
        nextFence,
        leaseUntil,
        nextFingerprint,
        gameId,
        pgnHash,
        profileId,
        prevFence,
      );

      const updatedRows = await tx.execute(
        `SELECT * FROM reviews WHERE game_id = ? AND pgn_hash = ? AND profile_id = ?`,
        gameId,
        pgnHash,
        profileId,
      );
      const updated = updatedRows[0] ? mapReviewRow(updatedRows[0]) : null;
      if (!updated || updated.fence !== nextFence) return null;

      const gameRows = await tx.execute(
        `SELECT g.*, ? AS review_phase,
          (SELECT COUNT(*) FROM moments m WHERE m.game_id = g.game_id AND m.pgn_hash = g.pgn_hash) AS moment_count
         FROM games g WHERE g.game_id = ?`,
        updated.phase,
        gameId,
      );
      if (!gameRows[0]) return null;

      const game = mapGameRow(gameRows[0]);
      const savedProfile = nullableStr(updatedRows[0]!.confirmation_profile);
      const confirmationProfile = savedProfile ? JSON.parse(savedProfile) as ConfirmationProfile : null;
      const newer = !confirmationProfile && game.provider === "chesscom"
        ? await tx.execute(
            `SELECT 1 FROM games INDEXED BY idx_games_chesscom_played
             WHERE provider = 'chesscom' AND (played_at, game_id) > (?, ?)
             ORDER BY played_at DESC, game_id DESC LIMIT 1 OFFSET ?`,
            game.playedAt, game.gameId, FULL_DEPTH_GAMES - 1,
          )
        : [];
      return {
        review: updated, game, backfill: newer.length > 0, confirmationProfile,
        confirmationYields: num(updatedRows[0]!.confirmation_yields),
        exactConfirmationResults: JSON.parse(str(updatedRows[0]!.confirmation_exact_json, "{}")) as ExactConfirmationResults,
      };
    });
  }

  async countScanEvaluations(gameId: string, pgnHash: string, profileId: string): Promise<number> {
    const [row] = await this.#sql.execute(
      `SELECT COUNT(*) AS count FROM evaluations
       WHERE game_id = ? AND pgn_hash = ? AND profile_id = ? AND step_key GLOB 'ply:*'`,
      gameId, pgnHash, profileId,
    );
    return num(row?.count);
  }

  async getEvaluations(
    gameId: string,
    pgnHash: string,
    profileId: string,
    selection?: "scan" | readonly string[],
  ): Promise<Map<string, StoredEvaluation>> {
    if (selection?.length === 0) return new Map();
    const filter = selection === "scan" ? "AND step_key GLOB 'ply:*'"
      : selection ? `AND step_key IN (${selection.map(() => "?").join(", ")})`
      : "";
    const rows = await this.#sql.execute(
      `SELECT step_key, fen, cp, mate, mate_in, pv, nodes, evaluated_at
       FROM evaluations
       WHERE game_id = ? AND pgn_hash = ? AND profile_id = ? ${filter}`,
      gameId,
      pgnHash,
      profileId,
      ...(selection && selection !== "scan" ? selection : []),
    );
    const out = new Map<string, StoredEvaluation>();
    for (const r of rows) {
      const nodes = nullableNum(r.nodes);
      const mateIn = nullableNum(r.mate_in);
      out.set(str(r.step_key), {
        stepKey: str(r.step_key),
        fen: str(r.fen),
        eval: {
          cp: num(r.cp),
          mate: num(r.mate) !== 0,
          ...(mateIn !== null ? { mateIn } : {}),
          pv: JSON.parse(str(r.pv, "[]")) as string[],
          ...(nodes !== null ? { nodes } : {}),
        },
        evaluatedAt: num(r.evaluated_at),
      });
    }
    return out;
  }

  /**
   * Persist a batch of evaluated positions and advance the review cursor atomically,
   * guarded by the claimed `fence`. Returns false if the fence is stale.
   */
  async checkpointReviewSlice(input: {
    gameId: string;
    pgnHash: string;
    profileId: string;
    fence: number;
    nextCursor: number;
    totalSteps: number;
    leaseUntil: number;
    confirmationProfile?: ConfirmationProfile;
    confirmationYields?: number;
    confirmationRetryAt?: number;
    exactConfirmationResults?: ExactConfirmationResults;
    evaluations: ReadonlyArray<{
      stepKey: string;
      fen: string;
      eval: PositionEvaluation;
      evaluatedAt: number;
    }>;
  }): Promise<boolean> {
    return this.#sql.transaction(async (tx) => {
      const currentRows = await tx.execute(
        `SELECT fence, phase FROM reviews WHERE game_id = ? AND pgn_hash = ? AND profile_id = ?`,
        input.gameId,
        input.pgnHash,
        input.profileId,
      );
      const current = currentRows[0];
      if (!current || num(current.fence) !== input.fence || str(current.phase) !== "scanning") {
        return false;
      }

      for (const item of input.evaluations) {
        await tx.execute(
          `INSERT OR IGNORE INTO evaluations (
            game_id, pgn_hash, profile_id, step_key, fen, cp, mate, mate_in, pv, nodes, evaluated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          input.gameId,
          input.pgnHash,
          input.profileId,
          item.stepKey,
          item.fen,
          item.eval.cp,
          item.eval.mate ? 1 : 0,
          item.eval.mateIn ?? null,
          JSON.stringify(item.eval.pv),
          item.eval.nodes ?? null,
          item.evaluatedAt,
        );
      }

      await tx.execute(
        `UPDATE reviews
         SET cursor = ?, total_steps = ?, lease_until = ?,
             confirmation_profile = COALESCE(confirmation_profile, ?),
             confirmation_yields = COALESCE(?, confirmation_yields),
             confirmation_exact_json = COALESCE(?, confirmation_exact_json),
             phase = CASE WHEN ? IS NULL THEN phase ELSE 'queued' END,
             retry_at = COALESCE(?, retry_at)
         WHERE game_id = ? AND pgn_hash = ? AND profile_id = ? AND fence = ?`,
        input.nextCursor,
        input.totalSteps,
        input.leaseUntil,
        input.confirmationProfile === undefined ? null : JSON.stringify(input.confirmationProfile),
        input.confirmationYields ?? null,
        input.exactConfirmationResults === undefined ? null : JSON.stringify(input.exactConfirmationResults),
        input.confirmationRetryAt ?? null,
        input.confirmationRetryAt ?? null,
        input.gameId,
        input.pgnHash,
        input.profileId,
        input.fence,
      );
      return true;
    });
  }

  /**
   * Atomically publish review moments, transition phase to 'nemesis_pending',
   * and write the `reviewCommitted` timeline row. Guarded by `fence`.
   */
  async commitReviewMoments(input: {
    gameId: string;
    pgnHash: string;
    profileId: string;
    fence: number;
    totalSteps: number;
    moments: ReadonlyArray<MomentRecord>;
    insights?: ReadonlyArray<GameInsight>;
    conversionEntry?: ConversionEntry | null;
    now: number;
    leaseUntil: number;
  }): Promise<boolean> {
    return this.#sql.transaction(async (tx) => {
      const currentRows = await tx.execute(
        `SELECT fence, phase FROM reviews WHERE game_id = ? AND pgn_hash = ? AND profile_id = ?`,
        input.gameId,
        input.pgnHash,
        input.profileId,
      );
      const current = currentRows[0];
      if (!current || num(current.fence) !== input.fence || str(current.phase) !== "scanning") {
        return false;
      }

      if (input.conversionEntry !== undefined) {
        await saveConversionEntry(tx, input, input.conversionEntry);
      }

      const revisionId = `${input.pgnHash}:${input.profileId}`;
      for (const m of input.moments) {
        await tx.execute(
          `INSERT OR IGNORE INTO moments (
            moment_id, revision_id, game_id, pgn_hash, profile_id,
            ply, move_number, kind, tags, pattern_key,
            before_win, after_win, drop_points, fen,
            played_uci, played_san, best_uci, best_san, evidence_json, motif, side, phase
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          m.momentId,
          m.revisionId,
          m.gameId,
          m.pgnHash,
          m.profileId,
          m.ply,
          m.moveNumber,
          m.kind,
          JSON.stringify(m.tags),
          m.patternKey,
          m.beforeWin,
          m.afterWin,
          m.drop,
          m.fen,
          m.playedUci,
          m.playedSan,
          m.bestUci,
          m.bestSan,
          JSON.stringify(m.evidence),
          m.motif ? JSON.stringify(m.motif) : null,
          m.side ?? null,
          m.phase ?? null,
        );
        await publishDrill(tx, m, input.now);
      }

      await tx.execute(
        `UPDATE reviews
         SET phase = 'nemesis_pending', cursor = ?, total_steps = ?, lease_until = ?, review_committed_at = ?,
             confirmation_exact_json = NULL,
             insights_json = ?, insights_version = ?
         WHERE game_id = ? AND pgn_hash = ? AND profile_id = ? AND fence = ?`,
        input.totalSteps,
        input.totalSteps,
        input.leaseUntil,
        input.now,
        input.insights === undefined ? null : JSON.stringify(input.insights),
        input.insights === undefined ? 0 : GAME_INSIGHTS_VERSION,
        input.gameId,
        input.pgnHash,
        input.profileId,
        input.fence,
      );

      await tx.execute(
        `INSERT INTO timeline (game_id, step, at, ref, detail) VALUES (?, 'reviewCommitted', ?, ?, ?)`,
        input.gameId,
        input.now,
        revisionId,
        JSON.stringify({ profileId: input.profileId, momentCount: input.moments.length }),
      );

      return true;
    });
  }

  /**
   * Mark review completed after nemesis.applyGame succeeds, recording the commit hash
   * and `nemesisCommit` timeline row. Requires phase === 'nemesis_pending', a valid
   * non-empty commitHash receipt, and the current fence.
   */
  async commitNemesisResult(input: {
    gameId: string;
    pgnHash: string;
    profileId: string;
    fence: number;
    commitHash: string;
    now: number;
  }): Promise<boolean> {
    const commitHash = input.commitHash.trim();
    if (!commitHash) {
      throw new Error("commitNemesisResult requires a non-empty commitHash receipt");
    }
    return this.#sql.transaction(async (tx) => {
      const currentRows = await tx.execute(
        `SELECT fence, phase, nemesis_commit_hash FROM reviews
         WHERE game_id = ? AND pgn_hash = ? AND profile_id = ?`,
        input.gameId,
        input.pgnHash,
        input.profileId,
      );
      const current = currentRows[0];
      if (
        !current ||
        num(current.fence) !== input.fence ||
        str(current.phase) !== "nemesis_pending"
      ) {
        return false;
      }

      await tx.execute(
        `UPDATE reviews
         SET phase = 'completed', completed_at = ?, lease_until = 0, nemesis_commit_hash = ?, error = NULL
         WHERE game_id = ? AND pgn_hash = ? AND profile_id = ? AND phase = 'nemesis_pending' AND fence = ?`,
        input.now,
        commitHash,
        input.gameId,
        input.pgnHash,
        input.profileId,
        input.fence,
      );

      await tx.execute(
        `INSERT INTO timeline (game_id, step, at, ref, detail) VALUES (?, 'nemesisCommit', ?, ?, ?)`,
        input.gameId,
        input.now,
        commitHash,
        JSON.stringify({ profileId: input.profileId }),
      );

      return true;
    });
  }

  async failOrRetryReview(input: {
    gameId: string;
    pgnHash: string;
    profileId: string;
    fence: number;
    error: string;
    now: number;
    maxAttempts: number;
    retryDelayMs: number;
    engineRetry?: "queue" | "transient";
  }): Promise<void> {
    await this.#sql.transaction(async (tx) => {
      const rows = await tx.execute(
        `SELECT fence, phase, attempts, engine_retries FROM reviews WHERE game_id = ? AND pgn_hash = ? AND profile_id = ?`,
        input.gameId,
        input.pgnHash,
        input.profileId,
      );
      const row = rows[0];
      if (!row || num(row.fence) !== input.fence) return;

      const phase = str(row.phase);
      if (phase !== "scanning" && phase !== "nemesis_pending") return;

      const attempts = num(row.attempts) + (input.engineRetry === "queue" ? 0 : 1);
      const engineRetries = input.engineRetry ? num(row.engine_retries) + 1 : 0;
      const nextPhase = input.engineRetry
        ? (phase === "scanning" ? "queued" : phase)
        : (attempts >= input.maxAttempts ? "failed" : phase);
      const delay = input.engineRetry
        ? Math.min(300_000, input.retryDelayMs * 2 ** Math.min(engineRetries - 1, 16))
        : input.retryDelayMs;

      await tx.execute(
        `UPDATE reviews
         SET phase = ?, attempts = ?, engine_retries = ?, error = ?, lease_until = 0, retry_at = ?
         WHERE game_id = ? AND pgn_hash = ? AND profile_id = ? AND fence = ?`,
        nextPhase,
        attempts,
        engineRetries,
        input.error,
        input.now + delay,
        input.gameId,
        input.pgnHash,
        input.profileId,
        input.fence,
      );
    });
  }

  async releaseLease(input: {
    gameId: string;
    pgnHash: string;
    profileId: string;
    fence: number;
  }): Promise<void> {
    await this.#sql.execute(
      `UPDATE reviews SET lease_until = 0
       WHERE game_id = ? AND pgn_hash = ? AND profile_id = ? AND fence = ?`,
      input.gameId,
      input.pgnHash,
      input.profileId,
      input.fence,
    );
  }

  async getNextPendingReviewDueAt(opts?: {
    readonly profileId?: string;
    readonly gameId?: string;
  }): Promise<number | null> {
    if (opts?.profileId) {
      const args: unknown[] = [opts.profileId, this.scanSlots - 1];
      const selects = (["scanning", "nemesis_pending", "queued"] as const).map((phase) => {
        args.push(opts.profileId);
        if (opts.gameId) args.push(opts.gameId);
        if (phase === "queued") args.push(opts.profileId, this.scanSlots - 1);
        return `SELECT MAX(r.lease_until, r.retry_at) AS next_at
          FROM reviews r ${opts.gameId ? "" : "INDEXED BY idx_review_due_at"}
          WHERE r.profile_id = ? AND r.phase = '${phase}' AND ${ACTIVE_REVIEW_WORK}
            ${opts.gameId ? "AND r.game_id = ?" : ""}
            ${phase === "queued" ? `AND NOT EXISTS (${SCAN_SLOTS} LIMIT 1 OFFSET ?)` : ""}
          ORDER BY next_at LIMIT 1`;
      });
      const [scanning, pending, queued] = selects;
      // The slot lease delays scanning as a group. Publication has no scan slot limit.
      const [row] = await this.#sql.execute(
        `SELECT MIN(due_at) AS due_at FROM (
          SELECT MAX(next_at, COALESCE((${SCAN_SLOTS} ORDER BY s.lease_until DESC LIMIT 1 OFFSET ?), 0)) AS due_at
          FROM (${scanning})
          UNION ALL SELECT next_at FROM (${pending})
          UNION ALL SELECT next_at FROM (${queued})
        )`,
        ...args,
      );
      return nullableNum(row?.due_at);
    }
    const eligibility = buildCrossProfileEligibility(this.scanSlots, opts ?? {});
    const rows = await this.#sql.execute(
      `SELECT MIN(MAX(r.lease_until, r.retry_at,
         CASE WHEN r.phase = 'nemesis_pending' THEN 0 ELSE COALESCE((
           SELECT s.lease_until
           FROM reviews s JOIN games sg USING (game_id, pgn_hash)
           WHERE s.phase = 'scanning' AND s.profile_id = r.profile_id
           ORDER BY s.lease_until DESC LIMIT 1 OFFSET ?
         ), 0) END)) AS due_at
       FROM reviews r
       ${eligibility.join}
       WHERE ${eligibility.clauses.join(" AND ")}`,
      this.scanSlots - 1,
      ...eligibility.args,
    );
    const row = rows[0];
    if (!row || row.due_at === null || row.due_at === undefined) return null;
    return num(row.due_at);
  }

  async listReviewsForGame(gameId: string): Promise<ReviewRecord[]> {
    const rows = await this.#sql.execute(
      `SELECT * FROM reviews WHERE game_id = ? ORDER BY completed_at DESC NULLS LAST, pgn_hash ASC`,
      gameId,
    );
    return rows.map(mapReviewRow);
  }

  async getReviewForGame(gameId: string, profileId?: string): Promise<ReviewRecord | null> {
    const rows = profileId
      ? await this.#sql.execute(
          `SELECT r.* FROM reviews r
           JOIN games g ON g.game_id = r.game_id AND g.pgn_hash = r.pgn_hash
           WHERE r.game_id = ? AND r.profile_id = ?
           LIMIT 1`,
          gameId,
          profileId,
        )
      : await this.#sql.execute(
          `SELECT r.* FROM reviews r
           JOIN games g ON g.game_id = r.game_id AND g.pgn_hash = r.pgn_hash
           WHERE r.game_id = ?
           ORDER BY r.completed_at DESC NULLS LAST
           LIMIT 1`,
          gameId,
        );
    return rows[0] ? mapReviewRow(rows[0]) : null;
  }

  async getReviewInsights(gameId: string, pgnHash: string, profileId: string): Promise<GameInsight[]> {
    return (await this.getReviewInsightSnapshot(gameId, pgnHash, profileId)).insights;
  }

  async getReviewInsightSnapshot(gameId: string, pgnHash: string, profileId: string) {
    const [row] = await this.#sql.execute(
      `SELECT insights_version, insights_json FROM reviews WHERE game_id = ? AND pgn_hash = ? AND profile_id = ?`,
      gameId, pgnHash, profileId,
    );
    return {
      version: num(row?.insights_version),
      insights: row?.insights_json ? JSON.parse(str(row.insights_json)) as GameInsight[] : [],
    };
  }

  async backfillCompletedReviewInsights(review: ReviewRecord, insights: ReadonlyArray<GameInsight>): Promise<void> {
    await this.#sql.execute(
      `UPDATE reviews SET insights_json = ?, insights_version = ?
       WHERE game_id = ? AND pgn_hash = ? AND profile_id = ? AND phase = 'completed'
         AND fence = ? AND insights_version < ? AND EXISTS (
           SELECT 1 FROM games g WHERE g.game_id = reviews.game_id AND g.pgn_hash = reviews.pgn_hash
         )`,
      JSON.stringify(insights), GAME_INSIGHTS_VERSION, review.gameId, review.pgnHash,
      review.profileId, review.fence, GAME_INSIGHTS_VERSION,
    );
  }

  async getMomentsForReview(
    gameId: string,
    pgnHash: string,
    profileId: string,
  ): Promise<MomentRecord[]> {
    const revisionId = `${pgnHash}:${profileId}`;
    const rows = await this.#sql.execute(
      `SELECT * FROM moments
       WHERE game_id = ? AND revision_id = ?
       ORDER BY ply ASC`,
      gameId,
      revisionId,
    );
    return rows.map(mapMomentRow);
  }

  async listTimeline(opts?: { gameId?: string; limit?: number }): Promise<TimelineRecord[]> {
    const limit = Math.max(1, Math.min(500, opts?.limit ?? 50));
    const rows = opts?.gameId
      ? await this.#sql.execute(
          `SELECT * FROM timeline WHERE game_id = ? ORDER BY at ASC, id ASC LIMIT ?`,
          opts.gameId,
          limit,
        )
      : await this.#sql.execute(
          `SELECT * FROM timeline ORDER BY at DESC, id DESC LIMIT ?`,
          limit,
        );
    return rows.map(mapTimelineRow);
  }
}
