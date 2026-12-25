import { createHash } from "node:crypto";
import { Chess, type Move } from "chess.js";
import type {
  ReviewRunner,
  ReviewSliceOutcome,
} from "../actors/bank/actor.ts";
import type { BankStore } from "../actors/bank/store.ts";
import {
  CLASSIFIER_VERSION,
  DEFAULT_MAX_MOMENTS_PER_GAME,
  DEFAULT_CONFIRMATION_PROFILE,
  SCAN_MARGIN,
  type ConfirmationProfile,
  classifyReviewedGame,
  type ClassifiedCandidate,
  selectMomentsByWinDrop,
  type CandidateMoveInput,
} from "../domain/classify.ts";
import {
  EngineBusyError,
  EngineQueueTimeoutError,
  EngineTimeoutError,
  isRetryableEngineError,
} from "../engines/errors.ts";
import type { ConversionEntry } from "../domain/classify-conversion.ts";
import { terminalScore } from "../domain/threats.ts";
import { REVIEW_CONFIRM_NODES, REVIEW_SCAN_NODES } from "../engines/index.ts";
import { GAME_INSIGHTS_VERSION, buildGameInsights, clockSeconds } from "./insights.ts";
import type {
  AnalysisProfile,
  ApplyGameMeta,
  ApplyGameResult,
  Color,
  EngineEvalRequest,
  EngineService,
  GameRecord,
  GameInsight,
  LineStep,
  MomentRecord,
  MomentSummary,
  PositionEvaluation,
  ReviewRecord,
} from "../domain/types.ts";

// Version 3 checks terminal positions with history and scans other positions by FEN.
const SCAN_VERSION = 3;
const CONFIRMATION_YIELDS_BEFORE_BACKOFF = 2;
const CONFIRMATION_YIELDS_BEFORE_FALLBACK = 4;
const MAX_CONVERSION_CANDIDATES = 6;

export interface ScanProfile {
  readonly nodes: number;
}

export const DEFAULT_SCAN_PROFILE: ScanProfile = { nodes: REVIEW_SCAN_NODES };
export const REVIEW_CONFIRMATION_PROFILE: ConfirmationProfile = {
  ...DEFAULT_CONFIRMATION_PROFILE, nodes: REVIEW_CONFIRM_NODES,
};
export const BACKFILL_CONFIRMATION_PROFILE: ConfirmationProfile = { nodes: 50_000, recheckNodes: 100_000 };

export interface ExtractedGamePositions {
  readonly moves: ReadonlyArray<Move>;
  /** `fens[i]` is the position before ply `i`; length = `moves.length + 1`. */
  readonly fens: ReadonlyArray<string>;
  readonly clocks: ReadonlyArray<number | undefined>;
}

/**
 * Replay a PGN with chess.js into its sequence of verbose moves and FENs.
 */
export function extractGamePositions(pgn: string): ExtractedGamePositions {
  const chess = new Chess();
  chess.loadPgn(pgn);
  const variant = chess.getHeaders().Variant?.toLowerCase();
  if (variant && variant !== "standard" && variant !== "chess") {
    throw new Error(`Unsupported review variant: ${variant}`);
  }
  const moves = chess.history({ verbose: true });
  const initialFen = moves[0]?.before ?? chess.fen();
  const fens = [initialFen, ...moves.map((m) => m.after)];
  const byFen = new Map(chess.getComments().map(({ fen, comment }) => [fen, clockSeconds(comment)]));
  const clocks = moves.map((move) => byFen.get(move.after));
  return { moves, fens, clocks };
}

const pasts = new WeakMap<Chess, { at: string; fen: string; history: string[] }>();
/** Where a game started and its moves. One position is searched many times, and reading a long game back is slow. */
function pastOf(position: Chess) {
  const at = position.fen();
  let past = pasts.get(position);
  if (past?.at !== at) {
    const played = position.history({ verbose: true });
    pasts.set(position, past = { at, fen: played[0]?.before ?? at, history: played.map(moveToUci) });
  }
  return past!;
}

/** Play up to `maxPlies` UCI moves from a FEN and return structured LineSteps. */
export function playUciLine(
  fen: string,
  uciMoves: ReadonlyArray<string>,
  maxPlies = 6,
): LineStep[] {
  const chess = new Chess(fen);
  const out: LineStep[] = [];
  for (const raw of uciMoves.slice(0, maxPlies)) {
    const uci = raw.trim();
    if (uci.length < 4) break;
    try {
      const from = uci.slice(0, 2);
      const to = uci.slice(2, 4);
      const promo = uci[4];
      const move = chess.move(promo ? { from, to, promotion: promo } : { from, to });
      out.push({
        san: move.san,
        uci,
        fen: chess.fen(),
        from: move.from,
        to: move.to,
      });
    } catch {
      break;
    }
  }
  return out;
}

