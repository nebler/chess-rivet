import { Chess } from "chess.js";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import type { RawAccess } from "rivetkit/db";
import { describe, expect, it, vi } from "vitest";
import { migrateBankSchema } from "../../src/actors/bank/schema.ts";
import { BankStore } from "../../src/actors/bank/store.ts";
import { EngineCrashError, EngineQueueTimeoutError, EngineTimeoutError } from "../../src/engines/errors.ts";
import { CONFIRM_NODES } from "../../src/domain/threats.ts";
import { hashPgn } from "../../src/domain/game-identity.ts";
import { DEFAULT_ANALYSIS_PROFILE, type EngineService } from "../../src/domain/types.ts";
import { parseChessComGame } from "../../src/import/chesscom.ts";
import { GAME_INSIGHTS_VERSION } from "../../src/review/insights.ts";
import { createResumableReviewRunner, readOrBackfillReviewInsights } from "../../src/review/resumable.ts";

function createInMemoryRawAccess(): RawAccess {
  const db = new DatabaseSync(":memory:");
  let txDepth = 0;

  const execute: RawAccess["execute"] = async <TRow extends Record<string, unknown> = Record<string, unknown>>(
    query: string,
    ...args: unknown[]
  ): Promise<TRow[]> => {
    const stmt = db.prepare(query);
    const trimmed = query.trimStart().toUpperCase();
    if (trimmed.startsWith("SELECT") || trimmed.startsWith("PRAGMA")) {
      return stmt.all(...(args as any[])) as TRow[];
    }
    stmt.run(...(args as any[]));
    return [];
  };

  const access: RawAccess = {
    execute,
    async transaction<T>(cb: (tx: RawAccess) => Promise<T> | T): Promise<T> {
      const isOuter = txDepth === 0;
      txDepth++;
      if (isOuter) db.exec("BEGIN IMMEDIATE");
      try {
        const result = await cb(access);
        if (isOuter) db.exec("COMMIT");
        return result;
      } catch (err) {
        if (isOuter) db.exec("ROLLBACK");
        throw err;
      } finally {
        txDepth--;
      }
    },
    async close() {
      db.close();
    },
  };

  return access;
}

async function seedSingleGame(store: BankStore, now: number) {
  const profileId = DEFAULT_ANALYSIS_PROFILE.profileId;
  await store.ensureConfig({
    account: "nebleroni",
    pollIntervalMs: 300_000,
    profileId,
    autoReview: true,
    now,
  });

  // 6-ply game -> 7 positions
  const game = parseChessComGame("nebleroni", {
    url: "https://www.chess.com/game/live/888001",
    pgn: '[White "nebleroni"]\n[Black "opp"]\n[Result "1-0"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 1-0',
    end_time: 1732950000,
    time_control: "600",
    time_class: "rapid",
    rules: "chess",
    white: { username: "nebleroni", rating: 1500, result: "win" },
    black: { username: "opp", rating: 1500, result: "resigned" },
  })!;

  await store.commitPollResult({
    provider: "chesscom",
    account: "nebleroni",
    profileId,
    now,
    nextPollAt: now + 300_000,
    months: [
      {
        month: "2026-11",
        archiveUrl: "https://example.test/2026/11",
        status: "ok",
        etag: '"e1"',
        lastModified: null,
        retryAfterMs: null,
        error: null,
        games: [game],
      },
    ],
    monthNextPollAt: new Map([["2026-11", now + 300_000]]),
    indexError: null,
  });

  return game;
}

