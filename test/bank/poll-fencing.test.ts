import { DatabaseSync } from "node:sqlite";
import type { RawAccess } from "rivetkit/db";
import { describe, expect, it } from "vitest";
import { migrateBankSchema } from "../../src/actors/bank/schema.ts";
import { BankStore } from "../../src/actors/bank/store.ts";
import { DEFAULT_ANALYSIS_PROFILE } from "../../src/domain/types.ts";
import { parseChessComGame } from "../../src/import/chesscom.ts";

function createInMemoryRawAccess(): RawAccess {
  const db = new DatabaseSync(":memory:");
  let txDepth = 0;

  const execute: RawAccess["execute"] = async <
    TRow extends Record<string, unknown> = Record<string, unknown>,
  >(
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

function makeGame(id: number, account = "nebleroni") {
  return parseChessComGame(account, {
    url: `https://www.chess.com/game/live/${id}`,
    pgn: `[White "${account}"]\n[Black "opp${id}"]\n[Result "1-0"]\n\n1. e4 e5 2. Nf3 Nc6 1-0`,
    end_time: 1732900000 + id,
    time_control: "600",
    time_class: "rapid",
    rules: "chess",
    white: { username: account, rating: 1500, result: "win" },
    black: { username: `opp${id}`, rating: 1490, result: "resigned" },
  })!;
}

describe("P1-3 poll fencing & P2 chunked imports", () => {
  it("P1-3: claims poll lease before fetch and rejects stale pollFence or changed configGeneration on publish", async () => {
    const raw = createInMemoryRawAccess();
    await migrateBankSchema(raw);
    const store = new BankStore(raw);
    const profileId = DEFAULT_ANALYSIS_PROFILE.profileId;

    let clock = 100_000;
    await store.ensureConfig({
      account: "nebleroni",
      pollIntervalMs: 300_000,
      profileId,
      autoReview: true,
      now: clock,
    });

    // 1. Worker A claims poll lease in SQLite before fetching.
    const claimA = await store.claimPoll({ now: clock, leaseMs: 5_000, force: true });
    expect(claimA.status).toBe("claimed");
    if (claimA.status !== "claimed") throw new Error("expected claimed");
    expect(claimA.pollFence).toBe(1);

    // 2. Concurrent Worker B while lease is active sees already_in_flight.
    const blockedB = await store.claimPoll({ now: clock + 1_000, leaseMs: 5_000, force: true });
    expect(blockedB.status).toBe("already_in_flight");

    // 3. Lease expires -> Worker B claims pollFence=2.
    clock += 6_000;
    const claimB = await store.claimPoll({ now: clock, leaseMs: 5_000, force: true });
    expect(claimB.status).toBe("claimed");
    if (claimB.status !== "claimed") throw new Error("expected claimed");
    expect(claimB.pollFence).toBe(2);

    // 4. Stale Worker A tries to commit with pollFence=1 -> MUST be fenced out!
    const staleCommit = await store.commitPollResult({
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
          etag: '"stale-etag"',
          lastModified: null,
          retryAfterMs: null,
          error: null,
          games: [makeGame(101)],
        },
      ],
      monthNextPollAt: new Map([["2026-11", clock + 300_000]]),
      indexError: null,
      pollFence: claimA.pollFence,
      expectedConfigGeneration: claimA.configGeneration,
    });
    expect(staleCommit.staleFence).toBe(true);
    expect(staleCommit.imported).toBe(0);
    expect((await store.getCounts()).games).toBe(0);
    expect((await store.listImports())).toHaveLength(0);

    // 5. Config changes (account changes) mid-fetch -> bumps configGeneration, fencing out Worker B!
    await store.updateConfig({ account: "otherplayer", now: clock + 100 });
    const configStaleCommit = await store.commitPollResult({
      provider: "chesscom",
      account: "nebleroni",
      profileId,
      now: clock + 200,
      nextPollAt: clock + 300_200,
      months: [
        {
          month: "2026-11",
          archiveUrl: "https://example.test/2026/11",
          status: "ok",
          etag: '"old-account-etag"',
          lastModified: null,
          retryAfterMs: null,
          error: null,
          games: [makeGame(102)],
        },
      ],
      monthNextPollAt: new Map([["2026-11", clock + 300_200]]),
      indexError: null,
      pollFence: claimB.pollFence,
      expectedConfigGeneration: claimB.configGeneration,
    });
    expect(configStaleCommit.staleFence).toBe(true);
    expect((await store.getCounts()).games).toBe(0);

    // 6. Fresh claim under new configGeneration commits cleanly.
    const claimC = await store.claimPoll({ now: clock + 300, leaseMs: 5_000, force: true });
    expect(claimC.status).toBe("claimed");
    if (claimC.status !== "claimed") throw new Error("expected claimed");
    const okCommit = await store.commitPollResult({
      provider: "chesscom",
      account: "otherplayer",
      profileId,
      now: clock + 400,
      nextPollAt: clock + 300_400,
      months: [
        {
          month: "2026-11",
          archiveUrl: "https://example.test/2026/11",
          status: "ok",
          etag: '"new-account-etag"',
          lastModified: null,
          retryAfterMs: null,
          error: null,
          games: [makeGame(103, "otherplayer")],
        },
      ],
      monthNextPollAt: new Map([["2026-11", clock + 300_400]]),
      indexError: null,
      pollFence: claimC.pollFence,
      expectedConfigGeneration: claimC.configGeneration,
    });
    expect(okCommit.staleFence).toBe(false);
    expect(okCommit.imported).toBe(1);
    expect((await store.getCounts()).games).toBe(1);
    const validators = await store.getMonthValidators("chesscom", "otherplayer");
    expect(validators.get("2026-11")?.etag).toBe('"new-account-etag"');

    await raw.close();
  });

  it("P2: chunks large archive imports and advances validator ONLY after all chunks are durable", async () => {
    const raw = createInMemoryRawAccess();
    await migrateBankSchema(raw);
    const store = new BankStore(raw);
    const profileId = DEFAULT_ANALYSIS_PROFILE.profileId;
    const clock = 200_000;

    await store.ensureConfig({
      account: "nebleroni",
      pollIntervalMs: 300_000,
      profileId,
      autoReview: true,
      now: clock,
    });

    const fiveGames = [
      makeGame(201),
      makeGame(202),
      makeGame(203),
      makeGame(204),
      makeGame(205),
    ];

    // First attempt crashes after chunk 0 (first 2 games committed, chunks 1 & 2 never committed).
    const claim1 = await store.claimPoll({ now: clock, leaseMs: 5_000, force: true });
    expect(claim1.status).toBe("claimed");
    if (claim1.status !== "claimed") throw new Error("expected claimed");

    const observedChunks: number[] = [];
    await expect(
      store.commitPollResult({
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
            etag: '"etag-5-games"',
            lastModified: null,
            retryAfterMs: null,
            error: null,
            games: fiveGames,
          },
        ],
        monthNextPollAt: new Map([["2026-11", clock + 300_000]]),
        indexError: null,
        pollFence: claim1.pollFence,
        expectedConfigGeneration: claim1.configGeneration,
        chunkSize: 2,
        onAfterImportChunk: ({ chunkIndex }) => {
          observedChunks.push(chunkIndex);
          if (chunkIndex === 0) {
            throw new Error("Simulated crash after chunk 0");
          }
        },
      }),
    ).rejects.toThrow(/Simulated crash after chunk 0/);

    await store.releasePollClaim(claim1.pollFence);

    // Chunk 0's 2 games are durable, BUT the month validator MUST NOT have advanced!
    expect(observedChunks).toEqual([0]);
    expect((await store.getCounts()).games).toBe(2);
    const validatorsAfterCrash = await store.getMonthValidators("chesscom", "nebleroni");
    expect(validatorsAfterCrash.get("2026-11")).toBeUndefined();

    // Retry completes all 3 chunks cleanly: first 2 games deduplicated, remaining 3 inserted,
    // and validator advances ONLY now that all chunks are durable.
    const claim2 = await store.claimPoll({ now: clock + 1_000, leaseMs: 5_000, force: true });
    expect(claim2.status).toBe("claimed");
    if (claim2.status !== "claimed") throw new Error("expected claimed");

    const retryOut = await store.commitPollResult({
      provider: "chesscom",
      account: "nebleroni",
      profileId,
      now: clock + 1_000,
      nextPollAt: clock + 301_000,
      months: [
        {
          month: "2026-11",
          archiveUrl: "https://example.test/2026/11",
          status: "ok",
          etag: '"etag-5-games"',
          lastModified: null,
          retryAfterMs: null,
          error: null,
          games: fiveGames,
        },
      ],
      monthNextPollAt: new Map([["2026-11", clock + 301_000]]),
      indexError: null,
      pollFence: claim2.pollFence,
      expectedConfigGeneration: claim2.configGeneration,
      chunkSize: 2,
    });

    expect(retryOut.staleFence).toBe(false);
    expect(retryOut.chunksCommitted).toBe(3);
    expect(retryOut.imported).toBe(3);
    expect(retryOut.skipped).toBe(2);
    expect(retryOut.totalGames).toBe(5);
    const validatorsAfterComplete = await store.getMonthValidators("chesscom", "nebleroni");
    expect(validatorsAfterComplete.get("2026-11")?.etag).toBe('"etag-5-games"');

    await raw.close();
  });
});