/** Check if a position is terminal (checkmate/stalemate/draw) without invoking Stockfish. */
export function terminalEvaluation(fen: string): PositionEvaluation | null {
  return terminalScore(new Chess(fen));
}

export function stepKeyForPly(ply: number): string {
  return `ply:${ply}`;
}

export function moveToUci(m: Move): string {
  return `${m.from}${m.to}${m.promotion ?? ""}`;
}

/**
 * Pure derivation of MomentRecords from a game's replayed moves and full evaluation array.
 */
export function buildMomentsFromEvaluations(input: {
  readonly game: GameRecord;
  readonly profileId: string;
  readonly moves: ReadonlyArray<Move>;
  readonly fens: ReadonlyArray<string>;
  readonly evaluations: ReadonlyArray<PositionEvaluation>;
  readonly maxMoments?: number;
}): MomentRecord[] {
  const { game, profileId, moves, fens, evaluations } = input;
  const candidateInputs: CandidateMoveInput[] = moves.map((m, ply) => ({
    ply,
    moverColor: (m.color === "w" ? "white" : "black") as Color,
    fenBefore: fens[ply]!,
    fenAfter: fens[ply + 1]!,
    evalBefore: evaluations[ply]!,
    evalAfter: evaluations[ply + 1]!,
  }));

  const selected = selectMomentsByWinDrop(candidateInputs, game.color, {
    maxMoments: input.maxMoments ?? DEFAULT_MAX_MOMENTS_PER_GAME,
  });

  return toMomentRecords(game, profileId, moves, selected);
}

function toMomentRecords(
  game: GameRecord,
  profileId: string,
  moves: ReadonlyArray<Move>,
  selected: ReadonlyArray<ClassifiedCandidate>,
): MomentRecord[] {
  const revisionId = `${game.pgnHash}:${profileId}`;
  return selected.map((c) => {
    const move = moves[c.ply]!;
    const bestStep = c.bestLine[0];

    return {
      momentId: `${game.gameId}:ply:${c.ply}`,
      revisionId,
      gameId: game.gameId,
      pgnHash: game.pgnHash,
      profileId,
      ply: c.ply,
      moveNumber: c.moveNumber,
      kind: c.kind,
      tags: c.tags,
      patternKey: c.patternKey,
      motif: c.motif,
      side: c.side,
      phase: c.phase,
      beforeWin: c.beforeWin,
      afterWin: c.afterWin,
      drop: c.drop,
      fen: move.before,
      playedUci: moveToUci(move),
      playedSan: move.san,
      bestUci: bestStep?.uci ?? null,
      bestSan: bestStep?.san ?? null,
      evidence: {
        bestLine: c.bestLine,
        punishLine: c.punishLine,
        explanation: c.explanation,
        tacticalLesson: c.tacticalLesson,
        ...(c.threat && { threat: c.threat }),
        ...(c.conversion && { conversion: c.conversion }),
        cpBefore: c.cpBefore,
        cpAfter: c.cpAfter,
        mateBefore: c.mateBefore,
        mateAfter: c.mateAfter,
        classifierVersion: CLASSIFIER_VERSION,
      },
    };
  });
}

export function toMomentSummaries(
  game: GameRecord,
  moments: ReadonlyArray<MomentRecord>,
): MomentSummary[] {
  return moments.map((m) => ({
    momentId: m.momentId,
    gameId: m.gameId,
    ply: m.ply,
    moveNumber: m.moveNumber,
    kind: m.kind,
    tags: m.tags,
    patternKey: m.patternKey,
    ...(m.motif !== undefined && { motif: m.motif }),
    ...(m.side !== undefined && { side: m.side }),
    ...(m.phase !== undefined && { phase: m.phase }),
    beforeWin: m.beforeWin,
    afterWin: m.afterWin,
    drop: m.drop,
    fen: m.fen,
    playedUci: m.playedUci,
    playedSan: m.playedSan,
    bestUci: m.bestUci,
    bestSan: m.bestSan,
    opening: game.opening,
    color: game.color,
    result: game.result,
    playedAt: game.playedAt,
    opponent: game.opponent,
  }));
}

