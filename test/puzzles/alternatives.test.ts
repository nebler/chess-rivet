import { Chess } from "chess.js";
import { expect, it } from "vitest";
import { checkAlternative, equivalent } from "../../src/puzzles/alternatives.ts";
import type { EngineService, PositionEvaluation } from "../../src/domain/types.ts";
import { migrateBankSchema } from "../../src/actors/bank/schema.ts";
import { DrillStore } from "../../src/actors/bank/drills.ts";
import { preparePuzzle } from "../../src/puzzles/catalog.ts";
import { open } from "../drill/sqlite.ts";

const score = (cp: number, move = "e2e4"): PositionEvaluation => ({ cp, mate: Math.abs(cp) >= 9900, pv: [move] });

it("accepts close evaluations and clear wins but protects forced mates and rejects blunders", () => {
  expect(equivalent(score(38), score(12))).toBe(true);
  expect(equivalent(score(30), score(-68))).toBe(false);
  expect(equivalent(score(820), score(730))).toBe(true);
  expect(equivalent(score(820), score(290))).toBe(false);
  expect(equivalent(score(9997), score(820))).toBe(false);
  expect(equivalent(score(9997), score(9996))).toBe(true);
  expect(equivalent(score(-9997), score(-9998))).toBe(false);
});

it("checks alternate mates locally and leaves an unavailable engine ungraded", async () => {
  const mate = "7k/5Q2/6K1/8/8/8/8/8 w - - 0 1";
  expect(await checkAlternative(undefined, mate, "f7g7", "f7f8")).toBe(true);
  expect(await checkAlternative(undefined, mate, "f7g7", "f7e6")).toBe(false);
  expect(await checkAlternative(undefined, new Chess().fen(), "e2e4", "d2d4")).toBeNull();
});

it("credits an alternate catalog move once and returns its actual board in the receipt", async () => {
  const sql = open(":memory:");
  try {
    await migrateBankSchema(sql);
    const now = () => Date.UTC(2026, 11, 2, 12);
    const entry = { ...preparePuzzle({ id: "two", fen: new Chess().fen(), moves: ["e2e4", "e7e5"],
      rating: 1000, popularity: 80, themes: [], openings: [] }), theme: "advantage", puzzleId: "two" };
    await sql.execute(`INSERT INTO puzzle_daily_items
      (id, profile_id, day, ordinal, source, position_key, position, assignment_id)
      VALUES ('item', 'profile', '2026-12-02', 0, 'lichess', ?, ?, 'a')`, entry.fen, JSON.stringify(entry));
    const input = { assignmentId: "a", attemptId: "attempt", move: "c7c5", square: null, step: 0 };
    const judge = async () => ({ status: "indeterminate" as const });
    expect(await new DrillStore(sql).submit(input, now, judge)).toEqual({ status: "indeterminate" });
    expect(await sql.execute("SELECT id FROM drill_attempts")).toHaveLength(0);
    const engine: EngineService = {
      evaluate: async ({ searchMove }) => searchMove ? score(-23, searchMove) : score(-18, "e7e5"),
    };
    const store = new DrillStore(sql, engine);
    const result = await store.submit(input, now, judge);
    expect(result).toMatchObject({ status: "puzzle-complete", solved: true, clean: true,
      alternative: "e5", line: [{ san: "c5", fen: new Chess(entry.fen).move("c5").after }] });
    expect(await store.submit(input, now, judge)).toEqual(result);
    expect(await sql.execute("SELECT * FROM puzzle_results")).toHaveLength(1);
  } finally { await sql.close(); }
});
