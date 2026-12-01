import { actor, UserError, type ActorSchedule } from "rivetkit";
import { db } from "rivetkit/db";
import {
  DEFAULT_ANALYSIS_PROFILE,
  type AnalysisProfile,
  type ApplyGameMeta,
  type ApplyGameResult,
  type EngineService,
  type MomentSummary,
  type Provider,
} from "../../domain/types.ts";
import {
  computeBackoffMs,
  createChessComImporter,
  type ChessComImporter,
} from "../../import/chesscom.ts";
import { createResumableReviewRunner } from "../../review/index.ts";
import { migrateBankSchema } from "./schema.ts";
import { POLL_ACTION, WORK_ACTION, reconcilePollSchedule, reconcileWorkSchedule } from "./schedule.ts";
import { BankStore, DEFAULT_POLL_INTERVAL_MS, num } from "./store.ts";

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

export interface ReviewRunner {
  runSlice(input: {
    readonly playerId: string;
    readonly store: BankStore;
    readonly engine: EngineService;
    readonly profile: AnalysisProfile;
    readonly sliceSize: number;
    readonly leaseMs: number;
    readonly deadlineAt?: number;
    readonly signal?: AbortSignal;
    readonly now: () => number;
    readonly gameId?: string;
    readonly ignoreLease?: boolean;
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

export interface MistakeBankDeps {
  readonly importer?: ChessComImporter;
  readonly engine?: EngineService;
  readonly reviewRunner?: ReviewRunner;
  readonly nemesis?: NemesisApplyClient;
  readonly nemesisAuthToken?: string;
  readonly profile?: AnalysisProfile;
  readonly defaultPollIntervalMs?: number;
  readonly overdueWakeGraceMs?: number;
  readonly sliceSize?: number;
  readonly leaseMs?: number;
  readonly actionTimeoutMs?: number;
  readonly actionReserveMs?: number;
  readonly sleepTimeoutMs?: number;
  readonly now?: () => number;
  readonly random?: () => number;
  readonly onAfterPoll?: (info: { playerId: string; imported: number; totalGames: number }) => void;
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
}

function storeOf(c: { db: any; vars: BankVars }): BankStore {
  if (!c.vars.store) {
    c.vars.store = new BankStore(c.db);
  }
  return c.vars.store;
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
  c: { client: <R = any>() => any; key: string[] },
  deps: MistakeBankDeps,
  gameId: string,
  profileVersion: string,
  momentSummaries: ReadonlyArray<MomentSummary>,
  meta?: ApplyGameMeta,
): Promise<ApplyGameResult> {
  const playerId = playerIdOf(c.key);
  const enrichedMeta: ApplyGameMeta | undefined =
    deps.nemesisAuthToken !== undefined
      ? { ...meta, authToken: deps.nemesisAuthToken }
      : meta;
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
  const reviewRunner = deps.reviewRunner ?? (deps.engine ? createResumableReviewRunner() : undefined);
  const now = deps.now ?? Date.now;
  const random = deps.random ?? Math.random;
  const profile = deps.profile ?? DEFAULT_ANALYSIS_PROFILE;
  const defaultPollIntervalMs = deps.defaultPollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const overdueWakeGraceMs = deps.overdueWakeGraceMs ?? 1_500;
  const defaultSliceSize = deps.sliceSize ?? 12;
  const defaultLeaseMs = deps.leaseMs ?? 30_000;
  const actionTimeoutMs = deps.actionTimeoutMs ?? 55_000;
  const actionReserveMs =
    deps.actionReserveMs ?? Math.min(5_000, Math.max(500, Math.floor(actionTimeoutMs * 0.15)));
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

  return actor({
    options: {
      actionTimeout: actionTimeoutMs,
      sleepTimeout: sleepTimeoutMs,
    },
    createVars: (): BankVars => ({ store: null }),
    db: db({
      onMigrate: async (sql) => {
        await migrateBankSchema(sql);
      },
    }),
    onWake: async (c) => {
      const cfg = await ensurePlayerConfig(c);
      const store = storeOf(c);

      // Re-arm poll schedule from SQLite OUTSIDE any transaction.
      await reconcilePollSchedule(c.schedule as ActorSchedule, {
        nextPollAt: cfg.nextPollAt,
        generation: cfg.pollGeneration,
        now: now(),
        overdueGraceMs: overdueWakeGraceMs,
      });

      // Re-arm pending review work if we have an engine + review runner wired.
      if (deps.engine && reviewRunner && cfg.autoReview) {
        const dueAt = await store.getNextPendingReviewDueAt({
          profileId: profile.profileId,
        });
        await reconcileWorkSchedule(c.schedule as ActorSchedule, {
          dueAt,
          now: now(),
          minDelayMs: overdueWakeGraceMs,
        });
      } else {
        await reconcileWorkSchedule(c.schedule as ActorSchedule, {
          dueAt: null,
          now: now(),
        });
      }
    },
    actions: {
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

        const sched = await reconcilePollSchedule(c.schedule as ActorSchedule, {
          nextPollAt: cfg.nextPollAt,
          generation: cfg.pollGeneration,
          now: now(),
        });

        return { config: cfg, schedule: sched };
      },

      pollArchives: async (
        c,
        input?: { generation?: number; force?: boolean },
      ) => {
        const cfg = await ensurePlayerConfig(c);
        const store = storeOf(c);
        const startedAt = now();

        // Ignore stale scheduled callbacks whose generation has already been superseded
        // and whose nextPollAt is still in the future.
        const incomingGen = input?.generation !== undefined ? num(input.generation) : undefined;
        if (
          !input?.force &&
          incomingGen !== undefined &&
          incomingGen < cfg.pollGeneration &&
          cfg.nextPollAt !== null &&
          cfg.nextPollAt > startedAt
        ) {
          await reconcilePollSchedule(c.schedule as ActorSchedule, {
            nextPollAt: cfg.nextPollAt,
            generation: cfg.pollGeneration,
            now: startedAt,
          });
          return {
            skippedStale: true,
            imported: 0,
            skipped: 0,
            revised: 0,
            enqueuedReviews: 0,
            totalGames: (await store.getCounts()).games,
            nextPollAt: cfg.nextPollAt,
            months: [],
          };
        }

        // 1. Read stored validators before network I/O.
        const validators = await store.getMonthValidators(cfg.provider, cfg.account);

        // 2. Network fetch OUTSIDE any SQLite transaction.
        const pollRes = await importer.poll(cfg.account, validators);
        const finishedAt = now();

        // 3. Compute next poll time (honoring 429 / backoff).
        let nextPollAt = finishedAt + cfg.pollIntervalMs;
        const monthNextPollAt = new Map<string, number>();

        if (pollRes.indexError) {
          const maxFailures =
            Math.max(0, ...[...validators.values()].map((v) => v.failures)) + 1;
          const backoffMs = computeBackoffMs(maxFailures, pollRes.retryAfterMs, { random });
          nextPollAt = finishedAt + (pollRes.rateLimited ? Math.max(backoffMs, cfg.pollIntervalMs) : backoffMs);
        }

        for (const m of pollRes.months) {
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

        // 4. Commit validators, games, review queue, timeline & nextPollAt in one transaction.
        const committed = await store.commitPollResult({
          provider: cfg.provider,
          account: cfg.account,
          profileId: cfg.profileId,
          now: finishedAt,
          nextPollAt,
          months: pollRes.months,
          monthNextPollAt,
          indexError: pollRes.indexError,
        });

        // 5. Re-arm poll schedule OUTSIDE the transaction.
        await reconcilePollSchedule(c.schedule as ActorSchedule, {
          nextPollAt: committed.nextPollAt,
          generation: committed.pollGeneration,
          now: finishedAt,
        });

        // 6. If claimable reviews are pending and engine is wired, schedule processWork OUTSIDE tx.
        if (deps.engine && reviewRunner && cfg.autoReview) {
          const dueAt = await store.getNextPendingReviewDueAt({
            profileId: profile.profileId,
          });
          if (dueAt !== null) {
            await reconcileWorkSchedule(c.schedule as ActorSchedule, {
              dueAt,
              now: finishedAt,
              minDelayMs: 50,
            });
          }
        }

        deps.onAfterPoll?.({
          playerId: playerIdOf(c.key),
          imported: committed.imported,
          totalGames: committed.totalGames,
        });

        return {
          skippedStale: false,
          imported: committed.imported,
          skipped: committed.skipped,
          revised: committed.revised,
          enqueuedReviews: committed.enqueuedReviews,
          totalGames: committed.totalGames,
          nextPollAt: committed.nextPollAt,
          rateLimited: pollRes.rateLimited,
          indexError: pollRes.indexError,
          months: pollRes.months.map((m) => ({
            month: m.month,
            status: m.status,
            gamesCount: m.games.length,
            etag: m.etag,
          })),
        };
      },

      listGames: async (c, opts?: { limit?: number; offset?: number }) => {
        await ensurePlayerConfig(c);
        const store = storeOf(c);
        const games = await store.listGames({
          ...(opts?.limit !== undefined ? { limit: num(opts.limit) } : {}),
          ...(opts?.offset !== undefined ? { offset: num(opts.offset) } : {}),
        });
        return {
          playerId: playerIdOf(c.key),
          count: games.length,
          games,
        };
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

        return {
          playerId: playerIdOf(c.key),
          config: cfg,
          lastPollAt: cfg.lastPollAt,
          nextPollAt: cfg.nextPollAt,
          counts,
          imports,
          scheduledPollCount: pollAlarms.length,
          scheduledWorkCount: workAlarms.length,
          scheduledAlarms: alarms.map((a) => ({
            id: a.id,
            action: a.action,
            runAt: a.runAt,
            args: a.args,
          })),
          timeline,
        };
      },

      getReview: async (c, input: { gameId: string; profileId?: string }) => {
        const cfg = await ensurePlayerConfig(c);
        const store = storeOf(c);
        const game = await store.getGame(input.gameId);
        if (!game) return null;

        const targetProfileId = input.profileId ?? cfg.profileId;
        const review = await store.getReviewForGame(input.gameId, targetProfileId);
        const moments = review
          ? await store.getMomentsForReview(review.gameId, review.pgnHash, review.profileId)
          : [];
        const evaluations = review
          ? [...(await store.getEvaluations(review.gameId, review.pgnHash, review.profileId)).values()]
          : [];
        const timeline = await store.listTimeline({ gameId: input.gameId, limit: 50 });

        return {
          game,
          review,
          moments,
          evaluationCount: evaluations.length,
          timeline,
        };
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
        const review = await store.enqueueReview(input.gameId, targetProfileId);
        if (review && deps.engine && reviewRunner && cfg.autoReview) {
          const dueAt = await store.getNextPendingReviewDueAt({
            profileId: profile.profileId,
          });
          await reconcileWorkSchedule(c.schedule as ActorSchedule, {
            dueAt,
            now: now(),
            minDelayMs: 50,
          });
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
        if (!deps.engine || !reviewRunner) {
          return {
            slicesRun: 0,
            outcomes: [] as ReviewSliceOutcome[],
            hasMoreWork: false,
            error: "Engine or reviewRunner not configured",
          };
        }

        const store = storeOf(c);
        const startedAt = now();
        const actionDeadlineAt = startedAt + Math.max(200, actionTimeoutMs - actionReserveMs);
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

        try {
          for (let i = 0; i < maxSlices; i++) {
            if (controller.signal.aborted || now() >= actionDeadlineAt) {
              break;
            }
            const outcome = await reviewRunner.runSlice({
              playerId: playerIdOf(c.key),
              store,
              engine: deps.engine,
              profile,
              sliceSize,
              leaseMs: defaultLeaseMs,
              deadlineAt: actionDeadlineAt,
              signal: controller.signal,
              now,
              ...(input?.gameId !== undefined ? { gameId: input.gameId } : {}),
              ...(input?.ignoreLease !== undefined ? { ignoreLease: input.ignoreLease } : {}),
              applyToNemesis: (gameId, profileVersion, momentSummaries, meta) =>
                callNemesisActor(c, deps, gameId, profileVersion, momentSummaries, meta),
              ...(deps.onAfterNemesisApplyBeforeBankRecord
                ? {
                    onAfterNemesisApplyBeforeBankRecord:
                      deps.onAfterNemesisApplyBeforeBankRecord,
                  }
                : {}),
            });
            outcomes.push(outcome);
            await deps.onAfterReviewSlice?.({ playerId: playerIdOf(c.key), outcome });

            if (
              outcome.status === "idle" ||
              !outcome.hasMoreWork ||
              outcome.yielded ||
              outcome.status === "stale_fence" ||
              controller.signal.aborted ||
              now() >= actionDeadlineAt
            ) {
              break;
            }
          }
        } finally {
          actionAbortSignal?.removeEventListener("abort", onActionAbort);
        }

        const dueAt = await store.getNextPendingReviewDueAt({
          profileId: profile.profileId,
        });
        if (input?.rearmNext !== false && cfg.autoReview) {
          await reconcileWorkSchedule(c.schedule as ActorSchedule, {
            dueAt,
            now: now(),
            minDelayMs: 50,
          });
        }

        return {
          slicesRun: outcomes.length,
          outcomes,
          hasMoreWork: dueAt !== null,
        };
      },
    },
  });
}