export function toApplyGameMeta(game: GameRecord, insights?: ReadonlyArray<GameInsight>): ApplyGameMeta {
  return {
    opening: game.opening,
    color: game.color,
    result: game.result,
    playedAt: game.playedAt,
    opponent: game.opponent,
    pgnHash: game.pgnHash,
    pgn: game.pgn,
    ...(insights && { insights }),
  };
}

/** Derive the same report for a live review or a local PGN batch. */
export async function buildReviewedGame(input: {
  readonly game: GameRecord;
  readonly positions: ExtractedGamePositions;
  readonly evaluations: ReadonlyArray<PositionEvaluation>;
  readonly profileId: string;
  readonly maxMoments?: number;
  readonly search: Parameters<typeof classifyReviewedGame>[0]["search"];
  readonly confirmationProfile?: ConfirmationProfile;
  readonly confirmationConcurrency?: number;
  readonly isUnavailableProbe?: (error: unknown) => boolean;
  readonly maxConversionCandidates?: number;
  readonly exactConversion?: Parameters<typeof classifyReviewedGame>[0]["exactConversion"];
}): Promise<{ moments: MomentRecord[]; insights: GameInsight[]; conversionEntry: ConversionEntry | null }> {
  const { game, positions, evaluations, profileId, search, exactConversion, maxMoments } = input;
  let conversionEntry: ConversionEntry | null = null;
  const selected = await classifyReviewedGame({
    moves: positions.moves, evaluations, playerColor: game.color, result: game.result,
    termination: game.termination, search,
    confirmationProfile: input.confirmationProfile ?? REVIEW_CONFIRMATION_PROFILE,
    scanMargin: SCAN_MARGIN,
    confirmationConcurrency: input.confirmationConcurrency ?? 1,
    ...(maxMoments !== undefined && { maxMoments }),
    ...(input.isUnavailableProbe && { isUnavailableProbe: input.isUnavailableProbe }),
    ...(input.maxConversionCandidates !== undefined && { maxConversionCandidates: input.maxConversionCandidates }),
    ...(exactConversion && { exactConversion }),
    onConversionEntry: (entry) => { conversionEntry = entry; },
  });
  const moments = toMomentRecords(game, profileId, positions.moves, selected);
  const insights = buildGameInsights({ game, ...positions, evaluations, moments });
  return { moments, insights, conversionEntry };
}

/** Upgrade a completed review on read using only its durable inputs. */
export async function readOrBackfillReviewInsights(
  store: BankStore,
  game: GameRecord,
  review: ReviewRecord,
  moments: ReadonlyArray<MomentRecord>,
): Promise<GameInsight[]> {
  const snapshot = await store.getReviewInsightSnapshot(review.gameId, review.pgnHash, review.profileId);
  if (review.phase !== "completed" || game.pgnHash !== review.pgnHash || snapshot.version >= GAME_INSIGHTS_VERSION) {
    return snapshot.insights;
  }

  let positions: ExtractedGamePositions;
  try {
    positions = extractGamePositions(game.pgn);
  } catch {
    return snapshot.insights;
  }
  const stored = await store.getEvaluations(review.gameId, review.pgnHash, review.profileId, "scan");
  const evaluations: PositionEvaluation[] = [];
  for (const [ply, fen] of positions.fens.entries()) {
    const evaluation = stored.get(stepKeyForPly(ply));
    if (!evaluation || evaluation.fen !== fen) return snapshot.insights;
    evaluations.push(evaluation.eval);
  }
  const insights = buildGameInsights({ game, ...positions, evaluations, moments });
  await store.backfillCompletedReviewInsights(review, insights);
  return store.getReviewInsights(review.gameId, review.pgnHash, review.profileId);
}

class SliceYieldError extends Error {
  readonly reason: "deadline" | "cancelled";
  constructor(reason: "deadline" | "cancelled", readonly engineDeadline = false) {
    super(`Review slice yielded (${reason})`);
    this.name = "SliceYieldError";
    this.reason = reason;
  }
}

class UnavailableConfirmationError extends Error {}