describe("P0-2: slice deadline, cancellation signal, checkpoint-before-yield, competing claims", () => {
  it("backs off after queue timeouts and recovers reviews after transient engine failures", async () => {
    const db = createInMemoryRawAccess();
    try {
      await migrateBankSchema(db);
      const store = new BankStore(db);
      let now = Date.now();
      const game = await seedSingleGame(store, now);
      const profile = DEFAULT_ANALYSIS_PROFILE;
      const runner = createResumableReviewRunner({ maxAttempts: 1, retryDelayMs: 1_000 });
      const run = (evaluate: EngineService["evaluate"]) => runner.runSlice({
        playerId: "nebleroni", store, engine: { evaluate }, profile, sliceSize: 10,
        leaseMs: 5_000, now: () => now, applyToNemesis: async () => ({ commitHash: "recovered" }),
      });

      await run(async () => { throw new EngineQueueTimeoutError(); });
      expect(await store.getReviewForGame(game.gameId)).toMatchObject({
        phase: "queued", attempts: 0, retryAt: now + 1_000,
      });
      expect((await run(async () => { throw new Error("Claimed before retry"); })).status).toBe("idle");

      now += 1_000;
      await run(async () => { throw new EngineCrashError(1, null); });
      expect(await store.getReviewForGame(game.gameId)).toMatchObject({
        phase: "queued", attempts: 1, retryAt: now + 2_000,
      });

      now += 2_000;
      const finished = await run(async () => ({ cp: 0, mate: false, pv: [] }));
      expect(finished.status).toBe("completed");
      expect((await store.getCounts()).reviewsFailed).toBe(0);
    } finally {
      await db.close();
    }
  });

  it("requeues reviews that previously exhausted the retry budget waiting for the engine", async () => {
    const db = createInMemoryRawAccess();
    try {
      await migrateBankSchema(db);
      const store = new BankStore(db);
      const now = Date.now();
      const game = await seedSingleGame(store, now);
      await db.execute(`UPDATE reviews SET phase = 'failed', attempts = 5, error = 'Engine request timed out in queue'`);
      await migrateBankSchema(db);
      const review = await store.getReviewForGame(game.gameId);
      expect(review).toMatchObject({ phase: "queued", attempts: 0 });
      expect(review!.retryAt).toBeGreaterThan(now);
      expect(await store.claimReviewSlice({ now, leaseMs: 5_000 })).toBeNull();
      expect((await store.claimReviewSlice({ now: review!.retryAt, leaseMs: 5_000 }))?.game.gameId).toBe(game.gameId);
    } finally {
      await db.close();
    }
  });

  it("persists insights and a conversion entry when a review publishes zero moments", async () => {
    const db = createInMemoryRawAccess();
    try {
      await migrateBankSchema(db);
      const store = new BankStore(db);
      const now = Date.now();
      const seed = await seedSingleGame(store, now);
      const board = new Chess("k7/8/2K5/2Q5/8/8/8/8 w - - 0 1");
      board.setHeader("Result", "1/2-1/2");
      board.move("Qb6");
      const game = parseChessComGame("nebleroni", {
        url: "https://www.chess.com/game/live/888002",
        pgn: board.pgn(),
        end_time: seed.playedAt,
        time_control: "600", time_class: "rapid", rules: "chess",
        white: { username: "nebleroni", rating: 1500, result: "stalemate" },
        black: { username: "opp", rating: 1500, result: "stalemate" },
      })!;
      const profile = DEFAULT_ANALYSIS_PROFILE;
      await store.importGame(game, profile.profileId, now);
      const runner = createResumableReviewRunner({ maxMoments: 0 });
      const run = () => runner.runSlice({
        playerId: "nebleroni", store, profile, gameId: game.gameId, sliceSize: 10,
        leaseMs: 5_000, now: () => now,
        engine: { evaluate: async () => ({ cp: 1000, mate: false, pv: ["c5a5"] }) },
        applyToNemesis: async () => ({ commitHash: "receipt" }),
      });
      expect(await run()).toMatchObject({ status: "completed", momentCount: 0 });
      expect(await run()).toMatchObject({ status: "idle" });
      expect(await store.getReviewInsights(game.gameId, game.pgnHash, profile.profileId)).toEqual([
        expect.objectContaining({ kind: "thrown-win", ply: 0 }),
        expect.objectContaining({ kind: "stalemate", ply: 0 }),
      ]);
      expect(await db.execute("SELECT game_id, profile_id, pgn_hash, version, entry_ply, result FROM conversion_entries"))
        .toEqual([{
          game_id: game.gameId, profile_id: profile.profileId, pgn_hash: game.pgnHash,
          version: 1, entry_ply: 0, result: "draw",
        }]);
    } finally {
      await db.close();
    }
  });

  it("clears legacy scan rows and starts the new scan with standalone FENs", async () => {
    const db = createInMemoryRawAccess();
    try {
      await migrateBankSchema(db);
      const store = new BankStore(db);
      const now = Date.now();
      const game = await seedSingleGame(store, now);
      const legacy = await store.claimReviewSlice({ now, leaseMs: 5_000, scanVersion: 2 });
      await store.checkpointReviewSlice({
        ...legacy!.review, nextCursor: 2, totalSteps: 7, leaseUntil: 0,
        evaluations: ["ply:0", "ply:1"].map((stepKey) => ({
          stepKey, fen: "legacy", eval: { cp: 999, mate: false, pv: [] }, evaluatedAt: now,
        })),
      });

      const board = new Chess();
      const fens = [board.fen(), ...["e4", "e5", "Nf3"].map((san) => board.move(san).after)];
      const scanned: string[] = [];
      const runner = createResumableReviewRunner();
      const slice = () => runner.runSlice({
        playerId: "nebleroni", store, profile: DEFAULT_ANALYSIS_PROFILE, sliceSize: 2,
        leaseMs: 5_000, now: () => now, applyToNemesis: async () => ({ commitHash: "commit" }),
        engine: { async evaluate(req) {
          expect(req.history).toBeUndefined();
          expect(req.lane).toBe("background");
          scanned.push(req.fen);
          return { cp: 0, mate: false, pv: [] };
        } },
      });
      expect(await slice()).toMatchObject({ status: "progressed", cursor: 2 });
      expect(scanned).toEqual(fens.slice(0, 2));
      expect([...(await store.getEvaluations(game.gameId, game.pgnHash, legacy!.review.profileId)).values()]
        .map(({ eval: evaluation }) => evaluation.cp)).toEqual([0, 0]);

      expect(await slice()).toMatchObject({ status: "progressed", cursor: 4 });
      expect(scanned).toEqual(fens);
    } finally {
      await db.close();
    }
  });

  it("checkpoints a completed forced-search baseline when the review yields and reuses it on resume", async () => {
    const db = createInMemoryRawAccess();
    try {
      await migrateBankSchema(db);
      const store = new BankStore(db);
      const game = await seedSingleGame(store, Date.now());
      const abort = new AbortController();
      let baselineCalls = 0;
      const engine: EngineService = {
        async evaluate(req) {
          const board = new Chess(req.fen);
          for (const move of req.history ?? []) board.move(move);
          if (req.searchNodes === CONFIRM_NODES && !req.history?.length && !req.searchMove) {
            baselineCalls++;
            return { cp: 250, mate: false, pv: ["d2d4"] };
          }
          // The baseline runs beside this search and is done by the time the review is stopped.
          if (req.searchMove === "e2e4" && !abort.signal.aborted) {
            await delay(1);
            abort.abort();
          }
          const move = req.searchMove ?? board.moves({ verbose: true })[0]!.lan;
          return {
            cp: req.searchMove ? -250 : Number(board.fen().split(" ")[5]) === 1 ? 250 : 0,
            mate: false, pv: [move],
          };
        },
      };
      const runner = createResumableReviewRunner();
      const request = {
        playerId: "nebleroni", store, engine, profile: DEFAULT_ANALYSIS_PROFILE, sliceSize: 10,
        leaseMs: 5_000, now: Date.now, applyToNemesis: async () => ({ commitHash: "commit-1" }),
      };
      const first = await runner.runSlice({ ...request, signal: abort.signal });
      expect(first).toMatchObject({ status: "progressed", cursor: 7, totalSteps: 7, yielded: true });
      const stored = await store.getEvaluations(game.gameId, game.pgnHash, DEFAULT_ANALYSIS_PROFILE.profileId);
      expect([...stored.keys()].filter((key) => key.startsWith("rules:"))).toHaveLength(1);
      expect(baselineCalls).toBe(1);

      expect(await runner.runSlice(request)).toMatchObject({ status: "completed", momentCount: 1 });
      expect(baselineCalls).toBe(1);
    } finally {
      await db.close();
    }
  });

  it("checkpoints confirmation progress when the engine reaches the slice deadline", async () => {
    async function run(stall: boolean) {
      const db = createInMemoryRawAccess();
      try {
        await migrateBankSchema(db);
        const store = new BankStore(db);
        let now = Date.now();
        const game = await seedSingleGame(store, now);
        const deadlineAt = now + 3_000;
        let baselineCalls = 0;
        let timedOut = false;
        const engine: EngineService = {
          async evaluate(req) {
            const board = new Chess(req.fen);
            for (const move of req.history ?? []) board.move(move);
            if (req.searchNodes === CONFIRM_NODES && !req.history?.length && !req.searchMove) {
              baselineCalls++;
              return { cp: 250, mate: false, pv: ["d2d4"] };
            }
            if (stall && !timedOut && req.searchMove === "e2e4") {
              timedOut = true;
              await delay(1);
              now = deadlineAt;
              throw new EngineTimeoutError();
            }
            const move = req.searchMove ?? board.moves({ verbose: true })[0]!.lan;
            return {
              cp: req.searchMove ? -250 : Number(board.fen().split(" ")[5]) === 1 ? 250 : 0,
              mate: false, pv: [move],
            };
          },
        };
        const runner = createResumableReviewRunner();
        const request = {
          playerId: "nebleroni", store, engine, profile: DEFAULT_ANALYSIS_PROFILE, sliceSize: 10,
          leaseMs: 5_000, now: () => now, applyToNemesis: async () => ({ commitHash: "commit" }),
        };
        const first = await runner.runSlice({ ...request, deadlineAt });
        if (stall) {
          expect(first).toMatchObject({ status: "progressed", cursor: 7, yielded: true });
          expect((await store.getReviewForGame(game.gameId))?.attempts).toBe(0);
          expect(await runner.runSlice(request)).toMatchObject({ status: "completed", momentCount: 1 });
        } else {
          expect(first).toMatchObject({ status: "completed", momentCount: 1 });
        }
        expect(baselineCalls).toBe(1);
        return await store.getMomentsForReview(game.gameId, game.pgnHash, DEFAULT_ANALYSIS_PROFILE.profileId);
      } finally {
        await db.close();
      }
    }

    expect(await run(true)).toEqual(await run(false));
  });

  it("yields before lease/action deadline with slow evaluations and checkpoints completed work", async () => {
    const raw = createInMemoryRawAccess();
    await migrateBankSchema(raw);
    const store = new BankStore(raw);
    const game = await seedSingleGame(store, Date.now());

    const evaluatedKeys: string[] = [];
    const seenDeadlines: number[] = [];
    const engine: EngineService = {
      async evaluate(req) {
        evaluatedKeys.push(req.requestKey);
        if (req.deadlineMs !== undefined) seenDeadlines.push(req.deadlineMs);
        await delay(75);
        return { cp: 15, mate: false, pv: [] };
      },
    };

    const runner = createResumableReviewRunner();
    const t0 = Date.now();
    // 12-position slice against a 210ms action deadline and 400ms lease:
    // can only fit ~2 evaluations before yielding.
    const first = await runner.runSlice({
      playerId: "nebleroni",
      store,
      engine,
      profile: DEFAULT_ANALYSIS_PROFILE,
      sliceSize: 12,
      leaseMs: 400,
      deadlineAt: t0 + 210,
      now: Date.now,
      applyToNemesis: async () => ({ commitHash: "commit-1" }),
    });
    const elapsed = Date.now() - t0;

    expect(first.status).toBe("progressed");
    expect(first.yielded).toBe(true);
    expect(first.cursor).toBeGreaterThanOrEqual(1);
    expect(first.cursor).toBeLessThan(7);
    expect(elapsed).toBeLessThan(380); // Stayed strictly under the 400ms lease!
    expect(seenDeadlines.every((d) => d <= 210)).toBe(true);

    // Completed evaluations were checkpointed cleanly and lease was released.
    const midRev = await store.getReviewForGame(game.gameId);
    expect(midRev?.cursor).toBe(first.cursor);
    expect(midRev?.leaseUntil).toBe(0);
    const storedEvals = await store.getEvaluations(
      game.gameId,
      game.pgnHash,
      DEFAULT_ANALYSIS_PROFILE.profileId,
    );
    expect(storedEvals.size).toBe(first.cursor);

    // Subsequent slices finish from the checkpointed cursor without re-evaluating completed plies.
    const evalsBeforeResume = evaluatedKeys.length;
    const second = await runner.runSlice({
      playerId: "nebleroni",
      store,
      engine: {
        async evaluate(req) {
          evaluatedKeys.push(req.requestKey);
          return { cp: 15, mate: false, pv: [] };
        },
      },
      profile: DEFAULT_ANALYSIS_PROFILE,
      sliceSize: 12,
      leaseMs: 5_000,
      deadlineAt: Date.now() + 4_000,
      now: Date.now,
      applyToNemesis: async () => ({ commitHash: "commit-1" }),
    });
    expect(second.status).toBe("completed");
    expect(second.nemesisCommitHash).toBe("commit-1");
    expect(evaluatedKeys.length - evalsBeforeResume).toBe(7 - first.cursor!);

    await raw.close();
  });

  it("consumes cancellation signal mid-slice and checkpoints completed evaluations before yielding", async () => {
    const raw = createInMemoryRawAccess();
    await migrateBankSchema(raw);
    const store = new BankStore(raw);
    const game = await seedSingleGame(store, Date.now());

    const ac = new AbortController();
    let evalCalls = 0;
    const engine: EngineService = {
      async evaluate() {
        evalCalls++;
        if (evalCalls === 2) {
          // Finish eval #2, then cancel before eval #3 starts (or mid-eval #3).
          return { cp: 25, mate: false, pv: [] };
        }
        if (evalCalls === 3) {
          // Simulate slow eval #3 interrupted by cancellation signal
          setTimeout(() => ac.abort(new Error("action cancelled")), 15);
          await delay(5_000);
          return { cp: 25, mate: false, pv: [] };
        }
        return { cp: 25, mate: false, pv: [] };
      },
    };

    const runner = createResumableReviewRunner();
    const t0 = Date.now();
    const outcome = await runner.runSlice({
      playerId: "nebleroni",
      store,
      engine,
      profile: DEFAULT_ANALYSIS_PROFILE,
      sliceSize: 12,
      leaseMs: 10_000,
      deadlineAt: t0 + 8_000,
      signal: ac.signal,
      now: Date.now,
      applyToNemesis: async () => ({ commitHash: "commit-cancel" }),
    });
    const elapsed = Date.now() - t0;

    expect(elapsed).toBeLessThan(1_000); // Exited promptly upon abort!
    expect(outcome.status).toBe("progressed");
    expect(outcome.yielded).toBe(true);
    expect(outcome.cursor).toBe(2);

    const storedEvals = await store.getEvaluations(
      game.gameId,
      game.pgnHash,
      DEFAULT_ANALYSIS_PROFILE.profileId,
    );
    expect(storedEvals.size).toBe(2);
    const rev = await store.getReviewForGame(game.gameId);
    expect(rev?.cursor).toBe(2);
    expect(rev?.leaseUntil).toBe(0);

    await raw.close();
  });

  it("stops cleanly with stale_fence under competing claims and never clobbers the winning worker", async () => {
    const raw = createInMemoryRawAccess();
    await migrateBankSchema(raw);
    const store = new BankStore(raw);
    const game = await seedSingleGame(store, Date.now());

    let releaseWorker1!: () => void;
    const worker1InEval = new Promise<void>((resolve) => {
      releaseWorker1 = resolve;
    });
    let resumeWorker1!: () => void;
    const worker1Gate = new Promise<void>((resolve) => {
      resumeWorker1 = resolve;
    });

    const slowEngine: EngineService = {
      async evaluate(req) {
        if (req.requestKey.endsWith("ply:0")) {
          return { cp: 999, mate: false, pv: [] };
        }
        releaseWorker1();
        await worker1Gate;
        return { cp: 999, mate: false, pv: [] };
      },
    };

    const runner = createResumableReviewRunner();
    const ac1 = new AbortController();

    // Worker 1 starts with a 2000ms lease and stalls in ply:1
    const worker1Promise = runner.runSlice({
      playerId: "nebleroni",
      store,
      engine: slowEngine,
      profile: DEFAULT_ANALYSIS_PROFILE,
      sliceSize: 12,
      leaseMs: 2_000,
      deadlineAt: Date.now() + 5_000,
      signal: ac1.signal,
      now: Date.now,
      applyToNemesis: async () => ({ commitHash: "stale-commit" }),
    });

    await worker1InEval;
    // Simulate lease expiry / competing reclaim while Worker 1 is still stalled in ply:1
    const worker2 = await runner.runSlice({
      playerId: "nebleroni",
      store,
      engine: { evaluate: async () => ({ cp: 10, mate: false, pv: [] }) },
      profile: DEFAULT_ANALYSIS_PROFILE,
      sliceSize: 12,
      leaseMs: 5_000,
      deadlineAt: Date.now() + 4_000,
      ignoreLease: true,
      now: Date.now,
      applyToNemesis: async () => ({ commitHash: "winner-commit" }),
    });
    expect(worker2.status).toBe("completed");
    expect(worker2.nemesisCommitHash).toBe("winner-commit");

    // Now cancel / unblock Worker 1; its checkpoint with stale fence=1 MUST return stale_fence
    // and NOT clobber Worker 2's completed review or evaluations!
    ac1.abort();
    resumeWorker1();
    const worker1 = await worker1Promise;
    expect(worker1.status).toBe("stale_fence");

    const finalRev = await store.getReviewForGame(game.gameId);
    expect(finalRev?.phase).toBe("completed");
    expect(finalRev?.nemesisCommitHash).toBe("winner-commit");
    const evals = await store.getEvaluations(
      game.gameId,
      game.pgnHash,
      DEFAULT_ANALYSIS_PROFILE.profileId,
    );
    expect(evals.get("ply:0")?.eval.cp).toBe(10); // Not overwritten with Worker 1's 999!

    await raw.close();
  });

  it("checkpoints completed evaluations even when a later evaluation in the same slice errors", async () => {
    const raw = createInMemoryRawAccess();
    await migrateBankSchema(raw);
    const store = new BankStore(raw);
    const game = await seedSingleGame(store, 10_000);

    let count = 0;
    const flakyEngine: EngineService = {
      async evaluate() {
        count++;
        if (count === 3) {
          throw new Error("Stockfish crashed mid-slice");
        }
        return { cp: 42, mate: false, pv: [] };
      },
    };

    const runner = createResumableReviewRunner({ retryDelayMs: 1_000 });
    const res = await runner.runSlice({
      playerId: "nebleroni",
      store,
      engine: flakyEngine,
      profile: DEFAULT_ANALYSIS_PROFILE,
      sliceSize: 12,
      leaseMs: 5_000,
      deadlineAt: 14_000,
      now: () => 10_000,
      applyToNemesis: async () => ({ commitHash: "commit-retry" }),
    });

    expect(res.status).toBe("failed");
    expect(res.cursor).toBe(2);

    const storedEvals = await store.getEvaluations(
      game.gameId,
      game.pgnHash,
      DEFAULT_ANALYSIS_PROFILE.profileId,
    );
    expect(storedEvals.size).toBe(2);
    const rev = await store.getReviewForGame(game.gameId);
    expect(rev?.cursor).toBe(2);
    expect(rev?.attempts).toBe(1);

    await raw.close();
  });
});

