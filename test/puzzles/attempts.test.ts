import { Chess } from "chess.js";
import { fileURLToPath } from "node:url";
import { expect, it, vi } from "vitest";
import { open } from "../drill/sqlite.ts";
import { readSkill } from "../../src/puzzles/skill.ts";
import { DrillStore } from "../../src/actors/bank/drills.ts";
import { preparePuzzle } from "../../src/puzzles/catalog.ts";
import { saveDailySet } from "../../src/puzzles/daily.ts";
import { migrateBankSchema } from "../../src/actors/bank/schema.ts";
import { DAY } from "../../src/domain/recall.ts";

/** One missed mate from the player's own game. */
async function ownMistake(sql: ReturnType<typeof open>) {
  const fen = "6k1/5ppp/8/8/8/8/5PPP/4R1K1 w - - 0 23";
  const board = new Chess(fen);
  const { from, to, san, lan, after } = board.move("Re8#");
  const bestLine = [{ from, to, san, uci: lan, fen: after }];
  const empty = { cpBefore: 100, cpAfter: -200, mateBefore: 1, mateAfter: null, classifierVersion: "fixture" };
  await sql.execute(`INSERT INTO games
    (game_id, provider, external_id, pgn_hash, pgn, played_at, color, result, termination,
     rated, time_control, my_rating, opponent_rating, opponent, opening, url, imported_at)
    VALUES ('g', 'chesscom', 'g', 'hash', '*', 1, 'white', 'loss', 'checkmate',
      1, '600', 700, 700, 'Rival', 'Italian Game', '', 1)`);
  await sql.execute(`INSERT INTO moments
    (moment_id, revision_id, game_id, pgn_hash, profile_id, ply, move_number, kind, tags, pattern_key,
     before_win, after_win, drop_points, fen, played_uci, played_san, best_uci, best_san, evidence_json,
     motif, phase, side)
    VALUES ('m', 'v', 'g', 'hash', 'profile', 44, 23, 'blunder', '[]', 'm',
      100, 30, 70, ?, 'e1e2', 'Re2', 'e1e8', 'Re8#', ?, '["backRankMate","mateIn1"]', 'endgame', 'attack')`,
    fen, JSON.stringify({ ...empty, bestLine, punishLine: [] }));
  return bestLine;
}

it("resumes a catalog line and records one result across concurrent and repeated deliveries", async () => {
  vi.stubEnv("CHESS_PUZZLES_DIR", fileURLToPath(new URL("./fixtures", import.meta.url)));
  const sql = open(":memory:");
  try {
    await migrateBankSchema(sql);
    const store = new DrillStore(sql);
    const now = () => Date.UTC(2026, 11, 2, 12);
    const judge = vi.fn(async () => ({ status: "indeterminate" as const }));
    const first = await store.next(now(), "profile");
    expect(first).toMatchObject({ total: 1, completed: 0, assignment: { source: "lichess", step: 0 } });
    const base = { assignmentId: first.assignment!.id, square: null };
    const step = { ...base, attemptId: "step", move: "e1a5", step: 0, hinted: true };
    const [left, right] = await Promise.all([store.submit(step, now, judge), store.submit(step, now, judge)]);
    expect(left).toEqual(right);
    expect(left).toMatchObject({ status: "continue", assignment: { step: 2, hinted: true, lastMove: { uci: "b7b6" } } });
    expect(await sql.execute("SELECT * FROM puzzle_results")).toEqual([]);
    expect(await store.next(now(), "profile")).toMatchObject({ assignment: { id: base.assignmentId, step: 2 } });
    expect(await store.submit({ ...step, attemptId: "stale" }, now, judge)).toEqual({ status: "consumed" });

    const finish = { ...base, attemptId: "finish", move: "f1d1", step: 2 };
    const [result, duplicate] = await Promise.all([
      store.submit(finish, now, judge),
      store.submit({ ...finish, attemptId: "other" }, now, judge),
    ]);
    expect(result).toMatchObject({ status: "puzzle-complete", clean: false, solved: true });
    expect(duplicate).toEqual({ status: "consumed" });
    expect(await store.submit(finish, () => now() + 86_400_000, judge)).toEqual(result);
    expect(await store.submit({ ...finish, move: "f1e1" }, now, judge)).toEqual({ status: "conflict" });
    expect(await store.next(now(), "profile")).toMatchObject({ assignment: null, completed: 1, clean: 0, streak: 0 });
    expect(await store.next(now() + 86_400_000, "profile")).toMatchObject({ assignment: null, total: 0 });
    expect(await sql.execute("SELECT attempt_id, theme, clean FROM puzzle_results"))
      .toEqual([{ attempt_id: "finish", theme: "advantage", clean: 0 }]);
    expect(judge).not.toHaveBeenCalled();
  } finally {
    await sql.close();
    vi.unstubAllEnvs();
  }
});