async function withBudget<T>(
  start: (remainingMs: number, signal: AbortSignal) => Promise<T>,
  effectiveDeadlineAt: number,
  now: () => number,
  signal?: AbortSignal,
): Promise<T> {
  if (signal?.aborted) {
    throw new SliceYieldError("cancelled");
  }
  const remainingMs = effectiveDeadlineAt - now();
  if (remainingMs <= 0) {
    throw new SliceYieldError("deadline");
  }

  const controller = new AbortController();
  const evalPromise = start(remainingMs, controller.signal);

  // Ensure an abandoned slow evaluation never triggers an unhandled rejection.
  evalPromise.catch(() => {});

  return await new Promise<T>((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      fn();
    };

    const onAbort = () => finish(() => {
      controller.abort(signal?.reason);
      reject(new SliceYieldError("cancelled"));
    });
    const timer = setTimeout(() => {
      finish(() => {
        controller.abort();
        reject(new SliceYieldError("deadline"));
      });
    }, Math.max(1, remainingMs));

    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });

    evalPromise.then(
      (res) => finish(() => resolve(res)),
      (err) => finish(() => {
        if (signal?.aborted) {
          reject(new SliceYieldError("cancelled"));
        } else if (err instanceof EngineTimeoutError && now() >= effectiveDeadlineAt) {
          reject(new SliceYieldError("deadline", true));
        } else {
          reject(err);
        }
      }),
    );
  });
}

function evaluateWithBudget(
  engine: EngineService,
  request: EngineEvalRequest,
  effectiveDeadlineAt: number,
  now: () => number,
  signal?: AbortSignal,
): Promise<PositionEvaluation> {
  return withBudget(
    (deadlineMs, probeSignal) => engine.evaluate({ ...request, deadlineMs, signal: probeSignal }),
    effectiveDeadlineAt, now, signal,
  );
}

export interface ResumableReviewRunnerOptions {
  readonly maxMoments?: number;
  readonly maxAttempts?: number;
  readonly scanProfile?: ScanProfile;
  readonly backfillConfirmationProfile?: ConfirmationProfile;
  readonly confirmationProfile?: ConfirmationProfile;
  readonly retryDelayMs?: number;
  readonly exactConversion?: Parameters<typeof classifyReviewedGame>[0]["exactConversion"];
}