it("backs off repeated confirmation stalls and publishes only the verified subset", async () => {
  const db = createInMemoryRawAccess();
  try {
    await migrateBankSchema(db);
    const store = new BankStore(db);
    let now = Date.now();
    const game = await seedSingleGame(store, now);
    const profile = DEFAULT_ANALYSIS_PROFILE;
    let receipts = 0;
    let stalls = 0;
    const run = (deadlineMs = 3_000) => createResumableReviewRunner({ retryDelayMs: 1_000 }).runSlice({
      playerId: "nebleroni", store: new BankStore(db), profile, sliceSize: 10, leaseMs: 4_000,
      deadlineAt: now + deadlineMs, now: () => now,
      applyToNemesis: async () => ({ commitHash: `commit-${++receipts}` }),
      engine: { async evaluate(req) {
        const board = new Chess(req.fen);
        for (const move of req.history ?? []) board.move(move);
        const ply = req.history?.length ?? Number(req.requestKey.split(":").at(-1));
        if (req.history && ply === 2) {
          stalls++;
          now += req.deadlineMs!;
          throw new EngineTimeoutError();
        }
        // Verify the drop on e4 first, then stall on the smaller Nf3 candidate.
        if (req.history) {
          return { cp: req.searchMove ? -250 : 400, mate: false,
            pv: [req.searchMove ?? board.moves({ verbose: true }).find((move) => move.lan !== "e2e4")!.lan] };
        }
        return { cp: [400, 250, 300, 180, 0, 0, 0][ply]!, mate: false,
          pv: [board.moves({ verbose: true })[0]!.lan] };
      } },
    });
    const row = async () => (await db.execute("SELECT confirmation_yields, phase, retry_at FROM reviews"))[0];
    expect(await run()).toMatchObject({ status: "progressed", yielded: true });
    expect(await row()).toMatchObject({ confirmation_yields: 0 });
    expect(await run(100)).toMatchObject({ status: "progressed", yielded: true });
    expect(await row()).toMatchObject({ confirmation_yields: 0 });
    expect(await run()).toMatchObject({ status: "progressed", yielded: true });
    expect(await row()).toMatchObject({ confirmation_yields: 1 });
    for (const consecutive of [2, 3]) {
      expect(await run()).toMatchObject({ status: "progressed", yielded: true });
      expect(await row()).toMatchObject({ confirmation_yields: consecutive, phase: "queued", retry_at: now + 1_000 });
      expect(await run()).toMatchObject({ status: "idle" });
      now += 1_000;
    }
    expect(await run()).toMatchObject({ status: "progressed", yielded: true });
    expect(await row()).toMatchObject({ confirmation_yields: 4 });
    expect(receipts).toBe(0);
    expect(await run()).toMatchObject({ status: "completed", momentCount: 1, nemesisCommitHash: "commit-1" });
    expect(stalls).toBe(6);
    expect((await store.getMomentsForReview(game.gameId, game.pgnHash, profile.profileId)).map((moment) => moment.ply))
      .toEqual([0]);
    expect(await store.getReviewInsights(game.gameId, game.pgnHash, profile.profileId)).not.toHaveLength(0);
    expect((await store.listTimeline({ gameId: game.gameId })).map(({ step }) => step))
      .toEqual(["reviewCommitted", "nemesisCommit"]);
  } finally {
    await db.close();
  }
});

