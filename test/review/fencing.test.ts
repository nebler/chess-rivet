import { DatabaseSync } from "node:sqlite";
import type { RawAccess } from "rivetkit/db";
import { describe, expect, it } from "vitest";
import { migrateBankSchema } from "../../src/actors/bank/schema.ts";
import { BankStore } from "../../src/actors/bank/store.ts";
import { DEFAULT_ANALYSIS_PROFILE, type EngineService } from "../../src/domain/types.ts";
import { parseChessComGame } from "../../src/import/chesscom.ts";
import { createResumableReviewRunner } from "../../src/review/resumable.ts";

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

describe("BankStore lease & fence invariants", () => {
  it("rejects stale-fence checkpoints after lease expiry and reclaim", async () => {
    const raw = createInMemoryRawAccess();
    await migrateBankSchema(raw);
    const store = new BankStore(raw);

    let clock = 10_000;
    await store.ensureConfig({
      account: "nebleroni",
      pollIntervalMs: 300_000,
      profileId: DEFAULT_ANALYSIS_PROFILE.profileId,
      autoReview: true,
      now: clock,
    });

    const game = parseChessComGame("nebleroni", {
      url: "https://www.chess.com/game/live/999001",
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
      profileId: DEFAULT_ANALYSIS_PROFILE.profileId,
      now: clock,
      nextPollAt: clock + 300_000,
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
      monthNextPollAt: new Map([["2026-11", clock + 300_000]]),
      indexError: null,
    });

    // Worker 1 claims with fence=1 and lease until clock + 5000
    const claim1 = await store.claimReviewSlice({ now: clock, leaseMs: 5_000 });
    expect(claim1?.review.fence).toBe(1);

    // While lease is active, Worker 2 cannot claim it
    const blocked = await store.claimReviewSlice({ now: clock + 1_000, leaseMs: 5_000 });
    expect(blocked).toBeNull();

    // After lease expires, Worker 2 reclaims with fence=2
    clock += 6_000;
    const claim2 = await store.claimReviewSlice({ now: clock, leaseMs: 5_000 });
    expect(claim2?.review.fence).toBe(2);

    // Stale Worker 1 attempts to checkpoint with fence=1 -> MUST be rejected!
    const staleWrite = await store.checkpointReviewSlice({
      gameId: game.gameId,
      pgnHash: game.pgnHash,
      profileId: DEFAULT_ANALYSIS_PROFILE.profileId,
      fence: 1,
      nextCursor: 3,
      totalSteps: 7,
      leaseUntil: 0,
      evaluations: [
        {
          stepKey: "ply:0",
          fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
          eval: { cp: 999, mate: false, pv: [] },
          evaluatedAt: clock,
        },
      ],
    });
    expect(staleWrite).toBe(false);

    // Verify no stale evaluation or cursor advance leaked into SQLite
    const rev = await store.getReviewForGame(game.gameId);
    expect(rev?.cursor).toBe(0);
    expect(rev?.fence).toBe(2);
    const evals = await store.getEvaluations(
      game.gameId,
      game.pgnHash,
      DEFAULT_ANALYSIS_PROFILE.profileId,
    );
    expect(evals.size).toBe(0);

    // Worker 2 finishes cleanly with fence=2 (after releasing or claiming again)
    await store.releaseLease({
      gameId: game.gameId,
      pgnHash: game.pgnHash,
      profileId: DEFAULT_ANALYSIS_PROFILE.profileId,
      fence: 2,
    });
    const engine: EngineService = {
      evaluate: async () => ({ cp: 20, mate: false, pv: [] }),
    };
    const runner = createResumableReviewRunner();
    const res = await runner.runSlice({
      playerId: "nebleroni",
      store,
      engine,
      profile: DEFAULT_ANALYSIS_PROFILE,
      sliceSize: 20,
      leaseMs: 5_000,
      now: () => clock,
      applyToNemesis: async () => ({ commitHash: "abc123" }),
    });
    expect(res.status).toBe("completed");
    expect(res.nemesisCommitHash).toBe("abc123");

    await raw.close();
  });
});
