import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { RawAccess } from "rivetkit/db";
import { expect, it } from "vitest";
import { migrateBankSchema } from "../../src/actors/bank/schema.ts";
import { BankStore } from "../../src/actors/bank/store.ts";
import { hashPgn } from "../../src/domain/game-identity.ts";
import type { ImportedGame, MomentRecord } from "../../src/domain/types.ts";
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
    });
  } finally {
    await sql.close();
  }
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
