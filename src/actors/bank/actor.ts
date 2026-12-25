import { todayPlan } from "./today.ts";
import { kingPracticeSource } from "./king-practice.ts";
import { continuation } from "../../drill/continuation.ts";
import { SearchAhead } from "../../drill/ahead.ts";
import { nextBlitz, saveBlitz } from "./blitz.ts";
import { checkAlternative } from "../../puzzles/alternatives.ts";
import { isFixed, practiceHistory, practicePositions, reviewAt, type PracticeCache } from "./practice.ts";
import { DrillStore } from "./drills.ts";
import { judgeMove, type Submission } from "../../drill/judge.ts";
import { actor, UserError, type ActorSchedule } from "rivetkit";
import type { ExactConversionProbe } from "../../domain/classify-conversion.ts";
import type { Deferral } from "../../puzzles/types.ts";
import { db } from "rivetkit/db";
import {
  DEFAULT_ANALYSIS_PROFILE,
  type AnalysisProfile,
  type ApplyGameMeta,
  type ApplyGameResult,
  type EngineService,
  type MomentSummary,
  type Provider,
  type TimeClass,
} from "../../domain/types.ts";
import {
  computeBackoffMs,
  createChessComImporter,
  type ChessComImporter,
} from "../../import/chesscom.ts";
import { createResumableReviewRunner, readOrBackfillReviewInsights } from "../../review/index.ts";
import {
  DEFAULT_PROGRESS_GAMES,
  DEFAULT_PROGRESS_WEEKS,
  MAX_PROGRESS_GAMES,
  MAX_PROGRESS_WEEKS,
  getPlayerProgress, type ProgressSelection,
} from "../../progress/query.ts";
import { getImportProgress } from "../../progress/import.ts";
import type { LineResult } from "../../domain/opening.ts";
import { openings, type OpeningCache } from "../../progress/openings.ts";
import { reviewRevision, scoresHash } from "../../domain/review-revision.ts";
import { migrateBankSchema } from "./schema.ts";
import { learnedLines, saveLine } from "./lines.ts";
import { coachResult, extendsResult, modeOf, type CoachResult } from "../../domain/coach.ts";
import {
  POLL_ACTION,
  RECOVERY_ACTION,
  WORK_ACTION,
  armRecoveryWake,
  clearRecoveryWakes,
  reconcilePollSchedule,
  reconcileWorkSchedule,
} from "./schedule.ts";
import {
  BankStore,
  type GameSelection,
  DEFAULT_IMPORT_CHUNK_SIZE,
  DEFAULT_POLL_INTERVAL_MS,
  num,
} from "./store.ts";

export interface NemesisApplyClient {
  applyGame(
    playerId: string,
    gameId: string,
    profileVersion: string,
    momentSummaries: ReadonlyArray<MomentSummary>,
    meta?: ApplyGameMeta,
  ): Promise<ApplyGameResult>;
}

export interface ReviewSliceOutcome {
  readonly status: "idle" | "progressed" | "committed" | "completed" | "failed" | "stale_fence";
  readonly gameId?: string;
  readonly cursor?: number;
  readonly totalSteps?: number;
  readonly momentCount?: number;
  readonly nemesisCommitHash?: string | null;
  readonly hasMoreWork: boolean;
  readonly yielded?: boolean;
}

/** Until this many games are checked, a player goes before the others. */
const FIRST_GAMES = 3;

export interface ReviewRunner {
  runSlice(input: {
    readonly playerId: string;
    readonly store: BankStore;
    readonly engine: EngineService;
    readonly profile: AnalysisProfile;
    readonly sliceSize: number;
    readonly leaseMs: number;
    readonly deadlineAt?: number;
    readonly freshBudgetMs?: number;
    readonly signal?: AbortSignal;
    /** The engine takes these positions before other players'. */
    readonly first?: boolean;
    readonly now: () => number;
    readonly gameId?: string;
    readonly ignoreLease?: boolean;
    readonly exactConversion?: ExactConversionProbe;
    readonly applyToNemesis: (
      gameId: string,
      profileVersion: string,
      momentSummaries: ReadonlyArray<MomentSummary>,
      meta?: ApplyGameMeta,
    ) => Promise<ApplyGameResult>;
    readonly onAfterNemesisApplyBeforeBankRecord?: (info: {
      playerId: string;
      gameId: string;
      commitHash: string;
    }) => void | Promise<void>;
  }): Promise<ReviewSliceOutcome>;
}

export interface PollArchivesOutcome {
  readonly skippedStale: boolean;
  readonly coalesced?: boolean;
  readonly backedOff?: boolean;
  readonly imported: number;
  readonly skipped: number;
  readonly revised: number;
  readonly enqueuedReviews: number;
  readonly totalGames: number;
  readonly nextPollAt: number | null;
  readonly rateLimited?: boolean;
  readonly indexError?: string | null;
  readonly indexStatus?: "ok" | "rate_limited" | "error" | "backed_off";
  readonly months: ReadonlyArray<{
    readonly month: string;
    readonly status: string;
    readonly gamesCount: number;
    readonly etag: string | null;
  }>;
}

export interface MistakeBankDeps {
  readonly practiceCache?: PracticeCache;
  readonly importer?: ChessComImporter;
  readonly engine?: EngineService;
  readonly reviewRunner?: ReviewRunner;
  readonly exactConversion?: ExactConversionProbe;
  readonly nemesis?: NemesisApplyClient;
  readonly nemesisAuthToken?: string;
  readonly profile?: AnalysisProfile;
  readonly defaultPollIntervalMs?: number;
  /** For a server with many players: look for new games more rarely while a player stays away, and at last not at all. Unset: always at the same pace. */
  readonly idlePoll?: { readonly afterMs: number; readonly everyMs: number; readonly stopAfterMs: number };
  readonly overdueWakeGraceMs?: number;
  readonly recoveryWakeDelayMs?: number;
  readonly pollLeaseMs?: number;
  readonly pollTimeoutMs?: number;
  readonly importChunkSize?: number;
  readonly sliceSize?: number;
  readonly leaseMs?: number;
  readonly actionTimeoutMs?: number;
  readonly actionReserveMs?: number;
  readonly sleepTimeoutMs?: number;
  readonly now?: () => number;
  readonly random?: () => number;
  readonly onWake?: (info: { playerId: string }) => void | Promise<void>;
  readonly onSleep?: (info: { playerId: string }) => void | Promise<void>;
  readonly onAfterPoll?: (info: { playerId: string; imported: number; totalGames: number }) => void;
  readonly onAfterImportChunk?: (info: {
    playerId: string;
    month: string;
    chunkIndex: number;
    totalChunks: number;
    gamesInChunk: number;
  }) => void | Promise<void>;
  readonly onAfterSqliteCommitBeforeSchedule?: (info: {
    playerId: string;
    operation: "configure" | "pollArchives" | "enqueueReview" | "processWork";
  }) => void | Promise<void>;
  readonly onAfterReviewSlice?: (info: {
    playerId: string;
    outcome: ReviewSliceOutcome;
  }) => void | Promise<void>;
  readonly onAfterNemesisApplyBeforeBankRecord?: (info: {
    playerId: string;
    gameId: string;
    commitHash: string;
  }) => void | Promise<void>;
}