it("keeps the confirmation tier when newly imported games move a paused review into history", async () => {
  const db = createInMemoryRawAccess();
  try {
    await migrateBankSchema(db);
    const store = new BankStore(db);
    let now = Date.now();
    const game = await seedSingleGame(store, now);
    let paused = false;
    const confirmationNodes: number[] = [];
    const engine: EngineService = { async evaluate(req) {
      const board = new Chess(req.fen);
      for (const move of req.history ?? []) board.move(move);
      if (req.history) {
        confirmationNodes.push(req.searchNodes!);
        if (!paused) {
          paused = true;
          now += req.deadlineMs!;
          throw new EngineTimeoutError();
        }
      }
      return { cp: req.searchMove ? -250 : Number(board.fen().split(" ")[5]) === 1 ? 250 : 0,
        mate: false, pv: [req.searchMove ?? board.moves({ verbose: true })[0]!.lan] };
    } };
    const run = () => createResumableReviewRunner().runSlice({
      playerId: "nebleroni", store: new BankStore(db), engine, profile: DEFAULT_ANALYSIS_PROFILE,
      sliceSize: 10, leaseMs: 5_000, now: () => now, gameId: game.gameId,
      applyToNemesis: async () => ({ commitHash: "commit" }),
    });
    expect(await run()).toMatchObject({ status: "progressed", cursor: 7, yielded: true });
    for (let i = 1; i <= 50; i++) {
      await store.importGame({ ...game, gameId: `chesscom:live/${i}`, externalId: String(i),
        playedAt: game.playedAt + i }, DEFAULT_ANALYSIS_PROFILE.profileId, now);
    }
    expect(await run()).toMatchObject({ status: "completed" });
    expect(confirmationNodes.length).toBeGreaterThan(1);
    expect(confirmationNodes.slice(0, 2)).toEqual([CONFIRM_NODES, CONFIRM_NODES]);
  } finally {
    await db.close();
  }
});