it("records a hinted own mistake once and preserves its scheduled retry and game context", async () => {
  vi.stubEnv("CHESS_PUZZLES_DIR", fileURLToPath(new URL("./fixtures", import.meta.url)));
  const sql = open(":memory:");
  try {
    await migrateBankSchema(sql);
    const bestLine = await ownMistake(sql);
    await sql.execute(`INSERT INTO moments
      SELECT 'other', revision_id, game_id, pgn_hash, profile_id, ply, move_number, kind, tags, pattern_key,
        before_win, after_win, drop_points, fen, played_uci, played_san, best_uci, best_san, evidence_json,
        '[]', side, phase FROM moments WHERE moment_id='m'`);
    const store = new DrillStore(sql);
    const now = () => Date.UTC(2026, 11, 2, 12);
    const practice = await store.forMoment(now(), "profile", "m");
    expect(practice).toMatchObject({ practice: { gameId: "g" }, due: 1, total: 1, assignment: { source: "own" } });
    expect(await store.forMoment(now(), "profile", "other"))
      .toMatchObject({ practice: { gameId: null }, assignment: null });
    await sql.execute("UPDATE moments SET side='defend', motif='[\"mateIn1\"]' WHERE moment_id='other'");
    expect(await store.forMoment(now(), "profile", "other")).toMatchObject({ assignment: null });
    const queue = await store.next(now(), "profile");
    expect(queue.assignment?.id).toBe(practice.assignment?.id);
    expect(queue).toMatchObject({
      total: 2, due: 1, completed: 0,
      assignment: { source: "own", context: { opponent: "Rival", moveNumber: 23, playedSan: "Re2" },
        hints: { square: "e1", answer: "Re8#" } },
    });
    const input = { assignmentId: queue.assignment!.id, attemptId: "own", move: "e1e8", square: null, hinted: true };
    const judge = async () => ({
      status: "graded" as const, movePassed: true, squarePassed: null, threatenedSquare: null,
      drop: 0, candidateLine: bestLine, bestLine, punishLine: [],
    });
    const [receipt, duplicate] = await Promise.all([store.submit(input, now, judge), store.submit(input, now, judge)]);
    expect(duplicate).toEqual(receipt);
    expect(receipt).toMatchObject({ status: "graded", clean: false });
    expect(await store.forMoment(now(), "profile", "m"))
      .toMatchObject({ practice: { gameId: "g" }, assignment: { source: "own" } });
    expect(await sql.execute("SELECT generation, streak FROM drills")).toEqual([{ generation: 1, streak: 0 }]);
    expect(await sql.execute("SELECT theme, clean FROM puzzle_results ORDER BY theme"))
      .toEqual([{ theme: "backRankMate", clean: 0 }, { theme: "mateIn1", clean: 0 }, { theme: "rookEndgame", clean: 0 }]);
    expect(await store.next(now(), "profile")).toMatchObject({ assignment: { source: "lichess" }, completed: 1 });
    let at = now();
    const ownCount = async () => (await sql.execute("SELECT id FROM puzzle_daily_items WHERE source='own'")).length;
    for (const days of [1, 3, 7]) {
      const before = await ownCount();
      at += days * DAY;
      await store.next(new Date(at).setHours(0, 0, 0, 0) - 1, "profile");
      expect(await ownCount()).toBe(before);
      await store.next(at, "profile");
      expect(await ownCount()).toBe(before + 1);
      const { assignment } = await store.forMoment(at, "profile", "m");
      const answer = { ...input, assignmentId: assignment!.id, hinted: false, attemptId: "clean-" + at };
      expect(await store.submit(answer, () => at, judge)).toMatchObject({ clean: true });
    }
    const fixed = await ownCount();
    await store.next(at + 30 * DAY, "profile");
    expect(await ownCount()).toBe(fixed);
  } finally {
    await sql.close();
    vi.unstubAllEnvs();
  }
});

