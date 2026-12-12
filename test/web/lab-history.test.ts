import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { Chess } from "chess.js";
import type { RawAccess } from "rivetkit/db";
import { expect, it } from "vitest";
import { migrateBankSchema } from "../../src/actors/bank/schema.ts";
import { kingPracticeSource, type KingGame } from "../../src/actors/bank/king-practice.ts";
import { startHttpServer } from "../../src/server/http.ts";
import { kingHistory } from "../../src/server/king-practice.ts";

const second = Date.parse("2026-03-01T12:00:00Z") / 1000;
const fen = "6k1/5ppp/8/8/8/8/5PPP/R3R1K1 w - - 0 1";
const lesson = {
  color: "white", gameId: "lesson", playedAt: second - 100, opponent: "rival",
  fen, mate: "a1a8", played: "a1a2", ply: 0,
} as const;

function game(id: string, offset: number, moves: string, start = "12:00:01"): KingGame {
  const utc = start ? `[UTCDate "2026.03.01"]\n[UTCTime "${start}"]\n` : "";
  const pgn = `${utc}[SetUp "1"]\n[FEN "${fen}"]\n\n${moves}`;
  return { gameId: id, color: "white", opponent: "rival", playedAt: second + offset, pgn };
}

it("pairs games including no chances, counts any mate and stops at the owner's first chance", async () => {
  const before = [
    game("miss", -1, "1. Ra2 Kf8 2. Ra8# 1-0", ""),
    game("opponent", -2, "1. Re8# 1-0", ""),
    game("unpaired", -3, "1. Ra8# 1-0", ""),
  ];
  before[1]!.color = "black";
  const after = [
    game("missing", 1, "1. Ra8# 1-0", ""),
    game("spanning", 2, "1. Ra8# 1-0", "11:59:59"),
    game("boundary", 3, "1. Ra8# 1-0", "12:00:00"),
    game("future", 4, "1. Ra8# 1-0", "12:00:05"),
    game("bad", 5, "1. Qc6"),
    game("won", 6, "1. Re8# 1-0"),
    { ...game("black", 7, ""), color: "black" as const,
      pgn: '[UTCDate "2026.03.01"]\n[UTCTime "12:00:01"]\n\n1. f3 e5 2. g4 Qh4# 0-1' },
  ];
  const result = await kingHistory({ lesson, second, before, after });
  expect(result).toMatchObject({
    reviewed: 2, before: { chances: 1, converted: 0 }, after: { chances: 2, converted: 2 },
    later: [{ gameId: "won", played: "e1e8", mate: "a1a8" }, { gameId: "black", ply: 3, played: "d8h4" }],
  });
});

