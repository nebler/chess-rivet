import { setImmediate } from "node:timers/promises";
import { createMistakeBankActor } from "../../src/actors/bank/actor.ts";
import { reconcileWorkSchedule } from "../../src/actors/bank/schedule.ts";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { RawAccess } from "rivetkit/db";
import { expect, it } from "vitest";
import { migrateBankSchema } from "../../src/actors/bank/schema.ts";
import type { PracticeCache } from "../../src/actors/bank/practice.ts";
import { BankStore } from "../../src/actors/bank/store.ts";
import { hashPgn } from "../../src/domain/game-identity.ts";
import type { GameInsight, ImportedGame, MomentRecord } from "../../src/domain/types.ts";
import { getImportProgress } from "../../src/progress/import.ts";
import { migratePuzzles, recordResult } from "../../src/puzzles/daily.ts";
import { getPlayerProgress } from "../../src/progress/query.ts";

function openDatabase(): RawAccess {
  const db = new DatabaseSync(":memory:");
  return {
    async execute<TRow extends Record<string, unknown>>(query: string, ...args: unknown[]) {
      return db.prepare(query).all(...args as SQLInputValue[]) as TRow[];
    },
    async transaction(run) {
      db.exec("BEGIN");
      try {
        const result = await run(this);
        db.exec("COMMIT");
        return result;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    async close() {
      db.close();
    },
  };
}

const now = Date.parse("2026-12-02T03:00:00Z");
const profileId = "stockfish";
const settings = { playerId: "owner", profileId, games: 2, weeks: 2, now };

function game(id: string, date: string): ImportedGame {
  const pgn = '[White "owner"]\n[Black "rival"]\n[Result "1-0"]\n\n1. e4 e5 1-0';
  return {
    gameId: `rematch:${id}`, externalId: id, provider: "rematch",
    pgn, pgnHash: hashPgn(pgn), playedAt: Date.parse(date) / 1000, color: "white",
    result: "win", termination: "resigned", rated: false, timeControl: "-",
    timeClass: null, myRating: 1200, opponentRating: 1325, opponent: "rival", opening: "", url: "",
  };
}

function moment(game: ImportedGame, profile: string, props: Partial<MomentRecord>): MomentRecord {
  return {
    gameId: game.gameId, pgnHash: game.pgnHash, profileId: profile,
    momentId: `${game.gameId}:ply:0`, revisionId: `${game.pgnHash}:${profile}`,
    ply: 0, moveNumber: 1, kind: "missed-threat", tags: [], patternKey: "fork",
    beforeWin: 90, afterWin: 50, drop: 40, fen: "fixture", playedUci: "e2e4", playedSan: "e4",
    bestUci: "d2d4", bestSan: "d4",
    evidence: { bestLine: [], punishLine: [], cpBefore: 200, cpAfter: 0,
      mateBefore: null, mateAfter: null, classifierVersion: "test" },
    ...props,
  };
}

async function commit(store: BankStore, game: ImportedGame, profile: string, moments: MomentRecord[]) {
  await store.importGame(game, profile, now);
  await store.enqueueReview(game.gameId, profile);
  const claim = await store.claimReviewSlice({ gameId: game.gameId, profileId: profile, now, leaseMs: 1_000 });
  await expect(store.commitReviewMoments({
    gameId: game.gameId, pgnHash: game.pgnHash, profileId: profile, fence: claim!.review.fence,
    totalSteps: 1, moments, now, leaseUntil: 0,
  })).resolves.toBe(true);
}

it("returns empty progress for a bank without reviews or practice receipts", async () => {
  const sql = openDatabase();
  try {
    await migrateBankSchema(sql);
    expect(await getPlayerProgress(sql, settings)).toEqual({
      playerId: "owner", profileId,
      totals: { gamesReviewed: 0, moments: 0, byKind: { "missed-threat": 0, "thrown-win": 0, blunder: 0 }, byMotif: {} },
      lastGames: { gamesReviewed: 0, moments: 0, byKind: { "missed-threat": 0, "thrown-win": 0, blunder: 0 }, byMotif: {}, limit: 2 },
      weekly: [], practiceByTheme: [],
      ownPractice: { waiting: 0, learning: 0, fixed: 0, nextMomentId: null },
    });
  } finally {
    await sql.close();
  }
});

it("queues current eligible mistakes once, including unpublished drills, and counts retries only once", async () => {
  const sql = openDatabase();
  try {
    await migrateBankSchema(sql);
    const store = new BankStore(sql);
    for (const id of ["1", "2", "3"]) {
      const record = game(id, `2026-11-2${id}T12:00:00Z`);
      const sample = moment(record, profileId, { kind: "blunder", motif: ["fork", "pin"],
        fen: "6k1/5ppp/8/8/8/8/5PPP/4R1K1 " + (id === "1" ? "b" : "w") + " - - 0 23" });
      await commit(store, record, profileId, [{ ...sample, evidence: { ...sample.evidence,
        bestLine: [{ uci: "d2d4", san: "d4", from: "d2", to: "d4", fen: "fixture" }], tacticalLesson: id !== "3" } }]);
    }
    const queue = async () => (await getPlayerProgress(sql, settings)).ownPractice;
    await sql.execute("DELETE FROM drills WHERE moment_id='rematch:1:ply:0'");
    expect(await queue()).toEqual({ waiting: 2, learning: 0, fixed: 0, nextMomentId: "rematch:2:ply:0" });
    await sql.execute("UPDATE drills SET generation=3 WHERE moment_id='rematch:2:ply:0'");
    expect(await queue()).toMatchObject({ waiting: 2, learning: 0, fixed: 0, nextMomentId: "rematch:1:ply:0" });
    await sql.execute("UPDATE drills SET streak=4, generation=4 WHERE moment_id='rematch:2:ply:0'");
    expect(await queue()).toEqual({ waiting: 1, learning: 0, fixed: 1, nextMomentId: "rematch:1:ply:0" });
    await store.importGame({ ...game("1", "2026-11-21T12:00:00Z"), pgnHash: "changed" }, profileId, now);
    expect(await queue()).toEqual({ waiting: 0, learning: 0, fixed: 1, nextMomentId: null });
  } finally { await sql.close(); }
});

it("resumes a cold practice index after a restart without publishing partial counts", async () => {
  const sql = openDatabase();
  try {
    await migrateBankSchema(sql);
    const store = new BankStore(sql);
    for (const id of ["1", "2", "3", "4", "5"]) {
      const record = game(id, `2026-11-2${id}T12:00:00Z`);
      await commit(store, record, profileId, []);
    }
    let snapshot: Awaited<ReturnType<PracticeCache["readCached"]>> = null;
    const disk: PracticeCache = {
      version: "fixture", readCached: async () => snapshot,
      storeCached: async (_, data) => { snapshot = data; },
    };
    const first = await getPlayerProgress(sql, settings, {}, disk);
    expect(first.practicePending).toBe(true);
    expect(first.ownPractice).toBeUndefined();
    expect(first.totals.gamesReviewed).toBe(5);
    expect(Object.keys(snapshot!)).toHaveLength(3);
    const resumed = await getPlayerProgress(sql, settings, {}, disk);
    expect(resumed.practicePending).toBeUndefined();
    expect(resumed.ownPractice).toEqual({ waiting: 0, learning: 0, fixed: 0, nextMomentId: null });
    expect(Object.keys(snapshot!)).toHaveLength(5);
  } finally { await sql.close(); }
});

it("shares spacing across five identical boards, ignoring the halfmove and move counters", async () => {
  const sql = openDatabase();
  try {
    await migrateBankSchema(sql);
    const store = new BankStore(sql);
    for (const id of ["1", "2", "3", "4", "5"]) {
      const record = game(id, `2026-11-2${id}T12:00:00Z`);
      const sample = moment(record, profileId, { kind: "blunder", fen: `6k1/5ppp/8/8/8/8/5PPP/4R1K1 w - - ${id} 2${id}` });
      await commit(store, record, profileId, [{ ...sample, evidence: { ...sample.evidence, tacticalLesson: true,
        bestLine: [{ uci: "d2d4", san: "d4", from: "d2", to: "d4", fen: "fixture" }] } }]);
    }
    const queue = async () => (await getPlayerProgress(sql, settings)).ownPractice;
    expect(await queue()).toEqual({ waiting: 1, learning: 0, fixed: 0, nextMomentId: "rematch:5:ply:0" });
    await sql.execute("UPDATE drills SET generation=4, streak=4 WHERE moment_id='rematch:1:ply:0'");
    expect(await queue()).toEqual({ waiting: 0, learning: 0, fixed: 1, nextMomentId: null });
    await sql.execute("UPDATE drills SET generation=1, due_at=? WHERE moment_id='rematch:3:ply:0'", now + 1);
    expect(await queue()).toMatchObject({ waiting: 0, learning: 1, fixed: 0, nextMomentId: null });
  } finally { await sql.close(); }
});

it("aggregates current reviews by UTC week and last games and counts finalized attempts once per theme", async () => {
  const sql = openDatabase();
  try {
    await migrateBankSchema(sql);
    await migrateBankSchema(sql);
    const store = new BankStore(sql);
    const old = game("old", "2026-11-18T12:00:00Z");
    const sunday = game("tagged", "2026-11-29T23:59:59Z");
    const monday = game("clean-game", "2026-11-30T00:00:00Z");
    const revised = game("revised", "2026-12-01T10:00:00Z");
    const legacy = moment(old, profileId, { kind: "mistake" });
    const tagged = moment(sunday, profileId, { motif: ["fork", "pin", "fork"], side: "defend", phase: "middlegame" });

    await commit(store, old, profileId, [legacy]);
    await commit(store, sunday, profileId, [tagged]);
    await commit(store, monday, profileId, []);
    await commit(store, monday, "other-profile", [moment(monday, "other-profile", { motif: ["skewer"] })]);
    await commit(store, revised, profileId, [moment(revised, profileId, { motif: ["hangingPiece"] })]);
    await store.importGame({ ...revised, pgnHash: hashPgn(revised.pgn + " {correction}") }, profileId, now);
    expect(await store.getMomentsForReview(sunday.gameId, sunday.pgnHash, profileId)).toEqual([tagged]);
    expect(await store.getMomentsForReview(old.gameId, old.pgnHash, profileId)).toEqual([legacy]);

    for (const [id, source] of [["legacy", legacy], ["tagged", tagged]] as const) {
      await sql.execute(`INSERT INTO drill_assignments (id, moment_id, revision_id, generation, position, expires_at)
        VALUES (?, ?, ?, 0, '{}', 0)`, id, source.momentId, source.revisionId);
      await sql.execute(`INSERT INTO drill_attempts (id, assignment_id, payload, receipt, committed_at)
        VALUES (?, ?, '{}', ?, 0)`, id, id,
        JSON.stringify({ status: "graded", movePassed: true, squarePassed: id === "tagged" ? false : null }));
    }
    await sql.execute("DROP TABLE IF EXISTS puzzle_results");
    const before = await getPlayerProgress(sql, settings);
    expect(before.practiceByTheme).toEqual([
      { theme: "fork", attempts: 1, clean: 0 },
      { theme: "pin", attempts: 1, clean: 0 },
      { theme: "untagged", attempts: 1, clean: 1 },
    ]);
    await sql.execute(`CREATE TABLE IF NOT EXISTS puzzle_results (
      attempt_id TEXT, theme TEXT, clean INTEGER, committed_at INTEGER, profile_id TEXT, PRIMARY KEY (attempt_id, theme)
    )`);
    await sql.execute(`INSERT INTO puzzle_results (attempt_id, theme, clean, committed_at, profile_id)
      VALUES ('tagged', 'fork', 0, 0, ?), ('catalog', 'fork', 1, 0, ?)`, profileId, profileId);
    const result = await getPlayerProgress(sql, settings);
    expect(result.totals).toEqual({
      gamesReviewed: 3, moments: 2, byKind: { "missed-threat": 1, "thrown-win": 0, blunder: 0, mistake: 1 },
      byMotif: { fork: 1, pin: 1 },
    });
    expect(result.lastGames).toMatchObject({ limit: 2, gamesReviewed: 2, moments: 1, byMotif: { fork: 1, pin: 1 } });
    expect(result.weekly.map(({ weekStart, gamesReviewed, moments }) => [weekStart, gamesReviewed, moments]))
      .toEqual([["2026-11-23", 1, 1], ["2026-11-30", 1, 0]]);
    expect(result.practiceByTheme).toEqual([
      { theme: "fork", attempts: 2, clean: 1 },
      { theme: "untagged", attempts: 1, clean: 1 },
    ]);
  } finally {
    await sql.close();
  }
});

it("keeps a zero-moment review in progress after publication permanently fails", async () => {
  const sql = openDatabase();
  try {
    await migrateBankSchema(sql);
    const store = new BankStore(sql);
    const clean = game("publication-failed", "2026-12-01T10:00:00Z");
    await commit(store, clean, profileId, []);
    const review = (await store.getReviewForGame(clean.gameId, profileId))!;
    await store.failOrRetryReview({
      ...review, error: "publication failed", now, maxAttempts: 1, retryDelayMs: 1_000,
    });
    expect((await store.getReviewForGame(clean.gameId, profileId))?.phase).toBe("failed");
    expect((await getPlayerProgress(sql, settings)).totals).toMatchObject({ gamesReviewed: 1, moments: 0 });

    // Simulate a pre-migration failed publication with only the timeline row.
    await sql.execute("UPDATE reviews SET review_committed_at = NULL");
    await migrateBankSchema(sql);
    expect((await getPlayerProgress(sql, settings)).totals).toMatchObject({ gamesReviewed: 1, moments: 0 });
  } finally {
    await sql.close();
  }
});

it("counts the completed scan positions and skips rule confirmation keys", async () => {
  const sql = openDatabase();
  try {
    await migrateBankSchema(sql);
    const target = game("reviewed", "2026-12-01T10:00:00Z");
    for (const [step, profile] of [
      ["ply:0", profileId], ["ply:1", profileId], ["rules:2:ply:0", profileId], ["ply:0", "other"],
    ] as const) {
      await sql.execute(`INSERT INTO evaluations (game_id, pgn_hash, profile_id, step_key,
        fen, cp, mate, pv, evaluated_at) VALUES (?, ?, ?, ?, 'fixture', 0, 0, '[]', 0)`,
        target.gameId, target.pgnHash, profile, step);
    }
    const store = new BankStore(sql);
    expect(await store.countScanEvaluations(target.gameId, target.pgnHash, profileId)).toBe(2);
  } finally {
    await sql.close();
  }
});

it("publishes fenced insights and counts a zero-moment game before its Grove commit", async () => {
  const sql = openDatabase();
  try {
    await migrateBankSchema(sql);
    const store = new BankStore(sql);
    const source = { ...game("clean", "2026-11-18T12:00:00Z"), gameId: "chesscom:live/clean",
      provider: "chesscom" as const };
    const progress = { playerId: "owner", profileId, archivesFound: 2, discoveryStarted: true, indexFailure: null, backfillPending: false, autoReview: true };
    const insights: GameInsight[] = [{ kind: "game-summary", explanation: "You finished the attack.", ply: 0 }];
    await store.importGame(source, profileId, now);
    const claim = await store.claimReviewSlice({ profileId, now, leaseMs: 1_000 });
    const write = {
      gameId: source.gameId, pgnHash: source.pgnHash, profileId, totalSteps: 2,
      moments: [], insights, now, leaseUntil: 0,
    };
    expect(await store.commitReviewMoments({ ...write, fence: claim!.review.fence - 1 })).toBe(false);
    expect(await store.getReviewInsights(source.gameId, source.pgnHash, profileId)).toEqual([]);
    expect(await store.commitReviewMoments({ ...write, fence: claim!.review.fence })).toBe(true);
    expect(await store.commitReviewMoments({ ...write, insights: [], fence: claim!.review.fence })).toBe(false);
    expect(await new BankStore(sql).getReviewInsights(source.gameId, source.pgnHash, profileId)).toEqual(insights);
    expect(await getImportProgress(sql, progress)).toMatchObject({
      gamesFound: 1, gamesReviewed: 1, gamesFailed: 0, etaSeconds: 0,
    });
    expect(await getImportProgress(sql, { ...progress, backfillPending: true })).toMatchObject({ etaSeconds: null });
  } finally {
    await sql.close();
  }
});

it("reserves two scan slots and assigns the backfill tier past the fifty newest Chess.com games", async () => {
  const sql = openDatabase();
  try {
    await migrateBankSchema(sql);
    const store = new BankStore(sql, 2);
    for (let i = 0; i < 51; i++) {
      const source = game(String(i), "2026-11-18T12:00:00Z");
      await store.importGame({ ...source, gameId: `chesscom:live/${i}`, playedAt: source.playedAt + i,
        provider: "chesscom" }, profileId, now);
    }
    const options = { now, profileId, leaseMs: 1_000 };
    const latest = await store.claimReviewSlice(options);
    const oldest = await store.claimReviewSlice({ ...options, gameId: "chesscom:live/0" });
    expect(latest).toMatchObject({ game: { gameId: "chesscom:live/50" }, backfill: false });
    expect(oldest).toMatchObject({ game: { gameId: "chesscom:live/0" }, backfill: true });
    expect(await store.claimReviewSlice(options)).toBeNull();
    expect(await store.getNextPendingReviewDueAt({ profileId })).toBe(now + 1_000);
    await store.releaseLease(oldest!.review);
    expect(await store.getNextPendingReviewDueAt({ profileId })).toBe(0);
    expect((await store.claimReviewSlice(options))?.review.gameId).toBe("chesscom:live/0");
  } finally {
    await sql.close();
  }
});

it("advances the first import deadline once and preserves a leased or completed poll", async () => {
  const sql = openDatabase();
  try {
    await migrateBankSchema(sql);
    const store = new BankStore(sql);
    await store.ensureConfig({ account: "owner", profileId, pollIntervalMs: 60_000, now, autoReview: true });
    await store.startImport(now);
    const queued = await store.getConfig();
    expect(queued?.nextPollAt).toBe(now);
    await store.startImport(now + 1);
    expect(await store.getConfig()).toEqual(queued);

    const claimed = await store.claimPoll({ now, leaseMs: 30_000, force: true });
    expect(claimed.status).toBe("claimed");
    const running = await store.getConfig();
    await store.startImport(now + 1);
    expect(await store.getConfig()).toEqual(running);

    await store.commitPollResult({
      account: "owner", provider: "chesscom", profileId, now, nextPollAt: now + 60_000, months: [],
      monthNextPollAt: new Map(), indexError: null, archiveMonths: 0, backfillPending: false,
    });
    const completed = await store.getConfig();
    expect(completed).toMatchObject({ archiveMonths: 0, backfillPending: false, nextPollAt: now + 60_000 });
    await store.startImport(now + 1);
    expect(await store.getConfig()).toEqual(completed);
  } finally {
    await sql.close();
  }
});

it("looks for new games at once when a player comes back, not on every visit", async () => {
  const sql = openDatabase();
  try {
    await migrateBankSchema(sql);
    const store = new BankStore(sql);
    await store.ensureConfig({ account: "owner", profileId, pollIntervalMs: 60_000, now, autoReview: true });
    const commit = (nextPollAt: number | null) => store.commitPollResult({
      account: "owner", provider: "chesscom", profileId, now, nextPollAt, months: [],
      monthNextPollAt: new Map(), indexError: null, archiveMonths: 0, backfillPending: false,
    });
    await commit(now + 60_000);
    expect(await store.markUsed(now + 1)).toBe(false);
    for (const later of [now + 6 * 3_600_000, null]) {
      await commit(later);
      expect(await store.markUsed(now + 2)).toBe(true);
      expect(await store.getConfig()).toMatchObject({ nextPollAt: now + 2, usedAt: now + 2 });
    }
  } finally {
    await sql.close();
  }
});

it("distinguishes import discovery, retry, and a successfully empty archive", async () => {
  const sql = openDatabase();
  try {
    await migrateBankSchema(sql);
    const store = new BankStore(sql);
    await store.ensureConfig({ account: "owner", profileId, pollIntervalMs: 60_000, now, autoReview: true });
    const read = async () => {
      const cfg = (await new BankStore(sql).getConfig())!;
      return getImportProgress(sql, {
        playerId: "owner", profileId, archivesFound: cfg.archiveMonths,
        discoveryStarted: cfg.discoveryStarted, backfillPending: cfg.backfillPending,
        autoReview: cfg.autoReview,
        indexFailure: cfg.indexLastError ? { message: cfg.indexLastError, retryAt: cfg.nextPollAt } : null,
      });
    };
    expect(await read()).toMatchObject({ discoveryStatus: "not_started", archivesFound: null, etaSeconds: null });
    await store.startImport(now);
    expect(await read()).toMatchObject({ discoveryStatus: "discovering", archivesFound: null });
    const poll = {
      account: "owner", provider: "chesscom", profileId, now, nextPollAt: now + 60_000,
      months: [], monthNextPollAt: new Map(),
    } as const;
    await store.commitPollResult({ ...poll, indexError: "Temporarily unavailable", indexStatus: "error" });
    expect(await read()).toMatchObject({
      discoveryStatus: "index_error", indexFailure: { message: "Temporarily unavailable", retryAt: now + 60_000 },
      gamesFound: 0, etaSeconds: null,
    });
    await store.commitPollResult({ ...poll, indexError: null, archiveMonths: 2, backfillPending: true });
    expect(await read()).toMatchObject({ discoveryStatus: "discovering", indexFailure: null, gamesFound: 0 });
    await store.commitPollResult({ ...poll, indexError: null, archiveMonths: 0, backfillPending: false });
    expect(await read()).toMatchObject({ discoveryStatus: "empty", archivesFound: 0, gamesFound: 0, etaSeconds: 0 });
  } finally {
    await sql.close();
  }
});

it("filters rated and rematch games before applying pagination", async () => {
  const sql = openDatabase();
  try {
    await migrateBankSchema(sql);
    const store = new BankStore(sql);
    const rapid = { ...game("rapid", "2026-11-18T12:00:00Z"), gameId: "chesscom:live/rapid",
      provider: "chesscom", rated: true, timeClass: "rapid" } as const;
    const rematch = game("rematch", "2026-11-18T13:00:00Z");
    await store.importGame(rapid, profileId, now);
    await store.importGame(rematch, profileId, now);
    for (let i = 0; i < 60; i++) {
      await store.importGame({ ...rapid, gameId: `chesscom:live/${i}`, externalId: String(i),
        timeClass: "blitz", playedAt: rematch.playedAt + i + 1 }, profileId, now);
    }
    const ids = async (selection?: Parameters<BankStore["listGames"]>[0]) =>
      (await store.listGames({ limit: 1, ...selection })).map((row) => row.gameId);
    expect(await ids()).toEqual(["chesscom:live/59"]);
    expect(await ids({ selection: "rated", offset: 1 })).toEqual(["chesscom:live/58"]);
    expect(await ids({ selection: "rated-rapid" })).toEqual([rapid.gameId]);
    expect(await ids({ selection: "rematch" })).toEqual([rematch.gameId]);
    expect(await ids({ selection: "rematch", offset: 1 })).toEqual([]);
  } finally {
    await sql.close();
  }
});

it("preserves the import's work alarm when processWork waits for the schedule queue", async () => {
  const sql = openDatabase();
  const importCommitted = Promise.withResolvers<void>();
  const processPaused = Promise.withResolvers<void>();
  const alarms = new Map<string, { id: string; runAt: number; action: string; args: unknown[] }>();
  let nextAlarmId = 0;
  const schedule = {
    async list() { return [...alarms.values()]; },
    async at(runAt: number, action: string, ...args: unknown[]) {
      const id = String(++nextAlarmId);
      alarms.set(id, { id, runAt, action, args });
      return id;
    },
    async cancel(id: string) { alarms.delete(id); },
  };
  const definition = createMistakeBankActor({
    now: () => now,
    profile: { profileId, profileVersion: "1" },
    engine: { evaluate: async () => { throw new Error("Unexpected engine request"); } },
    reviewRunner: { runSlice: async () => ({ status: "idle", hasMoreWork: false }) },
    onAfterSqliteCommitBeforeSchedule: ({ operation }) => {
      if (operation === "processWork") {
        vars.scheduleQueue = importCommitted.promise;
        processPaused.resolve();
      }
    },
  });
  const processWork = definition.config.actions!.processWork;
  const vars: Parameters<typeof processWork>[0]["vars"] = {
    store: null, scanSlots: 1, scheduleQueue: Promise.resolve(), inFlightPoll: null,
  };
  const ctx = { db: sql, key: ["owner"], schedule, vars } as unknown as Parameters<typeof processWork>[0];
  try {
    await migrateBankSchema(sql);
    const store = new BankStore(sql);
    const work = processWork(ctx);
    try {
      await processPaused.promise;
      // Let processWork reach the held schedule queue before the import commits.
      await setImmediate();
      const source = { ...game("concurrent-import", "2026-11-18T12:00:00Z"),
        gameId: "chesscom:live/concurrent-import", provider: "chesscom" as const };
      await store.commitPollResult({
        account: "owner", provider: "chesscom", profileId, now, nextPollAt: now + 60_000,
        indexError: null, monthNextPollAt: new Map(),
        months: [{ month: "2026-11", archiveUrl: "", status: "ok", games: [source],
          etag: null, lastModified: null, retryAfterMs: null, error: null }],
      });
      const dueAt = await store.getNextPendingReviewDueAt({ profileId });
      expect(dueAt).toBe(0);
      await reconcileWorkSchedule(ctx.schedule, { dueAt, now });
    } finally {
      importCommitted.resolve();
    }
    await expect(work).resolves.toMatchObject({ hasMoreWork: true });
    expect([...alarms.values()]).toMatchObject([{ action: "processWork", runAt: now + 50 }]);
  } finally {
    await sql.close();
  }
});

it("goes back to sleep after a timed check only when nobody uses the bank", async () => {
  const sql = openDatabase();
  const definition = createMistakeBankActor({
    now: () => now,
    profile: { profileId, profileVersion: "1" },
    importer: { poll: async () => ({ indexStatus: "ok", indexError: null, rateLimited: false, retryAfterMs: null, months: [] }) } as never,
  });
  const pollArchives = definition.config.actions!.pollArchives;
  let sleeps = 0;
  const vars = { store: null, scanSlots: 1, scheduleQueue: Promise.resolve(), inFlightPoll: null, usedAt: 0 };
  const schedule = { list: async () => [], at: async () => "1", cancel: async () => {} };
  const ctx = { db: sql, key: ["owner"], schedule, vars, conns: new Map(), sleep: () => { sleeps++; } };
  // The timer passes the generation it was set for; a page does not.
  const check = async (timed: boolean) => {
    const { pollGeneration } = await new BankStore(sql).ensureConfig({ account: "owner", pollIntervalMs: 1, profileId, autoReview: false, now });
    await pollArchives(ctx as unknown as Parameters<typeof pollArchives>[0], timed ? { generation: pollGeneration } : { force: true });
    return sleeps;
  };
  try {
    await migrateBankSchema(sql);
    expect(await check(false)).toBe(0);
    ctx.conns.set("a", {});
    expect(await check(true)).toBe(0);
    ctx.conns.clear();
    vars.usedAt = Date.now();
    expect(await check(true)).toBe(0);
    vars.usedAt = 0;
    expect(await check(true)).toBe(1);
  } finally {
    await sql.close();
  }
});

it("uses index order to claim the newest game and find the next review deadline", async () => {
  const sql = openDatabase();
  try {
    await migrateBankSchema(sql);
    const store = new BankStore(sql);
    const old = game("queued-old", "2026-11-18T12:00:00Z");
    const recent = game("queued-recent", "2026-12-01T10:00:00Z");
    await store.importGame(recent, profileId, now);
    await store.importGame(old, profileId, now);
    const execute = sql.execute.bind(sql);
    const plans: string[] = [];
    sql.execute = async (query, ...args) => {
      if (query.includes("idx_review_claim") || query.includes("idx_review_due_at")) {
        const plan = await execute<{ detail: string }>(`EXPLAIN QUERY PLAN ${query}`, ...args);
        plans.push(...plan.map(({ detail }) => detail));
      }
      return execute(query, ...args);
    };

    const claim = await store.claimReviewSlice({ profileId, now, leaseMs: 1_000 });
    expect(claim?.game.gameId).toBe(recent.gameId);
    expect(await store.getNextPendingReviewDueAt({ profileId })).toBe(now + 1_000);
    expect(plans.some((line) => line.includes("SEARCH") && line.includes("idx_review_claim"))).toBe(true);
    expect(plans.some((line) => line.includes("SEARCH") && line.includes("idx_review_due_at"))).toBe(true);
    expect(plans.some((line) => line.includes("USE TEMP B-TREE"))).toBe(false);
  } finally {
    await sql.close();
  }
});

it("compares adjacent windows in one rated time class and targets eligible positions only", async () => {
  const sql = openDatabase();
  try {
    await migrateBankSchema(sql);
    const store = new BankStore(sql);
    for (const [i, type] of ["rapid", "rapid", "blitz", "rematch", "unrated"].entries()) {
      const fixture = game(String(i), `2026-11-${20 + i}T12:00:00Z`);
      const record: ImportedGame = type === "rematch" ? fixture : { ...fixture,
        provider: "chesscom", rated: type !== "unrated", timeClass: type === "blitz" ? "blitz" : "rapid" };
      const sample = moment(record, profileId, { kind: "blunder", motif: ["fork"], fen: `6k1/5ppp/8/8/8/${i + 1}P${6 - i}/5PPP/4R1K1 w - - 0 23` });
      await commit(store, record, profileId, i === 0 ? [] : [{ ...sample, evidence: { ...sample.evidence,
        bestLine: [{ uci: "d2d4", san: "d4", from: "d2", to: "d4", fen: "fixture" }], tacticalLesson: true } }]);
    }
    const result = await getPlayerProgress(sql, { ...settings, selection: "rapid", games: 1 });
    expect(result.totals.gamesReviewed).toBe(2);
    expect(result.lastGames).toMatchObject({ gamesReviewed: 1, moments: 1 });
    expect(result.previous).toMatchObject({ gamesReviewed: 1, moments: 0 });
    expect(result.practiceTargets).toEqual({ fork: "rematch:1:ply:0" });
    // Once it is solved, the button on Progress does not send the player back to it the same day.
    await sql.execute("UPDATE drills SET generation=1, streak=2, due_at=? WHERE moment_id='rematch:1:ply:0'", now);
    expect((await getPlayerProgress(sql, { ...settings, selection: "rapid" })).practiceTargets).toEqual({});
    expect((await getPlayerProgress(sql, { ...settings, selection: "rematch" })).totals.gamesReviewed).toBe(1);
  } finally { await sql.close(); }
});

it("pairs rated games by play time around first practice, counting a theme once per game", async () => {
  const sql = openDatabase();
  try {
    await migrateBankSchema(sql);
    await migratePuzzles(sql);
    const store = new BankStore(sql);
    await recordResult(sql, "other", ["fork"], true, now - 90000, "other");
    await recordResult(sql, "first", ["fork", "advantage"], false, now + 250, profileId);
    await recordResult(sql, "next", ["fork"], true, now + 50000, profileId);
    const input = { ...settings, selection: "blitz" as const };
    for (const i of [-5, -4, -3, -2, -1, 0, 1, 2, 3, 4]) {
      const record: ImportedGame = { ...game(String(i), new Date(now + i * 1000).toISOString()),
        provider: "chesscom", rated: i !== -2, timeClass: i === 1 ? "rapid" : "blitz" };
      if (i === -1) {
        await store.importGame(record, profileId, now);
        continue;
      }
      const sample = moment(record, profileId, { motif: ["fork", "pin"] });
      await commit(store, record, profileId, [-4, 2, 3].includes(i) ? [] :
        [sample, { ...sample, momentId: record.gameId + ":ply:2", ply: 2 }]);
    }
    expect((await getPlayerProgress(sql, input)).recurrence).toEqual([{
      theme: "fork", startedAt: now + 250, gamesPerSide: 2, availableBefore: 3, availableAfter: 3,
      beforeAffected: 1, afterAffected: 0,
    }]);
    expect((await getPlayerProgress(sql, { ...input, games: 10 })).recurrence?.[0])
      .toMatchObject({ gamesPerSide: 3, beforeAffected: 2, afterAffected: 1 });
    expect((await getPlayerProgress(sql, { ...input, selection: "rapid" })).recurrence?.[0])
      .toMatchObject({ gamesPerSide: 0, availableBefore: 0, availableAfter: 1, afterAffected: 0 });
    expect((await getPlayerProgress(sql, { ...input, selection: "rematch" })).recurrence).toBeUndefined();
  } finally { await sql.close(); }
});

it("keeps first and latest coach results per lesson even when retries arrive out of order", async () => {
  const db = openDatabase();
  try {
    await migrateBankSchema(db);
    const results = createMistakeBankActor().config.actions!.coachResults;
    const ctx = { db } as unknown as Parameters<typeof results>[0];
    const first = { id: "entry", plan: true, move: false, finish: null, hint: true, revealed: false, seconds: 4, at: now };
    const retry = { ...first, move: true, hint: false, at: now + 1 };
    expect(await results(ctx)).toEqual([]);
    await results(ctx, retry);
    await results(ctx, first);
    await migrateBankSchema(db);
    expect(await results(ctx)).toEqual([first, retry]);
    expect(await results(ctx, { ...first, id: "counter" })).toHaveLength(3);
  } finally { await db.close(); }
});

it("uses a later graded session when the first one limits the Blitz baseline to three games", async () => {
  const sql = openDatabase();
  try {
    await migrateBankSchema(sql);
    const store = new BankStore(sql);
    await recordResult(sql, "early", ["hangingPiece"], false, now - 7_000, profileId);
    await recordResult(sql, "later", ["hangingPiece"], true, now, profileId);
    for (let i = -10; i <= 10; i++) {
      if (!i) continue;
      const row = game(String(i), new Date(now + i * 1000).toISOString());
      await commit(store, { ...row, provider: "chesscom", rated: true, timeClass: "blitz" }, profileId, []);
    }
    const progress = await getPlayerProgress(sql, { ...settings, selection: "blitz", games: 10 });
    expect(progress.recurrence?.[0]).toMatchObject({ gamesPerSide: 10, startedAt: now });
  } finally { await sql.close(); }
});
