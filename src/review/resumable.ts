import { Chess, type Move } from "chess.js";
import type {
  ReviewRunner,
  ReviewSliceOutcome,
} from "../actors/bank/actor.ts";
import type { BankStore } from "../actors/bank/store.ts";
import {
  CLASSIFIER_VERSION,
  DEFAULT_MAX_MOMENTS_PER_GAME,
  selectMomentsByWinDrop,
  type CandidateMoveInput,
} from "../domain/classify.ts";
import type {
  AnalysisProfile,
  ApplyGameMeta,
  ApplyGameResult,
  Color,
  EngineService,
  GameRecord,
  LineStep,
  MomentRecord,
  MomentSummary,
  PositionEvaluation,
} from "../domain/types.ts";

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
  const moves = chess.history({ verbose: true });
  const initialFen = moves[0]?.before ?? new Chess().fen();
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
  const chess = new Chess(fen);
  if (chess.isCheckmate()) {
    return { cp: -10_000, mate: true, mateIn: 0, pv: [] };
  }
  if (chess.isDraw() || chess.isStalemate()) {
    return { cp: 0, mate: false, mateIn: null, pv: [] };
  }
  return null;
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

  const revisionId = `${game.pgnHash}:${profileId}`;
  return selected.map((c) => {
    const move = moves[c.ply]!;
    const evalBefore = evaluations[c.ply]!;
    const evalAfter = evaluations[c.ply + 1]!;
    const bestLine = playUciLine(move.before, evalBefore.pv, 6);
    const punishLine = playUciLine(move.after, evalAfter.pv, 6);
    const bestStep = bestLine[0] ?? null;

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
      beforeWin: c.beforeWin,
      afterWin: c.afterWin,
      drop: c.drop,
      fen: move.before,
      playedUci: moveToUci(move),
      playedSan: move.san,
      bestUci: bestStep?.uci ?? evalBefore.pv[0] ?? null,
      bestSan: bestStep?.san ?? null,
      evidence: {
        bestLine,
        punishLine,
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
  };
}

export interface ResumableReviewRunnerOptions {
  readonly maxMoments?: number;
  readonly maxAttempts?: number;
  readonly retryDelayMs?: number;
}

export function createResumableReviewRunner(
  options: ResumableReviewRunnerOptions = {},
): ReviewRunner {
  const maxMoments = options.maxMoments ?? DEFAULT_MAX_MOMENTS_PER_GAME;
  const maxAttempts = options.maxAttempts ?? 5;
  const retryDelayMs = options.retryDelayMs ?? 5_000;

  async function finalizeNemesis(input: {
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
    ) => Promise<ApplyGameResult | null>;
  }): Promise<ReviewSliceOutcome> {
    const summaries = toMomentSummaries(input.game, input.moments);
    const meta = toApplyGameMeta(input.game);
    const applied = await input.applyToNemesis(
      input.game.gameId,
      input.profile.profileVersion,
      summaries,
      meta,
    );

    const committed = await input.store.commitNemesisResult({
      gameId: input.game.gameId,
      pgnHash: input.pgnHash,
      profileId: input.profile.profileId,
      fence: input.fence,
      commitHash: applied?.commitHash ?? null,
      ...(applied === null ? { skippedReason: "nemesis_unavailable" } : {}),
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
      nemesisCommitHash: applied?.commitHash ?? null,
      hasMoreWork: nextDue !== null,
    };
  }

  return {
    async runSlice({
      store,
      engine,
      profile,
      sliceSize,
      leaseMs,
      now,
      gameId,
      ignoreLease,
      applyToNemesis,
    }): Promise<ReviewSliceOutcome> {
      const claimed = await store.claimReviewSlice({
        now: now(),
        leaseMs,
        ...(gameId !== undefined ? { gameId } : {}),
        profileId: profile.profileId,
        ...(profile.profileFingerprint !== undefined
          ? { profileFingerprint: profile.profileFingerprint }
          : {}),
        ...(ignoreLease !== undefined ? { ignoreLease } : {}),
      });

      if (!claimed) {
        return { status: "idle", hasMoreWork: false };
      }

      const { review, game } = claimed;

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
          const moments = await store.getMomentsForReview(
            review.gameId,
            review.pgnHash,
            review.profileId,
          );
          return await finalizeNemesis({
            store,
            game,
            pgnHash: review.pgnHash,
            profile,
            fence: review.fence,
            moments,
            totalSteps: review.totalSteps,
            now,
            applyToNemesis,
          });
        }

        // Case 2: scanning positions in bounded slices.
        const { moves, fens } = extractGamePositions(game.pgn);
        const totalSteps = fens.length;
        const existingEvals = await store.getEvaluations(
          review.gameId,
          review.pgnHash,
          review.profileId,
        );

        const start = Math.min(review.cursor, totalSteps);
        const end = Math.min(totalSteps, start + sliceSize);
        const newEvals: Array<{
          stepKey: string;
          fen: string;
          eval: PositionEvaluation;
          evaluatedAt: number;
        }> = [];

        // Perform all engine evaluations OUTSIDE any SQLite transaction.
        for (let i = start; i < end; i++) {
          const stepKey = stepKeyForPly(i);
          if (existingEvals.has(stepKey)) continue;

          const fen = fens[i]!;
          const terminal = terminalEvaluation(fen);
          const evaluation =
            terminal ??
            (await engine.evaluate({
              requestKey: `${review.gameId}:${review.pgnHash}:${review.profileId}:${stepKey}`,
              fen,
              ...(profile.depth !== undefined ? { depth: profile.depth } : {}),
              ...(profile.nodes !== undefined ? { nodes: profile.nodes } : {}),
              deadlineMs: Math.min(15_000, leaseMs),
            }));

          const evaluatedAt = now();
          newEvals.push({ stepKey, fen, eval: evaluation, evaluatedAt });
          existingEvals.set(stepKey, {
            stepKey,
            fen,
            eval: evaluation,
            evaluatedAt,
          });
        }

        // If more slices remain, checkpoint evaluations + cursor and release lease cleanly
        // so the next slice can immediately claim and proceed.
        if (end < totalSteps) {
          const ok = await store.checkpointReviewSlice({
            gameId: review.gameId,
            pgnHash: review.pgnHash,
            profileId: review.profileId,
            fence: review.fence,
            nextCursor: end,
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
            };
          }
          return {
            status: "progressed",
            gameId: review.gameId,
            cursor: end,
            totalSteps,
            hasMoreWork: true,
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

        const moments = buildMomentsFromEvaluations({
          game,
          profileId: review.profileId,
          moves,
          fens,
          evaluations: orderedEvals,
          maxMoments,
        });

        // Atomically commit moments + reviewCommitted timeline + transition to nemesis_pending.
        const committedMoments = await store.commitReviewMoments({
          gameId: review.gameId,
          pgnHash: review.pgnHash,
          profileId: review.profileId,
          fence: review.fence,
          totalSteps,
          moments,
          now: now(),
          leaseUntil: now() + leaseMs,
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

        // Call nemesis.applyGame OUTSIDE the SQLite transaction, then record nemesisCommit.
        return await finalizeNemesis({
          store,
          game,
          pgnHash: review.pgnHash,
          profile,
          fence: review.fence,
          moments,
          totalSteps,
          now,
          applyToNemesis,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        await store.failOrRetryReview({
          gameId: review.gameId,
          pgnHash: review.pgnHash,
          profileId: review.profileId,
          fence: review.fence,
          error: message,
          now: now(),
          maxAttempts,
          retryDelayMs,
        });
        const nextDue = await store.getNextPendingReviewDueAt({
          profileId: profile.profileId,
        });
        return {
          status: "failed",
          gameId: review.gameId,
          cursor: review.cursor,
          totalSteps: review.totalSteps,
          hasMoreWork: nextDue !== null,
        };
      }
    },
  };
}