it("gives an untouched Lichess place to the player's own mistake once their game is checked", async () => {
  vi.stubEnv("CHESS_PUZZLES_DIR", fileURLToPath(new URL("./fixtures", import.meta.url)));
  const sql = open(":memory:"), now = Date.UTC(2026, 11, 2, 12);
  try {
    await migrateBankSchema(sql);
    const store = new DrillStore(sql);
    const early = await store.next(now, "profile");
    expect(early).toMatchObject({ total: 1, assignment: { source: "lichess" } });
    await ownMistake(sql);
    expect(await store.next(now, "profile")).toMatchObject({ total: 1, completed: 0, assignment: { source: "own", context: { momentId: "m" } } });
    // Another tab still shows the puzzle that made room.
    expect(await store.submit({ assignmentId: early.assignment!.id, attemptId: "late", move: "e1a5", square: null, step: 0 },
      () => now, async () => ({ status: "indeterminate" }))).toEqual({ status: "expired" });
  } finally {
    await sql.close();
    vi.unstubAllEnvs();
  }
});

it("defers an indeterminate own position without writing a miss or advancing spacing", async () => {
  const sql = open(":memory:");
  const now = () => Date.UTC(2026, 11, 2, 12);
  const fen = "7k/5Q2/6K1/8/8/8/8/8 w - - 0 1";
  try {
    await migrateBankSchema(sql);
    await sql.execute("INSERT INTO drills (moment_id, revision_id, due_at, streak, generation) VALUES ('moment', 'rev', ?, 1, 0)", now());
    // Exercise the legacy snapshot path with a stored PGN so the fixture can reach the judge.
    await sql.execute("INSERT INTO drill_assignments VALUES ('a', 'moment', 'rev', 0, ?, ?, NULL)",
      JSON.stringify({ fen, pgn: new Chess(fen).pgn() }), now() + 100);
    await sql.execute(`INSERT INTO puzzle_daily_items
      (id, profile_id, day, ordinal, source, position_key, position, assignment_id)
      VALUES ('item', 'profile', '2026-12-02', 0, 'own', ?, '{}', 'a')`, fen);
    const store = new DrillStore(sql);
    const input = { assignmentId: "a", attemptId: "attempt", move: "f7e8", square: null };
    expect(new Chess(fen).move(input.move).san).toBe("Qe8#");
    const judge = vi.fn(async () => ({ status: "indeterminate" as const }));
    expect(await store.submit(input, now, judge)).toEqual({ status: "indeterminate" });
    expect(await store.submit({ assignmentId: input.assignmentId, day: "2026-12-02", defer: true }, now, judge)).toEqual({ status: "deferred" });
    expect(await sql.execute("SELECT retired, clean FROM puzzle_daily_items")).toEqual([{ retired: 1, clean: null }]);
    expect(await sql.execute("SELECT streak, generation, due_at FROM drills")).toEqual([{ streak: 1, generation: 0, due_at: now() }]);
    expect(await sql.execute("SELECT id FROM drill_attempts")).toEqual([]);
    expect(await sql.execute("SELECT attempt_id FROM puzzle_results")).toEqual([]);
  } finally {
    await sql.close();
  }
});

it("rejects a malformed promotion and accepts a canonical underpromotion", async () => {
  const sql = open(":memory:");
  const now = () => Date.UTC(2026, 11, 2, 12);
  const puzzle = { id: "promotion", fen: "4k3/P7/8/8/8/8/8/4K3 b - - 0 1",
    moves: ["e8f7", "a7a8r"], rating: 950, popularity: 100, themes: ["promotion"], openings: [] };
  try {
    await migrateBankSchema(sql);
    const entry = { ...preparePuzzle(puzzle), theme: "promotion", puzzleId: puzzle.id };
    await sql.execute(`INSERT INTO puzzle_daily_items
      (id, profile_id, day, ordinal, source, position_key, position, assignment_id)
      VALUES ('item', 'profile', '2026-12-02', 0, 'lichess', ?, ?, 'a')`, entry.fen, JSON.stringify(entry));
    const store = new DrillStore(sql);
    const input = { assignmentId: "a", attemptId: "attempt", move: "a7a8rq", square: null, step: 0 };
    const judge = async () => ({ status: "indeterminate" as const });
    for (const move of ["a7a8rq", "a7a8x", "e1f1q", "a7a8"]) {
      expect(await store.submit({ ...input, move }, now, judge)).toEqual({ status: "illegal" });
    }
    expect(await sql.execute("SELECT id FROM drill_attempts")).toEqual([]);
    expect(await store.submit({ ...input, move: "a7a8r" }, now, judge)).toMatchObject({
      status: "puzzle-complete", solved: true, clean: true, candidate: { san: "a8=R" },
    });
  } finally {
    await sql.close();
  }
});