it("backfills a legacy completed review from stored PGN and evaluations without publishing again", async () => {
  const db = createInMemoryRawAccess();
  try {
    await migrateBankSchema(db);
    const store = new BankStore(db);
    const now = Date.now();
    const game = await seedSingleGame(store, now);
    const profile = DEFAULT_ANALYSIS_PROFILE;
    let publications = 0;
    const run = () => createResumableReviewRunner().runSlice({
      playerId: "nebleroni", store, profile, sliceSize: 10, leaseMs: 5_000, now: () => now,
      applyToNemesis: async () => ({ commitHash: `receipt-${++publications}` }),
      engine: { evaluate: async () => ({ cp: 0, mate: false, pv: [] }) },
    });
    expect(await run()).toMatchObject({ status: "completed", nemesisCommitHash: "receipt-1" });
    const insights = await store.getReviewInsights(game.gameId, game.pgnHash, profile.profileId);
    expect(insights).not.toHaveLength(0);
    const completed = (await store.getReviewForGame(game.gameId, profile.profileId))!;
    const timeline = await store.listTimeline({ gameId: game.gameId });
    await db.execute("UPDATE reviews SET insights_json = NULL, insights_version = 0");
    await migrateBankSchema(db);

    const opened = new BankStore(db);
    const storedGame = (await opened.getGame(game.gameId))!;
    expect(await readOrBackfillReviewInsights(opened, storedGame, completed, [])).toEqual(insights);
    expect(await opened.getReviewInsightSnapshot(game.gameId, game.pgnHash, profile.profileId))
      .toEqual({ version: GAME_INSIGHTS_VERSION, insights });
    expect(await readOrBackfillReviewInsights(opened, storedGame, completed, [])).toEqual(insights);
    expect(await store.enqueueReview(game.gameId, profile.profileId)).toEqual(completed);
    expect(await run()).toMatchObject({ status: "idle" });
    expect(publications).toBe(1);
    expect(await store.listTimeline({ gameId: game.gameId })).toEqual(timeline);
  } finally {
    await db.close();
  }
});