export function createResumableReviewRunner(
  options: ResumableReviewRunnerOptions = {},
): ReviewRunner {
  const maxMoments = options.maxMoments ?? DEFAULT_MAX_MOMENTS_PER_GAME;
  const scanProfile = options.scanProfile ?? DEFAULT_SCAN_PROFILE;
  const scanVersion = createHash("sha256").update(JSON.stringify([SCAN_VERSION, scanProfile.nodes]))
    .digest().readUIntBE(0, 6);
  const maxAttempts = options.maxAttempts ?? 5;
  const retryDelayMs = options.retryDelayMs ?? 5_000;

  async function finalizeNemesis(input: {
    playerId: string;
    store: BankStore;
    game: GameRecord;
    pgnHash: string;
    profile: AnalysisProfile;
    fence: number;
    moments: ReadonlyArray<MomentRecord>;
    insights: ReadonlyArray<GameInsight>;
    totalSteps: number;
    now: () => number;
    applyToNemesis: (
      gameId: string,
      profileVersion: string,
      momentSummaries: ReadonlyArray<MomentSummary>,
      meta?: ApplyGameMeta,
    ) => Promise<ApplyGameResult>;
    onAfterNemesisApplyBeforeBankRecord?: (info: {
      playerId: string;
      gameId: string;
      commitHash: string;
    }) => void | Promise<void>;
  }): Promise<ReviewSliceOutcome> {
    const summaries = toMomentSummaries(input.game, input.moments);
    const meta = toApplyGameMeta(input.game, input.insights);
    const applied = await input.applyToNemesis(
      input.game.gameId,
      input.profile.profileVersion,
      summaries,
      meta,
    );

    if (
      !applied ||
      typeof applied.commitHash !== "string" ||
      applied.commitHash.trim().length === 0
    ) {
      throw new Error(
        `Nemesis publication returned missing commitHash receipt for ${input.game.gameId}`,
      );
    }

    const commitHash = applied.commitHash.trim();

    await input.onAfterNemesisApplyBeforeBankRecord?.({
      playerId: input.playerId,
      gameId: input.game.gameId,
      commitHash,
    });

    const committed = await input.store.commitNemesisResult({
      gameId: input.game.gameId,
      pgnHash: input.pgnHash,
      profileId: input.profile.profileId,
      fence: input.fence,
      commitHash,
      now: input.now(),
    });

    if (!committed) {
      return {
        status: "stale_fence",
        gameId: input.game.gameId,
        hasMoreWork: true,
      };
    }

    const nextDue = await input.store.getNextPendingReviewDueAt({
      profileId: input.profile.profileId,
    });
    return {
      status: "completed",
      gameId: input.game.gameId,
      cursor: input.totalSteps,
      totalSteps: input.totalSteps,
      momentCount: input.moments.length,
      nemesisCommitHash: commitHash,
      hasMoreWork: nextDue !== null,
    };
  }

  return {
    async runSlice({
      playerId,
      store,
      engine,
      profile,
      sliceSize,
      leaseMs,
      deadlineAt,
      freshBudgetMs,
      signal,
      first: goesFirst,
      now,
      gameId,
      ignoreLease,
      exactConversion = options.exactConversion,
      applyToNemesis,
      onAfterNemesisApplyBeforeBankRecord,
    }): Promise<ReviewSliceOutcome> {
      if (signal?.aborted) {
        const nextDue = await store.getNextPendingReviewDueAt({
          profileId: profile.profileId,
        });
        return {
          status: "idle",
          hasMoreWork: nextDue !== null,
          yielded: true,
        };
      }

      const claimedAt = now();
      if (deadlineAt !== undefined && claimedAt >= deadlineAt) {
        const nextDue = await store.getNextPendingReviewDueAt({
          profileId: profile.profileId,
        });
        return {
          status: "idle",
          hasMoreWork: nextDue !== null,
          yielded: true,
        };
      }

      const claimed = await store.claimReviewSlice({
        now: claimedAt,
        leaseMs,
        ...(gameId !== undefined ? { gameId } : {}),
        profileId: profile.profileId,
        scanVersion,
        ...(profile.profileFingerprint !== undefined
          ? { profileFingerprint: profile.profileFingerprint }
          : {}),
        ...(ignoreLease !== undefined ? { ignoreLease } : {}),
      });

      if (!claimed) {
        return { status: "idle", hasMoreWork: false };
      }

      const { review, game } = claimed;
      const confirmationProfile = claimed.confirmationProfile ?? options.confirmationProfile ?? (claimed.backfill
        ? options.backfillConfirmationProfile ?? BACKFILL_CONFIRMATION_PROFILE
        : REVIEW_CONFIRMATION_PROFILE);
      const leaseReserveMs = Math.min(4_000, Math.max(50, Math.floor(leaseMs * 0.25)));
      const leaseBudgetMs = Math.max(100, leaseMs - leaseReserveMs);
      const leaseDeadlineAt = claimedAt + leaseBudgetMs;
      const fullBudgetThresholdMs = Math.floor(Math.min(leaseBudgetMs, freshBudgetMs ?? Infinity) * 0.5);
      const effectiveDeadlineAt =
        deadlineAt !== undefined ? Math.min(deadlineAt, leaseDeadlineAt) : leaseDeadlineAt;
      const initialSliceBudgetMs = effectiveDeadlineAt - claimedAt;

      let totalStepsForCatch = review.totalSteps;
      let completedEnd = review.cursor;
      const exactResults = { values: claimed.exactConfirmationResults, changed: false };
      const newEvals: Array<{
        stepKey: string;
        fen: string;
        eval: PositionEvaluation;
        evaluatedAt: number;
      }> = [];

      try {
        if (
          profile.profileFingerprint &&
          review.profileFingerprint &&
          review.profileFingerprint !== profile.profileFingerprint
        ) {
          throw new Error(
            `Profile fingerprint mismatch for ${review.gameId}: stored ${review.profileFingerprint}, active ${profile.profileFingerprint}`,
          );
        }

        // Case 1: review moments are already committed; only nemesis.applyGame remains.
        if (review.phase === "nemesis_pending") {
          if (signal?.aborted || now() >= effectiveDeadlineAt) {
            await store.releaseLease({
              gameId: review.gameId,
              pgnHash: review.pgnHash,
              profileId: review.profileId,
              fence: review.fence,
            });
            return {
              status: "committed",
              gameId: review.gameId,
              cursor: review.cursor,
              totalSteps: review.totalSteps,
              hasMoreWork: true,
              yielded: true,
            };
          }
          const moments = await store.getMomentsForReview(
            review.gameId,
            review.pgnHash,
            review.profileId,
          );
          const insights = await store.getReviewInsights(review.gameId, review.pgnHash, review.profileId);
          return await finalizeNemesis({
            playerId,
            store,
            game,
            pgnHash: review.pgnHash,
            profile,
            fence: review.fence,
            moments,
            insights,
            totalSteps: review.totalSteps,
            now,
            applyToNemesis,
            ...(onAfterNemesisApplyBeforeBankRecord
              ? { onAfterNemesisApplyBeforeBankRecord }
              : {}),
          });
        }

        // Case 2: scanning positions in bounded slices within the lease and action deadline.
        const positions = extractGamePositions(game.pgn);
        const { moves, fens } = positions;
        const totalSteps = fens.length;
        totalStepsForCatch = totalSteps;
        const start = Math.min(review.cursor, totalSteps);
        const end = Math.min(totalSteps, start + sliceSize);
        const existingEvals = await store.getEvaluations(
          review.gameId, review.pgnHash, review.profileId,
          Array.from({ length: end - start }, (_, offset) => stepKeyForPly(start + offset)),
        );

        completedEnd = start;
        let yieldedEarly = false;
        let yieldReason: "deadline" | "cancelled" | null = null;
        let engineDeadline = false;

        const fingerprint = profile.profileFingerprint ?? review.profileFingerprint;
        const profileOptions = {
          ...(profile.depth !== undefined ? { depth: profile.depth } : {}),
          ...(profile.nodes !== undefined ? { nodes: profile.nodes } : {}),
          ...(fingerprint && { expectedProfileFingerprint: fingerprint }),
        };
        const scanBoard = new Chess(fens[0]!);
        for (const move of moves.slice(0, start)) scanBoard.move(move);

        // A batch starts in ply order. If a probe fails, save later successes but keep
        // the cursor at the first missing ply so the next slice can fill the gap.
        const concurrency = Math.max(1, Math.floor(engine.backgroundConcurrency ?? 1));
        for (let first = start; first < end; first += concurrency) {
          if (signal?.aborted || now() >= effectiveDeadlineAt) {
            yieldedEarly = true;
            yieldReason = signal?.aborted ? "cancelled" : "deadline";
            break;
          }

          const pending: Array<Promise<void>> = [];
          for (let i = first; i < Math.min(end, first + concurrency); i++) {
            const stepKey = stepKeyForPly(i);
            const fen = fens[i]!;
            if (!existingEvals.has(stepKey)) {
              // A position can come up a third time without anybody claiming the draw. While moves follow it needs a real score.
              const terminal = moves[i] ? null : terminalScore(scanBoard);
              const evaluation = terminal ? Promise.resolve(terminal) : evaluateWithBudget(engine, {
                requestKey: `${review.gameId}:${review.pgnHash}:${review.profileId}:${stepKey}`,
                fen,
                ...profileOptions,
                lane: "background",
                first: goesFirst,
                searchNodes: scanProfile.nodes,
              }, effectiveDeadlineAt, now, signal);
              pending.push(evaluation.then((result) => {
                const item = { stepKey, fen, eval: result, evaluatedAt: now() };
                newEvals.push(item);
                existingEvals.set(stepKey, item);
              }));
            }
            if (moves[i]) scanBoard.move(moves[i]!);
          }
          const results = await Promise.allSettled(pending);
          while (completedEnd < end && existingEvals.has(stepKeyForPly(completedEnd))) completedEnd++;
          const failed = results.find((result) => result.status === "rejected");
          if (failed?.status === "rejected") {
            if (!(failed.reason instanceof SliceYieldError)) throw failed.reason;
            yieldedEarly = true;
            yieldReason = failed.reason.reason;
            engineDeadline = failed.reason.engineDeadline;
            break;
          }
        }
        newEvals.sort((a, b) => Number(a.stepKey.slice(4)) - Number(b.stepKey.slice(4)));

        // If a fresh slice could not finish even a single position within its lease deadline
        // (not due to cancellation or a short leftover action budget), record retry/backoff
        // so pathological positions do not spin infinitely.
        if (
          yieldedEarly &&
          yieldReason === "deadline" &&
          !engineDeadline &&
          completedEnd === start &&
          newEvals.length === 0 &&
          initialSliceBudgetMs >= fullBudgetThresholdMs
        ) {
          throw new Error(
            `Evaluation exceeded slice budget (${initialSliceBudgetMs}ms) at ply ${start}`,
          );
        }

        // If more evaluations remain (or we yielded early), checkpoint completed evaluations
        // and release the lease cleanly so the next slice resumes without losing work.
        if (completedEnd < totalSteps) {
          const ok = await store.checkpointReviewSlice({
            gameId: review.gameId,
            pgnHash: review.pgnHash,
            profileId: review.profileId,
            fence: review.fence,
            nextCursor: completedEnd,
            totalSteps,
            leaseUntil: 0,
            evaluations: newEvals,
          });
          if (!ok) {
            return {
              status: "stale_fence",
              gameId: review.gameId,
              cursor: review.cursor,
              totalSteps,
              hasMoreWork: true,
              ...(yieldedEarly ? { yielded: true } : {}),
            };
          }
          return {
            status: "progressed",
            gameId: review.gameId,
            cursor: completedEnd,
            totalSteps,
            hasMoreWork: true,
            ...(yieldedEarly ? { yielded: true } : {}),
          };
        }

        // Pin confirmation settings with the last scan checkpoint.
        const confirmationBudgetMs = effectiveDeadlineAt - now();
        const cachedOnly = claimed.confirmationYields >= CONFIRMATION_YIELDS_BEFORE_FALLBACK;
        const checkpointOk = await store.checkpointReviewSlice({
          gameId: review.gameId,
          pgnHash: review.pgnHash,
          profileId: review.profileId,
          fence: review.fence,
          nextCursor: totalSteps,
          totalSteps,
          leaseUntil: now() + leaseMs,
          evaluations: newEvals,
          confirmationProfile,
        });
        if (!checkpointOk) {
          return {
            status: "stale_fence",
            gameId: review.gameId,
            cursor: review.cursor,
            totalSteps,
            hasMoreWork: true,
          };
        }

        // Assemble the ordered evaluation array and derive moments deterministically.
        const scanEvals = await store.getEvaluations(review.gameId, review.pgnHash, review.profileId, "scan");
        const orderedEvals: PositionEvaluation[] = [];
        for (let i = 0; i < totalSteps; i++) {
          const found = scanEvals.get(stepKeyForPly(i));
          if (!found) {
            throw new Error(`Missing evaluation for ${review.gameId} at ${stepKeyForPly(i)}`);
          }
          orderedEvals.push(found.eval);
        }

        newEvals.length = 0;
        existingEvals.clear();
        const pendingProbes = new Map<string, Promise<PositionEvaluation>>();
        const search: Parameters<typeof classifyReviewedGame>[0]["search"] = async (position, nodes, searchMove) => {
          const { fen, history } = pastOf(position);
          const hash = createHash("sha256").update(JSON.stringify([fen, history, searchMove, nodes])).digest("hex");
          const stepKey = `rules:${CLASSIFIER_VERSION}:${hash}`;
          const inFlight = pendingProbes.get(stepKey);
          if (inFlight) return inFlight;
          const probe = (async () => {
            const cached = existingEvals.get(stepKey) ?? (
              await store.getEvaluations(review.gameId, review.pgnHash, review.profileId, [stepKey])
            ).get(stepKey);
            if (cached) {
              existingEvals.set(stepKey, cached);
              return cached.eval;
            }
            if (cachedOnly) throw new UnavailableConfirmationError();
            const evaluation = await evaluateWithBudget(engine, {
              requestKey: `${review.gameId}:${review.pgnHash}:${review.profileId}:${stepKey}`,
              fen,
              history,
              ...profileOptions,
              ...(searchMove !== undefined && { searchMove }),
              searchNodes: nodes,
              lane: "background",
              first: goesFirst,
            }, effectiveDeadlineAt, now, signal);
            const item = { stepKey, fen: position.fen(), eval: evaluation, evaluatedAt: now() };
            newEvals.push(item);
            existingEvals.set(stepKey, item);
            return evaluation;
          })().finally(() => pendingProbes.delete(stepKey));
          pendingProbes.set(stepKey, probe);
          return probe;
        };

        const confirmExact: typeof exactConversion = exactConversion && (async (before, after, played) => {
          const key = `${before.history().length}:${played.lan}`;
          if (Object.hasOwn(exactResults.values, key)) return exactResults.values[key] ?? undefined;
          if (cachedOnly) throw new UnavailableConfirmationError();
          const result = await withBudget(() => exactConversion(before, after, played), effectiveDeadlineAt, now, signal);
          exactResults.values[key] = result ?? null;
          exactResults.changed = true;
          return result;
        });

        let report: Awaited<ReturnType<typeof buildReviewedGame>>;
        try {
          report = await buildReviewedGame({
            game, positions, evaluations: orderedEvals, profileId: review.profileId,
            maxMoments, search, confirmationProfile, confirmationConcurrency: concurrency,
            ...(cachedOnly && { isUnavailableProbe: (error) => error instanceof UnavailableConfirmationError }),
            maxConversionCandidates: MAX_CONVERSION_CANDIDATES,
            ...(confirmExact && { exactConversion: confirmExact }),
          });
        } catch (err) {
          if (!(err instanceof SliceYieldError)) throw err;
          const fullBudgetYield = err.reason === "deadline" &&
            confirmationBudgetMs >= fullBudgetThresholdMs;
          const confirmationYields = newEvals.length > 0 || exactResults.changed ? 0
            : claimed.confirmationYields + Number(fullBudgetYield);
          const backoff = fullBudgetYield && confirmationYields >= CONFIRMATION_YIELDS_BEFORE_BACKOFF &&
            confirmationYields < CONFIRMATION_YIELDS_BEFORE_FALLBACK;
          const saved = await store.checkpointReviewSlice({
            gameId: review.gameId, pgnHash: review.pgnHash, profileId: review.profileId,
            fence: review.fence, nextCursor: totalSteps, totalSteps, leaseUntil: 0, evaluations: newEvals,
            confirmationYields,
            ...(exactResults.changed && { exactConfirmationResults: exactResults.values }),
            ...(backoff && { confirmationRetryAt: now() + retryDelayMs }),
          });
          return { status: saved ? "progressed" : "stale_fence", gameId: review.gameId,
            cursor: totalSteps, totalSteps, hasMoreWork: true, yielded: true };
        }
        if (newEvals.length > 0 || exactResults.changed) {
          const saved = await store.checkpointReviewSlice({
            gameId: review.gameId, pgnHash: review.pgnHash, profileId: review.profileId,
            fence: review.fence, nextCursor: totalSteps, totalSteps,
            leaseUntil: now() + leaseMs, evaluations: newEvals,
            ...(exactResults.changed && { exactConfirmationResults: exactResults.values }),
          });
          if (!saved) return { status: "stale_fence", gameId: review.gameId, hasMoreWork: true };
          newEvals.length = 0;
        }
        const { moments, insights, conversionEntry } = report;

        const publishNow = !signal?.aborted && now() < effectiveDeadlineAt;

        // Atomically commit moments + reviewCommitted timeline + transition to nemesis_pending.
        const committedMoments = await store.commitReviewMoments({
          gameId: review.gameId,
          pgnHash: review.pgnHash,
          profileId: review.profileId,
          fence: review.fence,
          totalSteps,
          moments,
          conversionEntry,
          insights,
          now: now(),
          leaseUntil: publishNow ? now() + leaseMs : 0,
        });

        if (!committedMoments) {
          return {
            status: "stale_fence",
            gameId: review.gameId,
            cursor: totalSteps,
            totalSteps,
            hasMoreWork: true,
          };
        }

        if (!publishNow) {
          return {
            status: "committed",
            gameId: review.gameId,
            cursor: totalSteps,
            totalSteps,
            momentCount: moments.length,
            hasMoreWork: true,
            yielded: true,
          };
        }

        // Call nemesis.applyGame OUTSIDE the SQLite transaction, then record nemesisCommit.
        return await finalizeNemesis({
          playerId,
          store,
          game,
          pgnHash: review.pgnHash,
          profile,
          fence: review.fence,
          moments,
          insights,
          totalSteps,
          now,
          applyToNemesis,
          ...(onAfterNemesisApplyBeforeBankRecord
            ? { onAfterNemesisApplyBeforeBankRecord }
            : {}),
        });
      } catch (err) {
        // Checkpoint any already-completed evaluations before recording failure/retry so
        // progress is never thrown away when a later position errors.
        if ((newEvals.length > 0 || exactResults.changed) && review.phase !== "nemesis_pending") {
          try {
            await store.checkpointReviewSlice({
              gameId: review.gameId,
              pgnHash: review.pgnHash,
              profileId: review.profileId,
              fence: review.fence,
              nextCursor: completedEnd,
              totalSteps: totalStepsForCatch,
              leaseUntil: 0,
              evaluations: newEvals,
              ...(claimed.confirmationProfile && { confirmationYields: 0 }),
              ...(exactResults.changed && { exactConfirmationResults: exactResults.values }),
            });
          } catch {
            // Best-effort checkpoint before recording retry.
          }
        }
        const message = err instanceof Error ? err.message : String(err);
        const engineRetry = err instanceof EngineQueueTimeoutError || err instanceof EngineBusyError
          ? "queue"
          : isRetryableEngineError(err) ? "transient" : undefined;
        await store.failOrRetryReview({
          gameId: review.gameId,
          pgnHash: review.pgnHash,
          profileId: review.profileId,
          fence: review.fence,
          error: message,
          now: now(),
          maxAttempts,
          retryDelayMs,
          ...(engineRetry && { engineRetry }),
        });
        const nextDue = await store.getNextPendingReviewDueAt({
          profileId: profile.profileId,
        });
        return {
          status: "failed",
          gameId: review.gameId,
          cursor: completedEnd,
          totalSteps: totalStepsForCatch,
          hasMoreWork: nextDue !== null,
        };
      }
    },
  };
}
