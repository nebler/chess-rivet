import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { RawAccess } from "rivetkit/db";
import { Chess } from "chess.js";
import type { EngineEvalRequest } from "../../src/domain/types.ts";
import { expect, it, vi } from "vitest";
import { DrillStore, migrateDrills } from "../../src/actors/bank/drills.ts";
import { judgeMove, type DrillPosition } from "../../src/drill/judge.ts";
import { DAY_MS, nextDue } from "../../src/drill/schedule.ts";
import { createEngineService } from "../../src/engines/index.ts";

function open(file: string): RawAccess {
  const db = new DatabaseSync(file);
  let queued = Promise.resolve();
  const sql: RawAccess = {
    execute: async <Row extends Record<string, unknown>>(query: string, ...parameters: unknown[]) => {
      const statement = db.prepare(query);
      if (statement.columns().length) return statement.all(...parameters as SQLInputValue[]) as Row[];
      statement.run(...parameters as SQLInputValue[]);
      return [];
    },
    transaction: (callback) => {
      const next = queued.then(async () => {
        db.exec("BEGIN IMMEDIATE");
        try {
          const value = await callback(sql);
          db.exec("COMMIT");
          return value;
        } catch (error) {
          db.exec("ROLLBACK");
          throw error;
        }
      });
      queued = next.then(() => undefined, () => undefined);
      return next;
    },
    close: async () => db.close(),
  };
  return sql;
}

it("returns the same receipt under concurrent retries and after reopening SQLite", async () => {
  const directory = await mkdtemp(join(tmpdir(), "drill-test-"));
  const file = join(directory, "bank.sqlite");
  let sql = open(file);
  try {
    await migrateDrills(sql);
    await sql.execute("INSERT INTO drills VALUES ('moment', 'rev', 0, 0, 0)");
    await sql.execute("INSERT INTO drill_assignments VALUES ('assignment', 'moment', 'rev', 0, '{}', 100, NULL)");
    const input = { assignmentId: "assignment", attemptId: "attempt", move: "e2e4", square: null };
    const judge = vi.fn(async () => ({
      status: "graded" as const, movePassed: true, squarePassed: null, threatenedSquare: null,
      drop: 0, candidateLine: [], bestLine: [], punishLine: [],
    }));
    const store = new DrillStore(sql);
    expect(await store.submit(input, () => 1, async () => ({ status: "indeterminate" })))
      .toEqual({ status: "indeterminate" });
    const results = await Promise.all([
      store.submit(input, () => 1, judge),
      store.submit(input, () => 1, judge),
    ]);
    expect(results[0]).toMatchObject({ status: "graded", dueAt: DAY_MS + 1 });
    expect(results[1]).toEqual(results[0]);
    expect(await sql.execute("SELECT streak, generation, due_at FROM drills"))
      .toEqual([{ streak: 1, generation: 1, due_at: DAY_MS + 1 }]);
    expect(await sql.execute("SELECT id FROM drill_attempts")).toEqual([{ id: "attempt" }]);
    await sql.close();
    sql = open(file);
    const restarted = new DrillStore(sql);
    expect(await restarted.submit(input, () => 200, judge)).toEqual(results[0]);
    expect(await restarted.submit({ ...input, move: "d2d4" }, () => 200, judge)).toEqual({ status: "conflict" });
    expect(judge).toHaveBeenCalledTimes(2);
  } finally {
    await sql.close();
    await rm(directory, { recursive: true, force: true });
  }
});

it("advances through 1, 3, 7 and 14 days and resets a miss", () => {
  let state = { streak: 0, dueAt: Date.UTC(2026, 11, 1, 18) };
  for (const days of [1, 3, 7, 14, 14]) {
    const next = nextDue(state.streak, true, state.dueAt);
    expect(next.dueAt - state.dueAt).toBe(days * DAY_MS);
    state = next;
  }
  expect(nextDue(state.streak, false, state.dueAt)).toEqual({ streak: 0, dueAt: state.dueAt + DAY_MS });
});

it("grades a legal winning move and cites the forced line through real Stockfish", async () => {
  const engine = createEngineService();
  try {
    const fen = "6k1/5ppp/8/8/8/8/5PPP/4R1K1 w - - 0 1";
    const board = new Chess(fen);
    const position: DrillPosition = {
      fen, ply: 0, pgn: board.pgn(), kind: "thrown-win", fingerprint: engine.defaultProfileFingerprint,
      evidence: { bestLine: [], punishLine: [], cpBefore: 0, cpAfter: 0, mateBefore: null, mateAfter: null, classifierVersion: "fixture" },
    };
    const input = { assignmentId: "a", attemptId: "b", move: "e1e8", square: null };
    expect(await judgeMove(position, input, engine)).toMatchObject({
      status: "graded", movePassed: true, candidateLine: [{ san: "Re8#", uci: "e1e8" }],
    });
    expect(await judgeMove(position, { ...input, move: "e1f8" }, engine)).toEqual({ status: "illegal" });
    const nonterminal = { ...position, kind: "mistake", fen: new Chess().fen(), pgn: "*" };
    const forced = await judgeMove(nonterminal, { ...input, move: "e2e4" }, engine);
    expect(forced).toMatchObject({ status: "graded", movePassed: true });
    expect(forced.candidateLine?.[0]).toMatchObject({ san: "e4", uci: "e2e4" });
    expect(forced.candidateLine?.length).toBeGreaterThan(1);
  } finally {
    await engine.close();
  }
}, 30_000);

it("grades the named square separately from the move and probes a surviving capture", async () => {
  const fen = "r3k3/8/8/8/8/8/Q7/4K3 w - - 0 1";
  const position: DrillPosition = {
    fen, pgn: new Chess(fen).pgn(), ply: 0, kind: "missed-threat", fingerprint: null,
    evidence: {
      threat: { square: "a2", uci: "a8a2" },
      bestLine: [], punishLine: [], cpBefore: 100, cpAfter: -300,
      mateBefore: null, mateAfter: null, classifierVersion: "fixture",
    },
  };
  const evaluate = vi.fn(async (request: EngineEvalRequest) => ({
    cp: request.history?.length ? 300 : 100, mate: false, pv: [request.searchMove ?? "a2b2"],
  }));
  const input = { assignmentId: "a", attemptId: "b", move: "a2b2", square: null };
  expect(await judgeMove(position, input, { evaluate })).toEqual({ status: "square_required" });
  expect(evaluate).not.toHaveBeenCalled();
  expect(await judgeMove(position, { ...input, square: "b2" }, { evaluate }))
    .toMatchObject({ status: "graded", movePassed: true, squarePassed: false, threatenedSquare: "a2" });
  expect(await judgeMove(position, { ...input, move: "e1f1", square: "a2" }, { evaluate }))
    .toMatchObject({ status: "graded", movePassed: false, squarePassed: true });
  expect(evaluate).toHaveBeenCalledWith(expect.objectContaining({ searchMove: "a8a2", history: ["e1f1"], lane: "judge" }));
});
