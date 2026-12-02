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
  classifyReviewedGame,
  type ClassifiedCandidate,
  selectMomentsByWinDrop,
  type CandidateMoveInput,
} from "../domain/classify.ts";
import {
  EngineBusyError,
  EngineQueueTimeoutError,
  isRetryableEngineError,
} from "../engines/errors.ts";
import type { ConversionEntry } from "../domain/classify-conversion.ts";
import { SCAN_NODES, terminalScore } from "../domain/threats.ts";
import type {
  AnalysisProfile,
  ApplyGameMeta,
  ApplyGameResult,
  Color,
  EngineEvalRequest,
  EngineService,
  GameRecord,
  LineStep,
  MomentRecord,
  MomentSummary,
  PositionEvaluation,
} from "../domain/types.ts";

// Build 1 evaluated isolated FENs. Version 2 uses the initial FEN and full move history.
const SCAN_VERSION = 2;

export interface ExtractedGamePositions {
  readonly moves: ReadonlyArray<Move>;
  /** `fens[i]` is the position before ply `i`; length = `moves.length + 1`. */
  readonly fens: ReadonlyArray<string>;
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
  return { moves, fens };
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

export function toApplyGameMeta(game: GameRecord): ApplyGameMeta {
  return {
    opening: game.opening,
    color: game.color,
    result: game.result,
    playedAt: game.playedAt,
    opponent: game.opponent,
    pgnHash: game.pgnHash,
  };
}

class SliceYieldError extends Error {
  readonly reason: "deadline" | "cancelled";
  constructor(reason: "deadline" | "cancelled") {
    super(`Review slice yielded (${reason})`);
    this.name = "SliceYieldError";
    this.reason = reason;
  }
}

async function evaluateWithBudget(
  engine: EngineService,
  request: EngineEvalRequest,
  effectiveDeadlineAt: number,
  now: () => number,
  signal?: AbortSignal,
): Promise<PositionEvaluation> {
  if (signal?.aborted) {
    throw new SliceYieldError("cancelled");
  }
  const remainingMs = effectiveDeadlineAt - now();
  if (remainingMs <= 0) {
    throw new SliceYieldError("deadline");
  }

  const evalPromise = engine.evaluate({
    ...request,
    deadlineMs: Math.max(25, Math.min(15_000, remainingMs)),
  });

  // Ensure an abandoned slow evaluation never triggers an unhandled rejection.
  evalPromise.catch(() => {});

  return await new Promise<PositionEvaluation>((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      fn();
    };

    const onAbort = () => finish(() => reject(new SliceYieldError("cancelled")));
    const timer = setTimeout(() => {
      finish(() => reject(new SliceYieldError("deadline")));
    }, Math.max(1, remainingMs));

    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });

    evalPromise.then(
      (res) => finish(() => resolve(res)),
      (err) => finish(() => reject(err)),
    );
  });
}

export interface ResumableReviewRunnerOptions {
  readonly maxMoments?: number;
  readonly maxAttempts?: number;
  readonly retryDelayMs?: number;
  readonly exactConversion?: Parameters<typeof classifyReviewedGame>[0]["exactConversion"];
}