interface BankVars {
  store: BankStore | null;
  readonly scanSlots: number;
  scheduleQueue: Promise<void>;
  /** When the last request of a page or another actor was answered. */
  usedAt?: number;
  /** When that was last written down. Once in ten minutes is enough. */
  savedUseAt?: number;
  inFlightPoll: {
    configGeneration: number;
    promise: Promise<PollArchivesOutcome>;
  } | null;
}

function storeOf(c: { db: any; vars: BankVars }): BankStore {
  if (!c.vars.store) {
    c.vars.store = new BankStore(c.db, c.vars.scanSlots);
  }
  return c.vars.store;
}

function serializeSchedule<T>(
  c: { vars: BankVars },
  fn: () => Promise<T>,
): Promise<T> {
  const next = c.vars.scheduleQueue.then(fn, fn);
  c.vars.scheduleQueue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

function playerIdOf(key: ReadonlyArray<string>): string {
  return key[0] ?? "default";
}

function validateNemesisReceipt(result: unknown): ApplyGameResult {
  if (
    !result ||
    typeof result !== "object" ||
    typeof (result as { commitHash?: unknown }).commitHash !== "string" ||
    (result as { commitHash: string }).commitHash.trim().length === 0
  ) {
    throw new Error("Nemesis publication returned a missing or invalid commitHash receipt");
  }
  return result as ApplyGameResult;
}

async function callNemesisActor(
  c: { client: <R = any>() => any; key: string[]; db: any; vars: BankVars },
  deps: MistakeBankDeps,
  profileId: string,
  gameId: string,
  profileVersion: string,
  momentSummaries: ReadonlyArray<MomentSummary>,
  meta?: ApplyGameMeta,
): Promise<ApplyGameResult> {
  const playerId = playerIdOf(c.key);
  const store = storeOf(c);
  const game = meta?.pgn !== undefined && meta.insights !== undefined ? null : await store.getGame(gameId);
  const enrichedMeta: ApplyGameMeta = {
    ...meta,
    ...(game && (meta?.pgnHash === undefined || meta.pgnHash === game.pgnHash)
      ? {
          pgn: game.pgn,
          insights: await store.getReviewInsights(gameId, game.pgnHash, profileId),
        }
      : {}),
    ...(deps.nemesisAuthToken !== undefined ? { authToken: deps.nemesisAuthToken } : {}),
  };
  if (deps.nemesis) {
    const res = await deps.nemesis.applyGame(
      playerId,
      gameId,
      profileVersion,
      momentSummaries,
      enrichedMeta,
    );
    return validateNemesisReceipt(res);
  }
  const client = c.client() as Record<string, any>;
  const nemesisNs = client?.nemesis;
  if (!nemesisNs || typeof nemesisNs.getOrCreate !== "function") {
    throw new Error("Nemesis actor client is unavailable");
  }
  const handle = nemesisNs.getOrCreate([playerId]);
  if (typeof handle?.applyGame !== "function") {
    throw new Error("Nemesis actor handle does not expose applyGame");
  }
  const res = await handle.applyGame(
    gameId,
    profileVersion,
    momentSummaries,
    enrichedMeta,
  );
  return validateNemesisReceipt(res);
}

export function createMistakeBankActor(deps: MistakeBankDeps = {}) {
  const importer = deps.importer ?? createChessComImporter();
  const ahead = new SearchAhead(deps.engine);
  const reviewRunner = deps.reviewRunner ?? (deps.engine ? createResumableReviewRunner() : undefined);
  const scanSlots = deps.reviewRunner ? 1 : Math.max(1, Math.min(2, deps.engine?.backgroundConcurrency ?? 1));
  const scheduledBatch = scanSlots > 1 ? { maxSlices: 6 } : {};
  const now = deps.now ?? Date.now;
  const random = deps.random ?? Math.random;
  const profile = deps.profile ?? DEFAULT_ANALYSIS_PROFILE;
  const defaultPollIntervalMs = deps.defaultPollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const overdueWakeGraceMs = deps.overdueWakeGraceMs ?? 1_500;
  const recoveryWakeDelayMs = deps.recoveryWakeDelayMs ?? 3_000;
  const pollLeaseMs = deps.pollLeaseMs ?? 30_000;
  const importChunkSize = deps.importChunkSize ?? DEFAULT_IMPORT_CHUNK_SIZE;
  const defaultSliceSize = deps.sliceSize ?? 12;
  const defaultLeaseMs = deps.leaseMs ?? 30_000;
  const actionTimeoutMs = deps.actionTimeoutMs ?? 55_000;
  const actionReserveMs =
    deps.actionReserveMs ?? Math.min(5_000, Math.max(500, Math.floor(actionTimeoutMs * 0.15)));
  const pollTimeoutMs =
    deps.pollTimeoutMs ??
    Math.max(1_000, Math.min(pollLeaseMs - 500, actionTimeoutMs - actionReserveMs));
  const sleepTimeoutMs = deps.sleepTimeoutMs ?? 30_000;

  function assertSupportedProfileId(profileId: string): void {
    if (profileId !== profile.profileId) {
      throw new UserError(
        `Unsupported analysis profile "${profileId}" (worker supports "${profile.profileId}")`,
        { code: "unsupported_profile" },
      );
    }
  }

  async function ensurePlayerConfig(c: { key: string[]; db: any; vars: BankVars }) {
    const store = storeOf(c);
    return store.ensureConfig({
      account: playerIdOf(c.key),
      pollIntervalMs: defaultPollIntervalMs,
      profileId: profile.profileId,
      autoReview: Boolean(deps.engine && reviewRunner),
      now: now(),
    });
  }

  function importProgress(c: { key: string[]; db: any }, cfg: Awaited<ReturnType<typeof ensurePlayerConfig>>) {
    return getImportProgress(c.db, {
      playerId: playerIdOf(c.key),
      profileId: cfg.profileId,
      archivesFound: cfg.archiveMonths,
      discoveryStarted: cfg.discoveryStarted,
      indexFailure: cfg.indexFailures > 0
        ? { message: cfg.indexLastError ?? "Archive index lookup failed", retryAt: cfg.nextPollAt }
        : null,
      backfillPending: cfg.backfillPending,
      autoReview: cfg.autoReview,
    });
  }

  async function reconcileDrills(c: { db: any; schedule: ActorSchedule }) {
    const next = await new DrillStore(c.db).nextAlarm(now(), profile.profileId);
    const alarms = (await c.schedule.list()).filter((alarm) => alarm.action === "drillsDue");
    const keep = alarms.find((alarm) => alarm.runAt === next);
    if (next !== null && !keep) await c.schedule.at(next, "drillsDue");
    for (const alarm of alarms) {
      if (alarm.id !== keep?.id) await c.schedule.cancel(alarm.id);
    }
  }

  async function reconcileAllFromSqlite(
    c: { key: string[]; db: any; vars: BankVars; schedule: ActorSchedule },
    opts: {
      readonly pollOverdueGraceMs?: number;
      readonly workMinDelayMs?: number;
      readonly clearRecovery?: boolean;
    } = {},
  ) {
    return serializeSchedule(c, async () => {
      const cfg = await ensurePlayerConfig(c);
      const store = storeOf(c);
      const currentNow = now();

      const pollSched = await reconcilePollSchedule(c.schedule, {
        nextPollAt: cfg.nextPollAt,
        generation: cfg.pollGeneration,
        now: currentNow,
        ...(opts.pollOverdueGraceMs !== undefined
          ? { overdueGraceMs: opts.pollOverdueGraceMs }
          : {}),
      });

      let workSched: { armedId: string | null; runAt: number | null; cancelled: number };
      if (deps.engine && reviewRunner && cfg.autoReview) {
        const dueAt = await store.getNextPendingReviewDueAt({
          profileId: profile.profileId,
        });
        workSched = await reconcileWorkSchedule(c.schedule, {
          dueAt,
          now: currentNow,
          minDelayMs: opts.workMinDelayMs ?? 50,
          ...scheduledBatch,
        });
      } else {
        workSched = await reconcileWorkSchedule(c.schedule, {
          dueAt: null,
          now: currentNow,
        });
      }

      await reconcileDrills(c);

      if (opts.clearRecovery !== false) {
        await clearRecoveryWakes(c.schedule);
      }
      return { config: cfg, pollSchedule: pollSched, workSchedule: workSched };
    });
  }

  return actor({
    options: {
      actionTimeout: actionTimeoutMs,
      sleepTimeout: sleepTimeoutMs,
    },
    createVars: (): BankVars => ({
      store: null,
      scanSlots,
      scheduleQueue: Promise.resolve(),
      inFlightPoll: null,
    }),
    db: db({
      onMigrate: async (sql) => {
        await migrateBankSchema(sql);
      },
    }),
    onWake: async (c) => {
      await deps.onWake?.({ playerId: playerIdOf(c.key) });
      await reconcileAllFromSqlite(
        c as unknown as { key: string[]; db: any; vars: BankVars; schedule: ActorSchedule },
        {
          pollOverdueGraceMs: overdueWakeGraceMs,
          workMinDelayMs: overdueWakeGraceMs,
          clearRecovery: true,
        },
      );
    },
    onSleep: async (c) => {
      await deps.onSleep?.({ playerId: playerIdOf(c.key) });
    },
    onBeforeActionResponse: (c, _name, _args, output) => {
      const vars = c.vars as BankVars;
      if (c.conns.size) {
        vars.usedAt = Date.now();
        if (deps.idlePoll && now() - (vars.savedUseAt ?? 0) > 10 * 60_000) {
          vars.savedUseAt = now();
          const bank = c as unknown as Parameters<typeof reconcileAllFromSqlite>[0];
          void storeOf(bank).markUsed(vars.savedUseAt)
            .then(due => due ? reconcileAllFromSqlite(bank, { pollOverdueGraceMs: 0, clearRecovery: false }) : undefined).catch(() => {});
        }
      }
      return output;
    },
    actions: {
      importRematch: async (c, game: import("../../domain/types.ts").ImportedGame, token: string) => {
        if (!deps.nemesisAuthToken || token !== deps.nemesisAuthToken) {
          throw new UserError("Unauthorized", { code: "unauthorized" });
        }
        if (game.provider !== "rematch" || game.gameId !== `rematch:${game.externalId}`) {
          throw new UserError("Invalid rematch game", { code: "invalid_game" });
        }
        await serializeSchedule(c, () => armRecoveryWake(c.schedule as ActorSchedule, { now: now() }));
        const cfg = await ensurePlayerConfig(c);
        await storeOf(c).importGame(game, cfg.profileId, now());
        await reconcileAllFromSqlite(c, { clearRecovery: true });
      },

      checkBlitzMove: async (_c, input: { fen: string; solution: string; move: string }) => ({
        accepted: await checkAlternative(deps.engine, input.fen, input.solution, input.move),
      }),

      nextBlitzRound: async (c) => {
        const cfg = await ensurePlayerConfig(c);
        return nextBlitz(c.db, cfg.profileId, now());
      },

      blitzAnswers: async (c, input: unknown) => {
        const saved = await saveBlitz(c.db, input, now());
        if (!saved) throw new UserError("Invalid Blitz answers", { code: "invalid_blitz" });
        return saved;
      },

      drillLine: async (_c, input: { fen: string; move?: string }) => {
        if (!deps.engine) return null;
        return continuation(deps.engine, input.fen, input.move);
      },

      previewAttempt: async (c, input: Submission) => {
        const source = await new DrillStore(c.db).assigned(input, now);
        if (!source || "consumed" in source) return { status: "expired" } as const;
        if (!deps.engine) return { status: "indeterminate" } as const;
        ahead.drop(input.assignmentId);
        const verdict = await judgeMove({ ...source.position, pgn: source.pgn }, input, deps.engine, deps.exactConversion);
        if (verdict.status === "graded" && verdict.movePassed) ahead.follow(verdict.candidateLine);
        return verdict;
      },

      openingDrill: async (c, input: { opening: string; color?: import("../../domain/types.ts").Color; more?: boolean }) =>
        new DrillStore(c.db).forOpening(now(), (await ensurePlayerConfig(c)).profileId, input.opening, input),

      nextDrill: async (c, input?: { momentId?: string }) => {
        const drills = new DrillStore(c.db);
        const cfg = await ensurePlayerConfig(c);
        const queue = input?.momentId === undefined
          ? await drills.next(now(), cfg.profileId, storeOf(c), playerIdOf(c.key), deps.practiceCache)
          : await drills.forMoment(now(), cfg.profileId, input.momentId);
        const assignment = queue.assignment;
        if (assignment?.source === "own" && deps.engine?.evaluateAhead) {
          // Start on the likely answers while the player looks at the board. Never fail the board over it.
          const source = await drills.assigned({ assignmentId: assignment.id }, now).catch(() => null);
          if (source && !("consumed" in source)) ahead.add(playerIdOf(c.key), assignment.id, { ...source.position, pgn: source.pgn });
        }
        return queue;
      },

      submitAttempt: async (c, input: Submission | Deferral) => {
        if (!input || typeof input.assignmentId !== "string" || !/^[\w-]{1,128}$/.test(input.assignmentId)) {
          return { status: "invalid" } as const;
        }
        const drills = new DrillStore(c.db, deps.engine);
        if ("defer" in input) {
          if (input.defer !== true || typeof input.day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(input.day)) {
            return { status: "invalid" } as const;
          }
          return drills.submit(input, now, async () => ({ status: "indeterminate" }));
        }
        if (typeof input.attemptId !== "string" || !/^[\w-]{1,128}$/.test(input.attemptId)
          || typeof input.move !== "string" || !/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(input.move)
          || ("hinted" in input && typeof input.hinted !== "boolean")
          || ("step" in input && (typeof input.step !== "number" || !Number.isSafeInteger(input.step) || input.step < 0))
          || (input.square !== null && (typeof input.square !== "string" || !/^[a-h][1-8]$/.test(input.square)))) {
          return { status: "invalid" } as const;
        }
        const result = await drills.submit(input, now, async (position) => {
          if (!deps.engine) return { status: "indeterminate" };
          const verdict = await judgeMove(position, input, deps.engine, deps.exactConversion);
          if (verdict.status === "graded") {
            await serializeSchedule(c, () => armRecoveryWake(c.schedule as ActorSchedule, { now: now() }));
          }
          return verdict;
        });
        ahead.drop(input.assignmentId);
        if (result.status === "graded") {
          await serializeSchedule(c, () => reconcileDrills(c));
        }
        return result;
      },

      drillsDue: async (c) => {
        await serializeSchedule(c, () => reconcileDrills(c));
      },

      reconcileSchedules: async (c) => {
        const reconciled = await reconcileAllFromSqlite(
          c as unknown as { key: string[]; db: any; vars: BankVars; schedule: ActorSchedule },
          {
            pollOverdueGraceMs: 0,
            workMinDelayMs: 50,
            clearRecovery: true,
          },
        );
        return {
          pollSchedule: reconciled.pollSchedule,
          workSchedule: reconciled.workSchedule,
        };
      },

      configure: async (
        c,
        input?: {
          account?: string;
          provider?: Provider;
          pollIntervalMs?: number;
          nextPollAt?: number;
          profileId?: string;
          autoReview?: boolean;
        },
      ) => {
        if (input?.profileId !== undefined) {
          assertSupportedProfileId(input.profileId);
        }
        const store = storeOf(c);
        await ensurePlayerConfig(c);

        // P1-4: arm a durable pre-commit recovery wake BEFORE committing to SQLite.
        await serializeSchedule(c, () =>
          armRecoveryWake(c.schedule as ActorSchedule, {
            now: now(),
            delayMs: recoveryWakeDelayMs,
          }),
        );

        const cfg = await store.updateConfig({
          ...(input?.provider !== undefined ? { provider: input.provider } : {}),
          ...(input?.account !== undefined ? { account: input.account } : {}),
          ...(input?.pollIntervalMs !== undefined
            ? { pollIntervalMs: num(input.pollIntervalMs) }
            : {}),
          ...(input?.nextPollAt !== undefined ? { nextPollAt: num(input.nextPollAt) } : {}),
          ...(input?.profileId !== undefined ? { profileId: input.profileId } : {}),
          ...(input?.autoReview !== undefined ? { autoReview: input.autoReview } : {}),
          now: now(),
        });

        await deps.onAfterSqliteCommitBeforeSchedule?.({
          playerId: playerIdOf(c.key),
          operation: "configure",
        });

        const reconciled = await reconcileAllFromSqlite(
          c as unknown as { key: string[]; db: any; vars: BankVars; schedule: ActorSchedule },
          { pollOverdueGraceMs: 0, workMinDelayMs: 50, clearRecovery: true },
        );

        return { config: cfg, schedule: reconciled.pollSchedule };
      },

      getStorageStats: async (c) => {
        const [row] = await c.db.execute(`
          SELECT page_count * page_size AS bytes,
                 (SELECT COUNT(*) FROM evaluations) AS evaluations
          FROM pragma_page_count(), pragma_page_size()
        `);
        return { sqliteBytes: num(row?.bytes), evaluations: num(row?.evaluations) };
      },

      getImportProgress: async (c) => importProgress(c, await ensurePlayerConfig(c)),

      startImport: async (c) => {
        await ensurePlayerConfig(c);
        await serializeSchedule(c, () => armRecoveryWake(c.schedule as ActorSchedule, { now: now() }));
        await storeOf(c).startImport(now());
        const { config } = await reconcileAllFromSqlite(c, { clearRecovery: true });
        return importProgress(c, config);
      },

      pollArchives: async (
        c,
        input?: { generation?: number; force?: boolean; ignoreBackoff?: boolean },
      ): Promise<PollArchivesOutcome> => {
        const currentCfg = await ensurePlayerConfig(c);

        // P1-3: coalesce concurrent timer & manual polls for the same configGeneration.
        if (
          c.vars.inFlightPoll &&
          c.vars.inFlightPoll.configGeneration === currentCfg.configGeneration
        ) {
          const shared = await c.vars.inFlightPoll.promise;
          return { ...shared, coalesced: true };
        }

        const runPoll = async (): Promise<PollArchivesOutcome> => {
          const store = storeOf(c);
          const startedAt = now();
          const incomingGen =
            input?.generation !== undefined ? num(input.generation) : undefined;

          // P1-3: Claim the poll lease in SQLite BEFORE any network I/O.
          const claim = await store.claimPoll({
            now: startedAt,
            leaseMs: pollLeaseMs,
            ...(input?.force !== undefined ? { force: input.force } : {}),
            ...(incomingGen !== undefined ? { incomingGeneration: incomingGen } : {}),
          });

          if (claim.status === "stale_generation") {
            await serializeSchedule(c, () =>
              reconcilePollSchedule(c.schedule as ActorSchedule, {
                nextPollAt: claim.config.nextPollAt,
                generation: claim.config.pollGeneration,
                now: startedAt,
              }),
            );
            return {
              skippedStale: true,
              imported: 0,
              skipped: 0,
              revised: 0,
              enqueuedReviews: 0,
              totalGames: (await store.getCounts()).games,
              nextPollAt: claim.config.nextPollAt,
              months: [],
            };
          }

          if (claim.status === "already_in_flight") {
            return {
              skippedStale: false,
              coalesced: true,
              imported: 0,
              skipped: 0,
              revised: 0,
              enqueuedReviews: 0,
              totalGames: (await store.getCounts()).games,
              nextPollAt: claim.config.nextPollAt,
              months: [],
            };
          }

          const { pollFence, configGeneration, config: cfg } = claim;

          try {
            // 1. Read stored month validators & index retry state before network I/O.
            const validators = await store.getMonthValidators(cfg.provider, cfg.account);
            const actionAbortSignal = (c as { abortSignal?: AbortSignal }).abortSignal;

            // 2. Network fetch OUTSIDE any SQLite transaction, under one cancellation budget (P1-7).
            const pollRes = await importer.poll(cfg.account, validators, {
              indexState: {
                failures: cfg.indexFailures,
                nextPollAt: cfg.indexNextPollAt,
                lastError: cfg.indexLastError,
              },
              timeoutMs: pollTimeoutMs,
              ...(actionAbortSignal ? { signal: actionAbortSignal } : {}),
              ...(input?.ignoreBackoff !== undefined
                ? { ignoreBackoff: input.ignoreBackoff }
                : {}),
            });
            const finishedAt = now();

            // 3. Compute next poll time & persisted index/month retry deadlines (honoring Retry-After).
            const away = finishedAt - Math.max(cfg.usedAt, c.vars.savedUseAt ?? 0), idle = deps.idlePoll;
            let nextPollAt = finishedAt + (idle && away > idle.afterMs ? Math.max(idle.everyMs, cfg.pollIntervalMs) : cfg.pollIntervalMs);
            const monthNextPollAt = new Map<string, number>();
            const indexStatus =
              pollRes.indexStatus ??
              (pollRes.indexBackedOff
                ? "backed_off"
                : pollRes.indexError
                  ? pollRes.rateLimited
                    ? "rate_limited"
                    : "error"
                  : "ok");
            let indexNextPollAt = cfg.indexNextPollAt;

            if (indexStatus === "backed_off") {
              nextPollAt = Math.max(
                finishedAt + (pollRes.retryAfterMs ?? 1_000),
                cfg.indexNextPollAt,
                cfg.nextPollAt ?? 0,
              );
            } else if (indexStatus === "rate_limited" || indexStatus === "error") {
              const nextIndexFailures = cfg.indexFailures + 1;
              const backoffMs = computeBackoffMs(nextIndexFailures, pollRes.retryAfterMs, {
                random,
              });
              indexNextPollAt = finishedAt + backoffMs;
              nextPollAt = Math.max(
                finishedAt + (pollRes.rateLimited ? Math.max(backoffMs, cfg.pollIntervalMs) : backoffMs),
                indexNextPollAt,
              );
            } else {
              indexNextPollAt = 0;
            }

            for (const m of pollRes.months) {
              if (m.status === "backed_off") {
                continue;
              }
              if (m.status === "rate_limited" || m.status === "error") {
                const prevFailures = validators.get(m.month)?.failures ?? 0;
                const backoffMs = computeBackoffMs(prevFailures + 1, m.retryAfterMs, { random });
                const monthDue = finishedAt + backoffMs;
                monthNextPollAt.set(m.month, monthDue);
                if (m.status === "rate_limited") {
                  nextPollAt = Math.max(nextPollAt, monthDue);
                }
              } else {
                monthNextPollAt.set(m.month, finishedAt + cfg.pollIntervalMs);
              }
            }

            if (pollRes.backfillPending && !pollRes.rateLimited && indexStatus === "ok") {
              nextPollAt = Math.min(nextPollAt, Math.max(finishedAt + 1_000, pollRes.backfillRetryAt ?? 0));
            }

            // A name Chess.com does not know is a typing mistake, not a server that will come back. "Check again" and
            // "Import games" ask once more. And nobody has to look for the games of a player who left.
            const unknown = indexStatus === "error" && /^(?:404|410)\b/.test(pollRes.indexError ?? "") && cfg.archiveMonths === null;
            if (unknown) indexNextPollAt = 0;
            const over = unknown || Boolean(idle && away > idle.stopAfterMs && !pollRes.backfillPending);

            // P1-4: arm a durable pre-commit recovery wake BEFORE committing to SQLite.
            await serializeSchedule(c, () =>
              armRecoveryWake(c.schedule as ActorSchedule, {
                now: finishedAt,
                delayMs: recoveryWakeDelayMs,
              }),
            );

            // 4. Commit conditionally against (pollFence, configGeneration) in chunks (P1-3 + P2).
            const committed = await store.commitPollResult({
              provider: cfg.provider,
              account: cfg.account,
              profileId: cfg.profileId,
              now: finishedAt,
              nextPollAt: over ? null : nextPollAt,
              months: pollRes.months,
              monthNextPollAt,
              indexError: pollRes.indexError,
              indexStatus,
              indexNextPollAt,
              ...(pollRes.archiveMonths === undefined ? {} : { archiveMonths: pollRes.archiveMonths }),
              ...(pollRes.backfillPending === undefined ? {} : { backfillPending: pollRes.backfillPending }),
              pollFence,
              expectedConfigGeneration: configGeneration,
              chunkSize: importChunkSize,
              ...(deps.onAfterImportChunk
                ? {
                    onAfterImportChunk: (info) =>
                      deps.onAfterImportChunk!({
                        playerId: playerIdOf(c.key),
                        ...info,
                      }),
                  }
                : {}),
            });

            if (committed.staleFence) {
              // Fenced out by a newer claim or config change; reconcile against current SQLite.
              await reconcileAllFromSqlite(
                c as unknown as { key: string[]; db: any; vars: BankVars; schedule: ActorSchedule },
                { pollOverdueGraceMs: 0, workMinDelayMs: 50, clearRecovery: true },
              );
              return {
                skippedStale: true,
                imported: 0,
                skipped: 0,
                revised: 0,
                enqueuedReviews: 0,
                totalGames: committed.totalGames,
                nextPollAt: committed.nextPollAt,
                months: [],
              };
            }

            await deps.onAfterSqliteCommitBeforeSchedule?.({
              playerId: playerIdOf(c.key),
              operation: "pollArchives",
            });

            // 5. Re-arm poll + work schedules serialized OUTSIDE any tx, then clear recovery wake.
            await reconcileAllFromSqlite(
              c as unknown as { key: string[]; db: any; vars: BankVars; schedule: ActorSchedule },
              { pollOverdueGraceMs: 0, workMinDelayMs: 50, clearRecovery: true },
            );

            deps.onAfterPoll?.({
              playerId: playerIdOf(c.key),
              imported: committed.imported,
              totalGames: committed.totalGames,
            });

            return {
              skippedStale: false,
              coalesced: false,
              backedOff: indexStatus === "backed_off",
              imported: committed.imported,
              skipped: committed.skipped,
              revised: committed.revised,
              enqueuedReviews: committed.enqueuedReviews,
              totalGames: committed.totalGames,
              nextPollAt: committed.nextPollAt,
              rateLimited: pollRes.rateLimited,
              indexError: pollRes.indexError,
              indexStatus,
              months: pollRes.months.map((m) => ({
                month: m.month,
                status: m.status,
                gamesCount: m.games.length,
                etag: m.etag,
              })),
            };
          } catch (err) {
            await store.releasePollClaim(pollFence).catch(() => {});
            throw err;
          }
        };

        const promise = runPoll();
        c.vars.inFlightPoll = { configGeneration: currentCfg.configGeneration, promise };
        try {
          const outcome = await promise;
          // A closed Mac wakes for some 45 seconds every quarter of an hour, just for this. Still being awake when
          // it sleeps again costs 17 seconds at the next request, so an actor nobody uses goes back to sleep at once.
          if (input?.generation !== undefined && !outcome.enqueuedReviews && !c.conns.size && Date.now() - (c.vars.usedAt ?? 0) > sleepTimeoutMs) c.sleep();
          return outcome;
        } finally {
          if (c.vars.inFlightPoll?.promise === promise) {
            c.vars.inFlightPoll = null;
          }
        }
      },

      // `pgn: false` leaves the moves out (""), three quarters of a long list, for callers that only need the rows.
      listGames: async (c, opts?: { limit?: number; offset?: number; selection?: GameSelection; pgn?: boolean }) => {
        const cfg = await ensurePlayerConfig(c);
        const store = storeOf(c);
        // The list describes the same review getReview returns: the configured profile's.
        const games = await store.listGames({
          profileId: cfg.profileId,
          ...(opts?.limit !== undefined ? { limit: num(opts.limit) } : {}),
          ...(opts?.selection !== undefined ? { selection: opts.selection } : {}),
          ...(opts?.offset !== undefined ? { offset: num(opts.offset) } : {}),
        });
        return {
          playerId: playerIdOf(c.key),
          count: games.length,
          games: opts?.pgn === false ? games.map(game => ({ ...game, pgn: "" })) : games,
        };
      },

      coachResults: async (c, input?: CoachResult) => {
        if (input) {
          const mode = modeOf(input);
          // Insert first so simultaneous snapshots cannot both observe a missing row.
          // Compare the stored JSON on update so a stale snapshot cannot erase later decisions.
          const encoded = JSON.stringify(input);
          await c.db.execute(`INSERT OR IGNORE INTO coach_attempts(lesson, completed_at, result, mode)
            VALUES (?, ?, ?, ?)`, input.id, input.at, encoded, mode);
          for (;;) {
            const [saved] = await c.db.execute(`SELECT result FROM coach_attempts WHERE lesson = ? AND completed_at = ?`,
              input.id, input.at);
            if (!saved || saved.result === encoded) break;
            const previous = coachResult(JSON.parse(String(saved.result)));
            if (!previous || !extendsResult(previous, input) || extendsResult(input, previous)) break;
            const updated = await c.db.execute(`UPDATE coach_attempts SET result = ?
              WHERE lesson = ? AND completed_at = ? AND result = ? RETURNING completed_at`,
              encoded, input.id, input.at, saved.result);
            if (updated.length) break;
          }
        }
        // Retrying never changes the baseline. Send the first and latest row per lesson and mode:
        // the first test, the first study, and the latest practice.
        const rows = await c.db.execute(`
          SELECT result FROM coach_attempts WHERE mode = 'recall' OR (lesson, mode, completed_at) IN (
            SELECT lesson, mode, MIN(completed_at) FROM coach_attempts GROUP BY lesson, mode
            UNION SELECT lesson, mode, MAX(completed_at) FROM coach_attempts GROUP BY lesson, mode
          ) ORDER BY completed_at`);
        return rows.map(row => JSON.parse(String(row.result)) as CoachResult);
      },

      practiceSchedule: async (c) => {
        const history = await practiceHistory(c.db);
        return Object.fromEntries([...history.entries].map(([key, state]) => [key, isFixed(state) ? null : reviewAt(state)]));
      },

      getToday: async (c, opts: { selection?: TimeClass; since: number }) => {
        const cfg = await ensurePlayerConfig(c);
        return todayPlan(c.db, storeOf(c), { ...opts, playerId: playerIdOf(c.key), profileId: cfg.profileId, now: now() }, deps.practiceCache);
      },

      getKingPractice: async (c) => {
        const cfg = await storeOf(c).getConfig();
        return kingPracticeSource(c.db, cfg?.profileId ?? profile.profileId, now());
      },

      getProgress: async (c, opts?: { games?: number; weeks?: number; selection?: ProgressSelection }) => {
        const cfg = await ensurePlayerConfig(c);
        return getPlayerProgress(c.db, {
          ...(opts?.selection && { selection: opts.selection }),
          playerId: playerIdOf(c.key),
          profileId: cfg.profileId,
          games: Math.max(1, Math.min(MAX_PROGRESS_GAMES, num(opts?.games, DEFAULT_PROGRESS_GAMES))),
          weeks: Math.max(1, Math.min(MAX_PROGRESS_WEEKS, num(opts?.weeks, DEFAULT_PROGRESS_WEEKS))),
          now: now(),
        }, storeOf(c), deps.practiceCache);
      },

      getOpenings: async (c, opts: { selection: TimeClass }) => {
        const cfg = await ensurePlayerConfig(c);
        return openings(c.db, storeOf(c), { playerId: playerIdOf(c.key), profileId: cfg.profileId, selection: opts.selection },
          deps.practiceCache as OpeningCache | undefined);
      },

      openingLines: async (c, result?: LineResult) => {
        if (result) await saveLine(c.db, result, now());
        return { lines: await learnedLines(c.db, now()) };
      },

      getStatus: async (c) => {
        const cfg = await ensurePlayerConfig(c);
        const store = storeOf(c);
        const [counts, imports, timeline, alarms] = await Promise.all([
          store.getCounts(),
          store.listImports(),
          store.listTimeline({ limit: 25 }),
          (c.schedule as ActorSchedule).list(),
        ]);
        const pollAlarms = alarms.filter((a) => a.action === POLL_ACTION);
        const workAlarms = alarms.filter((a) => a.action === WORK_ACTION);
        const recoveryAlarms = alarms.filter((a) => a.action === RECOVERY_ACTION);

        return {
          playerId: playerIdOf(c.key),
          config: cfg,
          lastPollAt: cfg.lastPollAt,
          nextPollAt: cfg.nextPollAt,
          counts,
          imports,
          scheduledPollCount: pollAlarms.length,
          scheduledWorkCount: workAlarms.length,
          scheduledRecoveryCount: recoveryAlarms.length,
          scheduledAlarms: alarms.map((a) => ({
            id: a.id,
            action: a.action,
            runAt: a.runAt,
            args: a.args,
          })),
          timeline,
        };
      },

      getReview: async (c, input: { gameId: string; profileId?: string; includeScan?: boolean }) => {
        const cfg = await ensurePlayerConfig(c);
        const store = storeOf(c);
        const targetProfileId = input.profileId ?? cfg.profileId;
        // The game's listed phase, revision and moment count are this profile's, like the review below.
        const game = await store.getGame(input.gameId, targetProfileId);
        if (!game) return null;

        const review = await store.getReviewForGame(input.gameId, targetProfileId);
        const moments = review
          ? await store.getMomentsForReview(review.gameId, review.pgnHash, review.profileId)
          : [];
        const insights = review
          ? await readOrBackfillReviewInsights(store, game, review, moments)
          : [];
        const evaluationCount = review
          ? await store.countScanEvaluations(review.gameId, review.pgnHash, review.profileId)
          : 0;
        const timeline = await store.listTimeline({ gameId: input.gameId, limit: 50 });

        // The owner Analysis routes reuse committed work, including during publication retries.
        const scan = input.includeScan && review && review.pgnHash === game.pgnHash &&
          (review.phase === "completed" || review.phase === "nemesis_pending")
          ? Object.fromEntries(await store.getEvaluations(game.gameId, game.pgnHash, review.profileId, "scan"))
          : undefined;
        const practiceMoments = scan && review ? practicePositions({
          ...game, moments, scan, profileId: targetProfileId, revision: game.pgnHash + ":" + targetProfileId,
        }) : moments;
        const history = input.includeScan ? await practiceHistory(c.db) : undefined;
        return {
          game,
          review,
          ...(scan && { scan }),
          ...(history && { practiceMoments, fixedPlies: practiceMoments.filter(m => isFixed(history(m.fen))).map(m => m.ply) }),
          moments,
          insights,
          evaluationCount,
          timeline,
        };
      },

      /** The revision `withBankReview` gives this review, without reading the game again. Null while it is not finished. */
      getReviewRevision: async (c, input: { gameId: string }): Promise<string | null> => {
        const { profileId } = await ensurePlayerConfig(c);
        const store = storeOf(c);
        const review = await store.getReviewForGame(input.gameId, profileId);
        if (!review || (review.phase !== "completed" && review.phase !== "nemesis_pending")) return null;
        const game = await store.getGame(input.gameId, profileId);
        if (game?.pgnHash !== review.pgnHash) return null;
        const [moments, scan] = await Promise.all([
          store.getMomentsForReview(review.gameId, review.pgnHash, review.profileId),
          store.getEvaluations(review.gameId, review.pgnHash, review.profileId, "scan"),
        ]);
        return reviewRevision(review.pgnHash, review) + ":" + scoresHash(Object.fromEntries(scan), moments);
      },

      getTimeline: async (c, opts?: { gameId?: string; limit?: number }) => {
        await ensurePlayerConfig(c);
        const store = storeOf(c);
        return store.listTimeline({
          ...(opts?.gameId !== undefined ? { gameId: opts.gameId } : {}),
          ...(opts?.limit !== undefined ? { limit: num(opts.limit) } : {}),
        });
      },

      enqueueReview: async (c, input: { gameId: string; profileId?: string }) => {
        const cfg = await ensurePlayerConfig(c);
        const targetProfileId = input.profileId ?? cfg.profileId;
        assertSupportedProfileId(targetProfileId);
        const store = storeOf(c);

        if (deps.engine && reviewRunner && cfg.autoReview) {
          await serializeSchedule(c, () =>
            armRecoveryWake(c.schedule as ActorSchedule, {
              now: now(),
              delayMs: recoveryWakeDelayMs,
            }),
          );
        }

        const review = await store.enqueueReview(input.gameId, targetProfileId);
        await deps.onAfterSqliteCommitBeforeSchedule?.({
          playerId: playerIdOf(c.key),
          operation: "enqueueReview",
        });

        if (review && deps.engine && reviewRunner && cfg.autoReview) {
          await reconcileAllFromSqlite(
            c as unknown as { key: string[]; db: any; vars: BankVars; schedule: ActorSchedule },
            { pollOverdueGraceMs: overdueWakeGraceMs, workMinDelayMs: 50, clearRecovery: true },
          );
        }
        return review;
      },

      processWork: async (
        c,
        input?: {
          maxSlices?: number;
          sliceSize?: number;
          gameId?: string;
          ignoreLease?: boolean;
          rearmNext?: boolean;
        },
      ) => {
        const cfg = await ensurePlayerConfig(c);
        const store = storeOf(c);
        if (input?.gameId !== undefined && !await store.getGame(input.gameId)) {
          throw new UserError("Game not found", { code: "game_not_found" });
        }
        const engine = deps.engine;
        if (!engine || !reviewRunner) {
          return {
            slicesRun: 0,
            outcomes: [] as ReviewSliceOutcome[],
            hasMoreWork: false,
            error: "Engine or reviewRunner not configured",
          };
        }

        if (input?.rearmNext !== false && cfg.autoReview) {
          await serializeSchedule(c, () =>
            armRecoveryWake(c.schedule as ActorSchedule, {
              now: now(),
              delayMs: recoveryWakeDelayMs,
            }),
          );
        }

        const startedAt = now();
        const freshBudgetMs = Math.max(200, actionTimeoutMs - actionReserveMs);
        const actionDeadlineAt = startedAt + freshBudgetMs;
        const maxSlices = Math.max(1, Math.min(20, num(input?.maxSlices, 1)));
        const sliceSize = Math.max(1, Math.min(25, num(input?.sliceSize, defaultSliceSize)));
        const outcomes: ReviewSliceOutcome[] = [];

        const actionAbortSignal = (c as { abortSignal?: AbortSignal }).abortSignal;
        const controller = new AbortController();
        const onActionAbort = () => {
          controller.abort(actionAbortSignal?.reason ?? new Error("Action cancelled"));
        };
        if (actionAbortSignal?.aborted) {
          controller.abort(actionAbortSignal.reason ?? new Error("Action cancelled"));
        } else {
          actionAbortSignal?.addEventListener("abort", onActionAbort, { once: true });
        }

        const parallelism = input?.gameId !== undefined || input?.ignoreLease ? 1 : scanSlots;
        // One line in front of the engine serves every player. Somebody new sees their first games before others get their old ones.
        const first = (await c.db.execute(
          `SELECT COUNT(*) AS n FROM (SELECT 1 FROM reviews WHERE profile_id = ? AND phase IN ('completed', 'nemesis_pending') LIMIT ?)`,
          profile.profileId, FIRST_GAMES))[0]!.n as number < FIRST_GAMES;
        const runSlice = async () => {
          const outcome = await reviewRunner.runSlice({
            playerId: playerIdOf(c.key),
            store,
            engine,
            profile,
            sliceSize,
            leaseMs: defaultLeaseMs,
            deadlineAt: actionDeadlineAt,
            freshBudgetMs,
            signal: controller.signal,
            first,
            now,
            ...(input?.gameId !== undefined ? { gameId: input.gameId } : {}),
            ...(input?.ignoreLease !== undefined ? { ignoreLease: input.ignoreLease } : {}),
            ...(deps.exactConversion && { exactConversion: deps.exactConversion }),
            applyToNemesis: (gameId, profileVersion, momentSummaries, meta) =>
              callNemesisActor(c, deps, profile.profileId, gameId, profileVersion, momentSummaries, meta),
            ...(deps.onAfterNemesisApplyBeforeBankRecord && {
              onAfterNemesisApplyBeforeBankRecord: deps.onAfterNemesisApplyBeforeBankRecord,
            }),
          });
          await deps.onAfterReviewSlice?.({ playerId: playerIdOf(c.key), outcome });
          return outcome;
        };

        try {
          while (outcomes.length < maxSlices && !controller.signal.aborted && now() < actionDeadlineAt) {
            const batchSize = Math.min(parallelism, maxSlices - outcomes.length);
            const batch = await Promise.all(Array.from({ length: batchSize }, runSlice));
            outcomes.push(...batch);
            if (batch.every((outcome) => outcome.status === "idle" || !outcome.hasMoreWork ||
              outcome.yielded || outcome.status === "stale_fence")) break;
          }
        } finally {
          actionAbortSignal?.removeEventListener("abort", onActionAbort);
        }

        await deps.onAfterSqliteCommitBeforeSchedule?.({
          playerId: playerIdOf(c.key),
          operation: "processWork",
        });

        const readDueAt = () => store.getNextPendingReviewDueAt({ profileId: profile.profileId });
        const dueAt = input?.rearmNext !== false && cfg.autoReview
          ? await serializeSchedule(c, async () => {
              const dueAt = await readDueAt();
              await reconcileWorkSchedule(c.schedule as ActorSchedule, {
                dueAt,
                now: now(),
                minDelayMs: 50,
                ...scheduledBatch,
              });
              await clearRecoveryWakes(c.schedule as ActorSchedule);
              return dueAt;
            })
          : await readDueAt();

        return {
          slicesRun: outcomes.length,
          outcomes,
          hasMoreWork: dueAt !== null,
        };
      },
    },
  });
}