it("reads only the current scan window and caps conversion confirmation work", async () => {
  const db = createInMemoryRawAccess();
  try {
    await migrateBankSchema(db);
    const store = new BankStore(db);
    const now = Date.now();
    const board = new Chess("4k3/8/8/8/8/8/1R6/4K3 w - - 0 1");
    const seen = new Set([board.fen().split(" ").slice(0, 4).join(" ")]);
    for (let ply = 0; ply < 30; ply++) {
      const move = board.moves({ verbose: true }).find((candidate) =>
        !candidate.captured && !seen.has(candidate.after.split(" ").slice(0, 4).join(" ")))!;
      board.move(move);
      seen.add(move.after.split(" ").slice(0, 4).join(" "));
    }
    const pgn = board.pgn();
    const baseGame = await seedSingleGame(store, now);
    const game = { ...baseGame, pgn, pgnHash: hashPgn(pgn), result: "loss" as const };
    const profile = DEFAULT_ANALYSIS_PROFILE;
    await store.importGame(game, profile.profileId, now);
    const reads = vi.spyOn(store, "getEvaluations");
    let conversionChecks = 0;
    const run = (sliceSize: number) => createResumableReviewRunner().runSlice({
      playerId: "nebleroni", store, profile, sliceSize, leaseMs: 5_000,
      now: () => now, applyToNemesis: async () => ({ commitHash: "receipt" }),
      exactConversion: async () => { conversionChecks++; return undefined; },
      engine: { evaluate: async (req) => ({ cp: req.fen.includes(" w ") ? 1000 : -1000, mate: false, pv: [] }) },
    });
    expect(await run(4)).toMatchObject({ status: "progressed", cursor: 4 });
    expect(await run(4)).toMatchObject({ status: "progressed", cursor: 8 });
    expect(reads.mock.calls.map((call) => call[3])).toEqual([
      ["ply:0", "ply:1", "ply:2", "ply:3"], ["ply:4", "ply:5", "ply:6", "ply:7"],
    ]);
    expect(await run(25)).toMatchObject({ status: "completed", cursor: 31 });
    const selections = reads.mock.calls.slice(2).map((call) => call[3]);
    expect(selections[0]).toHaveLength(23);
    expect(selections[1]).toBe("scan");
    // Six candidates, each with the best move and the played move searched at once.
    expect(selections.slice(2)).toHaveLength(12);
    expect(selections.slice(2).every((keys) => Array.isArray(keys) && keys.length === 1)).toBe(true);
    expect(conversionChecks).toBe(6);
  } finally {
    await db.close();
  }
});