export function createResumableReviewRunner(
  options: ResumableReviewRunnerOptions = {},
): ReviewRunner {
  const maxMoments = options.maxMoments ?? DEFAULT_MAX_MOMENTS_PER_GAME;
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
    const meta = toApplyGameMeta(input.game);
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
      signal,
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
        scanVersion: SCAN_VERSION,
        ...(profile.profileFingerprint !== undefined
          ? { profileFingerprint: profile.profileFingerprint }
          : {}),
        ...(ignoreLease !== undefined ? { ignoreLease } : {}),
      });

      if (!claimed) {
        return { status: "idle", hasMoreWork: false };
      }

      const { review, game } = claimed;
      const leaseReserveMs = Math.min(4_000, Math.max(50, Math.floor(leaseMs * 0.25)));
      const leaseDeadlineAt = claimedAt + Math.max(100, leaseMs - leaseReserveMs);
      const effectiveDeadlineAt =
        deadlineAt !== undefined ? Math.min(deadlineAt, leaseDeadlineAt) : leaseDeadlineAt;
      const initialSliceBudgetMs = effectiveDeadlineAt - claimedAt;

      let totalStepsForCatch = review.totalSteps;
      let completedEnd = review.cursor;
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
          return await finalizeNemesis({
            playerId,
            store,
            game,
            pgnHash: review.pgnHash,
            profile,
            fence: review.fence,
            moments,
            totalSteps: review.totalSteps,
            now,
            applyToNemesis,
            ...(onAfterNemesisApplyBeforeBankRecord
              ? { onAfterNemesisApplyBeforeBankRecord }
              : {}),
          });
        }

        // Case 2: scanning positions in bounded slices within the lease and action deadline.
        const { moves, fens } = extractGamePositions(game.pgn);
        const totalSteps = fens.length;
        totalStepsForCatch = totalSteps;
        const existingEvals = await store.getEvaluations(
          review.gameId,
          review.pgnHash,
          review.profileId,
        );

        const start = Math.min(review.cursor, totalSteps);
        const end = Math.min(totalSteps, start + sliceSize);
        completedEnd = start;
        let yieldedEarly = false;
        let yieldReason: "deadline" | "cancelled" | null = null;

        const fingerprint = profile.profileFingerprint ?? review.profileFingerprint;
        const profileOptions = {
          ...(profile.depth !== undefined ? { depth: profile.depth } : {}),
          ...(profile.nodes !== undefined ? { nodes: profile.nodes } : {}),
          ...(fingerprint && { expectedProfileFingerprint: fingerprint }),
        };
        const scanBoard = new Chess(fens[0]!);
        const history = moves.map(moveToUci);
        for (const move of moves.slice(0, start)) scanBoard.move(move);

        // Perform all engine evaluations OUTSIDE any SQLite transaction.
        for (let i = start; i < end; i++) {
          if (signal?.aborted) {
            yieldedEarly = true;
            yieldReason = "cancelled";
            break;
          }
          if (now() >= effectiveDeadlineAt) {
            yieldedEarly = true;
            yieldReason = "deadline";
            break;
          }

          const stepKey = stepKeyForPly(i);
          if (existingEvals.has(stepKey)) {
            if (moves[i]) scanBoard.move(moves[i]!);
            completedEnd = i + 1;
            continue;
          }

          const fen = fens[i]!;
          const terminal = terminalScore(scanBoard);
          let evaluation: PositionEvaluation;
          if (terminal) {
            evaluation = terminal;
          } else {
            try {
              evaluation = await evaluateWithBudget(
                engine,
                {
                  requestKey: `${review.gameId}:${review.pgnHash}:${review.profileId}:${stepKey}`,
                  fen: fens[0]!,
                  history: history.slice(0, i),
                  ...profileOptions,
                  searchNodes: SCAN_NODES,
                },
                effectiveDeadlineAt,
                now,
                signal,
              );
            } catch (err) {
              if (err instanceof SliceYieldError) {
                yieldedEarly = true;
                yieldReason = err.reason;
                break;
              }
              throw err;
            }
          }

          const evaluatedAt = now();
          newEvals.push({ stepKey, fen, eval: evaluation, evaluatedAt });
          existingEvals.set(stepKey, {
            stepKey,
            fen,
            eval: evaluation,
            evaluatedAt,
          });
          if (moves[i]) scanBoard.move(moves[i]!);
          completedEnd = i + 1;
        }

        // If a fresh slice could not finish even a single position within its lease deadline
        // (not due to cancellation or a short leftover action budget), record retry/backoff
        // so pathological positions do not spin infinitely.
        if (
          yieldedEarly &&
          yieldReason === "deadline" &&
          completedEnd === start &&
          newEvals.length === 0 &&
          initialSliceBudgetMs >= Math.floor((leaseMs - leaseReserveMs) * 0.5)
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

        // Final slice: checkpoint any remaining evaluations first (holding lease).
        const checkpointOk = await store.checkpointReviewSlice({
          gameId: review.gameId,
          pgnHash: review.pgnHash,
          profileId: review.profileId,
          fence: review.fence,
          nextCursor: totalSteps,
          totalSteps,
          leaseUntil: now() + leaseMs,
          evaluations: newEvals,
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
        const orderedEvals: PositionEvaluation[] = [];
        for (let i = 0; i < totalSteps; i++) {
          const found = existingEvals.get(stepKeyForPly(i));
          if (!found) {
            throw new Error(`Missing evaluation for ${review.gameId} at ${stepKeyForPly(i)}`);
          }
          orderedEvals.push(found.eval);
        }

        const scannedInSlice = newEvals.length;
        newEvals.length = 0;
        const search: Parameters<typeof classifyReviewedGame>[0]["search"] = async (position, nodes, searchMove) => {
          const played = position.history({ verbose: true });
          const fen = played[0]?.before ?? position.fen();
          const history = played.map(moveToUci);
          const hash = createHash("sha256").update(JSON.stringify([fen, history, searchMove, nodes])).digest("hex");
          const stepKey = `rules:${CLASSIFIER_VERSION}:${hash}`;
          const cached = existingEvals.get(stepKey);
          if (cached) return cached.eval;
          const evaluation = await evaluateWithBudget(engine, {
            requestKey: `${review.gameId}:${review.pgnHash}:${review.profileId}:${stepKey}`,
            fen,
            history,
            ...profileOptions,
            ...(searchMove !== undefined && { searchMove }),
            searchNodes: nodes,
          }, effectiveDeadlineAt, now, signal);
          const item = { stepKey, fen: position.fen(), eval: evaluation, evaluatedAt: now() };
          newEvals.push(item);
          existingEvals.set(stepKey, item);
          return evaluation;
        };

        let selected: ClassifiedCandidate[];
        let conversionEntry: ConversionEntry | null = null;
        try {
          selected = await classifyReviewedGame({
            moves, evaluations: orderedEvals, playerColor: game.color, result: game.result,
            termination: game.termination, maxMoments, search,
            ...(exactConversion && { exactConversion }),
            onConversionEntry: (entry) => { conversionEntry = entry; },
          });
        } catch (err) {
          if (!(err instanceof SliceYieldError)) throw err;
          if (err.reason === "deadline" && scannedInSlice === 0 && newEvals.length === 0 &&
            initialSliceBudgetMs >= Math.floor((leaseMs - leaseReserveMs) * 0.5)) {
            throw new Error(`Confirmation exceeded slice budget (${initialSliceBudgetMs}ms)`);
          }
          const saved = await store.checkpointReviewSlice({
            gameId: review.gameId, pgnHash: review.pgnHash, profileId: review.profileId,
            fence: review.fence, nextCursor: totalSteps, totalSteps, leaseUntil: 0, evaluations: newEvals,
          });
          return { status: saved ? "progressed" : "stale_fence", gameId: review.gameId,
            cursor: totalSteps, totalSteps, hasMoreWork: true, yielded: true };
        }
        if (newEvals.length > 0) {
          const saved = await store.checkpointReviewSlice({
            gameId: review.gameId, pgnHash: review.pgnHash, profileId: review.profileId,
            fence: review.fence, nextCursor: totalSteps, totalSteps,
            leaseUntil: now() + leaseMs, evaluations: newEvals,
          });
          if (!saved) return { status: "stale_fence", gameId: review.gameId, hasMoreWork: true };
          newEvals.length = 0;
        }
        const moments = toMomentRecords(game, review.profileId, moves, selected);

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
        if (newEvals.length > 0 && review.phase !== "nemesis_pending") {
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
