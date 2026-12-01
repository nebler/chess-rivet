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

function makeRawGame(id: number, moves: string) {
  return parseChessComGame("nebleroni", {
    url: `https://www.chess.com/game/live/${id}`,
    pgn: `[White "nebleroni"]\n[Black "opp"]\n[Result "1-0"]\n\n${moves} 1-0`,
    end_time: 1732950000,
    time_control: "600",
    time_class: "rapid",
    rules: "chess",
    white: { username: "nebleroni", rating: 1500, result: "win" },
    black: { username: "opp", rating: 1500, result: "resigned" },
  })!;
}

describe("P0-1: scheduler eligibility matches claim eligibility", () => {
  it("marks superseded PGN revision reviews explicitly and never reports them as due", async () => {
    const raw = createInMemoryRawAccess();
    await migrateBankSchema(raw);
    const store = new BankStore(raw);
    const profileId = DEFAULT_ANALYSIS_PROFILE.profileId;
    let clock = 10_000;

    await store.ensureConfig({
      account: "nebleroni",
      pollIntervalMs: 300_000,
      profileId,
      autoReview: true,
      now: clock,
    });

    // Import PGN revision 1 and start scanning it (cursor advanced partially)
    const rev1 = makeRawGame(555001, "1. e4 e5 2. Nf3 Nc6");
    await store.commitPollResult({
      provider: "chesscom",
      account: "nebleroni",
      profileId,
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
          games: [rev1],
        },
      ],
      monthNextPollAt: new Map([["2026-11", clock + 300_000]]),
      indexError: null,
    });

    const claimedOld = await store.claimReviewSlice({ now: clock, leaseMs: 10_000, profileId });
    expect(claimedOld?.review.phase).toBe("scanning");
    expect(claimedOld?.review.pgnHash).toBe(rev1.pgnHash);

    // Revised PGN arrives while rev1 is mid-scan
    clock += 1_000;
    const rev2 = makeRawGame(555001, "1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5");
    expect(rev2.pgnHash).not.toBe(rev1.pgnHash);

    const pollOut = await store.commitPollResult({
      provider: "chesscom",
      account: "nebleroni",
      profileId,
      now: clock,
      nextPollAt: clock + 300_000,
      months: [
        {
          month: "2026-11",
          archiveUrl: "https://example.test/2026/11",
          status: "ok",
          etag: '"e2"',
          lastModified: null,
          retryAfterMs: null,
          error: null,
          games: [rev2],
        },
      ],
      monthNextPollAt: new Map([["2026-11", clock + 300_000]]),
      indexError: null,
    });
    expect(pollOut.revised).toBe(1);

    // Old revision row must now be explicitly superseded
    const allReviews = await store.listReviewsForGame(rev1.gameId);
    const oldRow = allReviews.find((r) => r.pgnHash === rev1.pgnHash);
    const newRow = allReviews.find((r) => r.pgnHash === rev2.pgnHash);
    expect(oldRow?.phase).toBe("superseded");
    expect(oldRow?.leaseUntil).toBe(0);
    expect(newRow?.phase).toBe("queued");

    const countsBefore = await store.getCounts();
    expect(countsBefore.reviewsSuperseded).toBe(1);

    // Complete rev2
    const engine: EngineService = {
      evaluate: async () => ({ cp: 15, mate: false, pv: [] }),
    };
    const runner = createResumableReviewRunner();
    const res = await runner.runSlice({
      playerId: "nebleroni",
      store,
      engine,
      profile: DEFAULT_ANALYSIS_PROFILE,
      sliceSize: 50,
      leaseMs: 10_000,
      now: () => clock,
      applyToNemesis: async () => ({ commitHash: "hash-rev2" }),
    });
    expect(res.status).toBe("completed");
    expect(res.hasMoreWork).toBe(false);

    // Due-time query MUST return null once rev2 is completed (not wake on superseded rev1)
    expect(await store.getNextPendingReviewDueAt({ profileId })).toBeNull();
    expect(await store.claimReviewSlice({ now: clock + 50_000, leaseMs: 10_000, profileId })).toBeNull();

    await raw.close();
  });

  it("ignores reviews for unsupported profiles or mismatched pgn_hash in due-time query", async () => {
    const raw = createInMemoryRawAccess();
    await migrateBankSchema(raw);
    const store = new BankStore(raw);
    const workerProfileId = DEFAULT_ANALYSIS_PROFILE.profileId;
    const clock = 20_000;

    await store.ensureConfig({
      account: "nebleroni",
      pollIntervalMs: 300_000,
      profileId: workerProfileId,
      autoReview: true,
      now: clock,
    });

    const game = makeRawGame(555002, "1. d4 d5 2. c4 e6");
    await store.commitPollResult({
      provider: "chesscom",
      account: "nebleroni",
      profileId: workerProfileId,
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

    // Complete the worker's profile review
    const runner = createResumableReviewRunner();
    const done = await runner.runSlice({
      playerId: "nebleroni",
      store,
      engine: { evaluate: async () => ({ cp: 0, mate: false, pv: [] }) },
      profile: DEFAULT_ANALYSIS_PROFILE,
      sliceSize: 50,
      leaseMs: 10_000,
      now: () => clock,
      applyToNemesis: async () => ({ commitHash: "hash-ok" }),
    });
    expect(done.status).toBe("completed");

    // Simulate an unclaimable row for a different profile AND an orphaned row with stale pgn_hash
    await raw.execute(
      `INSERT INTO reviews (game_id, pgn_hash, profile_id, phase, cursor, total_steps, lease_until, fence, retry_at, attempts)
       VALUES (?, ?, ?, 'queued', 0, 0, 0, 0, 0, 0)`,
      game.gameId,
      game.pgnHash,
      "unsupported-profile-v99",
    );
    await raw.execute(
      `INSERT INTO reviews (game_id, pgn_hash, profile_id, phase, cursor, total_steps, lease_until, fence, retry_at, attempts)
       VALUES (?, ?, ?, 'queued', 0, 0, 0, 0, 0, 0)`,
      game.gameId,
      "stale-pgn-hash-does-not-match-games-table",
      workerProfileId,
    );

    // Neither row is claimable by the worker -> due-time query MUST return null!
    expect(await store.claimReviewSlice({ now: clock, leaseMs: 10_000, profileId: workerProfileId })).toBeNull();
    expect(await store.getNextPendingReviewDueAt({ profileId: workerProfileId })).toBeNull();

    await raw.close();
  });
});