it("adjusts the difficulty using only recent finalized catalog attempts", async () => {
  const day = "2026-12-02", now = Date.parse(day) + 1;
  const puzzle = { id: "target", fen: "4k3/P7/8/8/8/8/8/4K3 b - - 0 1",
    moves: ["e8f7", "a7a8r"], rating: 1650, popularity: 100, themes: ["promotion"], openings: [] };
  for (const [kind, source, date, status, chosen] of [
    ["own", "own", day, "puzzle-complete", []], ["stale", "lichess", "2026-05-01", "puzzle-complete", []],
    ["unfinished", "lichess", day, "puzzle-step", []], ["fresh", "lichess", day, "puzzle-complete", [{ day: "2026-12-03" }]],
  ] as const) {
    const sql = open(":memory:");
    try {
      await migrateBankSchema(sql);
      const start = await readSkill(sql, now);
      for (let index = 0; index < 8; index++) {
        const id = `${kind}-${index}`;
        await sql.execute(`INSERT INTO puzzle_daily_items
          (id, profile_id, day, ordinal, source, position_key, position, assignment_id, clean)
          VALUES (?, 'p', ?, ?, ?, ?, '{"rating":1300}', ?, 1)`, id, date, index, source, id, id);
        await sql.execute("INSERT INTO drill_attempts VALUES (?, ?, '[]', ?, ?)", id, id, JSON.stringify({ status }), Date.parse(date));
      }
      const skill = await readSkill(sql, now);
      if (chosen.length) expect(skill.points).toBeGreaterThan(start.points + 250);
      else expect(skill).toEqual(start);
      await saveDailySet(sql, "p", "2026-12-03", { status: "ready", puzzles: [puzzle] }, [],
        [{ themes: ["promotion"], side: "attack" }], [], 0, skill);
      expect(await sql.execute("SELECT day FROM puzzle_daily_items WHERE puzzle_id='target'")).toEqual(chosen);
    } finally {
      await sql.close();
    }
  }
});

it("accepts a different mate in one and replays the move the player solved with", async () => {
  const sql = open(":memory:");
  const now = () => Date.UTC(2026, 11, 2, 12);
  const puzzle = { id: "mate", fen: "6k1/5Q2/6K1/8/8/8/8/8 b - - 0 1",
    moves: ["g8h8", "f7f8"], rating: 950, popularity: 100, themes: ["mateIn1"], openings: [] };
  try {
    await migrateBankSchema(sql);
    const entry = { ...preparePuzzle(puzzle), theme: "mateIn1", puzzleId: puzzle.id };
    await sql.execute(`INSERT INTO puzzle_daily_items
      (id, profile_id, day, ordinal, source, position_key, position, assignment_id)
      VALUES ('item', 'profile', '2026-12-02', 0, 'lichess', ?, ?, 'a')`, entry.fen, JSON.stringify(entry));
    const input = { assignmentId: "a", attemptId: "attempt", move: "f7e8", square: null, step: 0 };
    expect(await new DrillStore(sql).submit(input, now, async () => ({ status: "indeterminate" }))).toMatchObject({
      status: "puzzle-complete", solved: true, clean: true, line: [{ san: "Qe8#" }],
    });
  } finally {
    await sql.close();
  }
});

it("saves the actual reply to a late miss without extending the graded line", async () => {
  vi.stubEnv("CHESS_PUZZLES_DIR", fileURLToPath(new URL("./fixtures", import.meta.url)));
  const sql = open(":memory:");
  try {
    await migrateBankSchema(sql);
    const store = new DrillStore(sql, {
      evaluate: async ({ searchMove }) => ({ cp: searchMove ? -200 : 200, mate: false, pv: [searchMove ?? "f1d1"] }),
    });
    const now = () => Date.UTC(2026, 11, 2, 12);
    const judge = async () => ({ status: "indeterminate" as const });
    const { assignment } = await store.next(now(), "profile");
    const base = { assignmentId: assignment!.id, square: null };
    await store.submit({ ...base, attemptId: "check", move: "e1a5", step: 0 }, now, judge);
    const attempt = { ...base, attemptId: "miss", move: "a5b6", step: 2 };
    const result = await store.submit(attempt, now, judge);
    expect(result).toMatchObject({
      status: "puzzle-complete", solved: false, clean: false,
      candidate: { san: "Bxb6+" }, reply: { san: "axb6", uci: "a7b6" },
      line: [{ san: "Ba5+" }, { san: "b6" }, { san: "Rxd1" }],
    });
    expect(await store.submit(attempt, now, judge)).toEqual(result);
    expect(await sql.execute("SELECT * FROM puzzle_results")).toHaveLength(1);
  } finally {
    await sql.close();
    vi.unstubAllEnvs();
  }
});
