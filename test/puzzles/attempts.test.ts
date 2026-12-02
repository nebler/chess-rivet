import { Chess } from "chess.js";
import { fileURLToPath } from "node:url";
import { expect, it, vi } from "vitest";
import { open } from "../drill/sqlite.ts";
import { DrillStore } from "../../src/actors/bank/drills.ts";
import { migrateBankSchema } from "../../src/actors/bank/schema.ts";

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
    const store = new DrillStore(sql);
    const now = () => Date.UTC(2026, 11, 2, 12);
    const queue = await store.next(now(), "profile");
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
    expect(receipt).toMatchObject({ status: "graded", clean: false, dueAt: now() + 86_400_000 });
    expect(await sql.execute("SELECT generation, streak FROM drills")).toEqual([{ generation: 1, streak: 0 }]);
    expect(await sql.execute("SELECT theme, clean FROM puzzle_results ORDER BY theme"))
      .toEqual([{ theme: "backRankMate", clean: 0 }, { theme: "mateIn1", clean: 0 }, { theme: "rookEndgame", clean: 0 }]);
    expect(await store.next(now(), "profile")).toMatchObject({ assignment: { source: "lichess" }, completed: 1 });
  } finally {
    await sql.close();
    vi.unstubAllEnvs();
  }
});