it("uses the first verified personal grade, even after assignment pruning, and only current rated Blitz reviews", async () => {
  const db = new DatabaseSync(":memory:");
  const sql: RawAccess = {
    async execute<T extends Record<string, unknown>>(query: string, ...args: unknown[]) {
      return db.prepare(query).all(...args as SQLInputValue[]) as T[];
    },
    async transaction(run) { return run(this); },
    async close() { db.close(); },
  };
  try {
    await migrateBankSchema(sql);
    const read = () => kingPracticeSource(sql, "sf", (second + 100) * 1000);
    for (const [id, delta] of [["lesson", -100], ["draw", -10], ["win", 10], ["rapid", 20],
      ["casual", 30], ["stale", 40], ["pending", 50], ["boundary", 0]] as const) {
      const pgn = game(id, delta, id === "win" ? "1. Re8# 1-0" : "1. Ra2 1/2-1/2", delta < 0 ? "" : "12:00:01").pgn;
      await sql.execute(`INSERT INTO games (game_id, provider, external_id, pgn_hash, pgn, played_at, color,
        result, termination, rated, time_control, time_class, my_rating, opponent_rating, opponent, opening, url, imported_at)
        VALUES (?, 'chesscom', ?, 'hash', ?, ?, 'white', ?, '', ?, '180', ?, 1, 1, 'rival', '', '', 1)`,
        id, id, pgn, second + delta, id === "win" ? "win" : "draw", Number(id !== "casual"), id === "rapid" ? "rapid" : "blitz");
      await sql.execute(`INSERT INTO reviews (game_id, pgn_hash, profile_id, phase, review_committed_at)
        VALUES (?, ?, 'sf', 'completed', ?)`, id, id === "stale" ? "old" : "hash", id === "pending" ? null : 1);
    }
    const bestLine = [{ uci: lesson.mate, san: "Ra8#", fen: new Chess(fen).move(lesson.mate).after }];
    await sql.execute(`INSERT INTO moments (moment_id, revision_id, game_id, pgn_hash, profile_id, ply, move_number,
      kind, tags, pattern_key, before_win, after_win, drop_points, fen, played_uci, played_san, best_uci, best_san, evidence_json)
      VALUES ('m','r','lesson','hash','sf',0,1,'blunder','[]','mate',100,0,100,?,'a1a2','Ra2','a1a8','Ra8#',?)`,
      fen, JSON.stringify({ bestLine }));
    await sql.execute("INSERT INTO drill_assignments VALUES ('a','m','r',0,'{}',1,'attempt')");
    await sql.execute("INSERT INTO drill_attempts VALUES ('catalog','c','[]',?,?)",
      JSON.stringify({ status: "puzzle-complete", bestLine }), (second - 10) * 1000);
    expect(await read()).toBeNull();
    await sql.execute("INSERT INTO drill_attempts VALUES ('attempt','a','[]',?,?)",
      JSON.stringify({ status: "graded", bestLine, punishLine: [{ uci: lesson.played }] }), second * 1000 + 500);
    await sql.execute("UPDATE moments SET best_uci = 'a1a2'");
    expect(await read()).toBeNull();
    await sql.execute("UPDATE moments SET best_uci = 'a1a8'");
    const source = await read();
    expect(source).toMatchObject({ lesson, second, before: [{ gameId: "draw" }, { gameId: "lesson" }], after: [{ gameId: "win" }] });
    await sql.execute("DELETE FROM drill_assignments");
    expect(await read()).toBeNull();
    await sql.execute(`INSERT INTO puzzle_daily_items (id, profile_id, day, ordinal, source, position_key, position, assignment_id, clean)
      VALUES ('daily', 'sf', '2026-03-01', 1, 'own', 'position', ?, 'a', 0)`, JSON.stringify({ momentId: "m", revisionId: "r" }));
    expect(await read()).toEqual(source);
    await sql.execute("DELETE FROM puzzle_daily_items");
    await sql.execute("INSERT INTO puzzle_results VALUES ('attempt','mateIn1',0,?,'sf')", second * 1000 + 500);
    db.exec("PRAGMA query_only = ON");
    expect(await read()).toEqual(source);
    expect(await kingHistory(source)).toMatchObject({ reviewed: 1, before: { chances: 1, converted: 0 }, after: { chances: 1, converted: 1 } });
  } finally {
    db.close();
  }
});

it("serves an empty owner-only history when there is no verified grade", async () => {
  const keys: string[][] = [];
  const client = { mistakeBank: { getOrCreate(key: string[]) {
    keys.push(key);
    return { getKingPractice: async () => null };
  } } } as unknown as Parameters<typeof startHttpServer>[0];
  const server = await startHttpServer(client, { ownerToken: "private", enableNemesisGit: false, port: 0 });
  try {
    const url = server.url + "/api/players/Alice/king-practice";
    expect((await fetch(url)).status).toBe(401);
    const response = await fetch(url, { headers: { authorization: "Bearer private" } });
    expect(keys).toEqual([["alice"]]);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      lesson: null, later: [], reviewed: 0, before: { chances: 0, converted: 0 }, after: { chances: 0, converted: 0 },
    });
  } finally {
    await server.close();
  }
});

it("offers real later positions even when there are no earlier games to compare", async () => {
  const result = await kingHistory({ lesson, second, before: [], after: [game("later", 20, "1. Re8# 1-0")] });
  expect(result.later.map(entry => entry.gameId)).toEqual(["later"]);
  expect(result.reviewed).toBe(0);
  expect(result.after.chances).toBe(0);
});
