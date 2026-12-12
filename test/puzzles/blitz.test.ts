import { Chess } from "chess.js";
import { expect, it, vi } from "vitest";
import { blitzRound, type BlitzPuzzle } from "../../src/puzzles/blitz.ts";
import { blitzTurn } from "../../src/puzzles/blitz-clock.ts";

const puzzle: BlitzPuzzle = { fen: "8/8/8/8/8/2k5/2q5/K7 b - - 0 1", solution: "c2b2", source: "starter" };

it("works without a catalog and supplies only legal one-move mates", () => {
  const random = vi.spyOn(Math, "random");
  try {
    const seen = new Set<string>();
    for (const n of [0, 0.1, 0.999]) {
      random.mockReturnValue(n);
      const round = blitzRound([]);
      expect(new Set(round.map(p => p.fen)).size).toBe(10);
      for (const p of round) {
        const board = new Chess(p.fen);
        expect(board.move(p.solution).san).toMatch(/#$/);
        seen.add(p.fen);
      }
    }
    expect(seen.size).toBe(12);
  } finally { random.mockRestore(); }
});

it("uses the position after the catalog trigger and skips duplicates and broken rows", () => {
  const row = { id: "one", rating: 1000, popularity: 80, themes: [], openings: [],
    fen: new Chess().fen(), moves: ["e2e4", "e7e5"] };
  const round = blitzRound([row, row, { ...row, fen: "broken" }]);
  expect(round.filter(p => p.source === "lichess")).toEqual([
    { fen: new Chess().move("e4").after, solution: "e7e5", source: "lichess" },
  ]);
});

it("accepts a single answer strictly before five seconds, even if a frame runs late", () => {
  const turn = blitzTurn(puzzle, 100);
  expect(turn.submit(500)).toBeUndefined();
  expect(turn.remaining(5099)).toBe(1);
  expect(turn.submit(5099, "c2b2")?.result).toBe("correct");
  expect(turn.submit(5099, "c2b2")).toBeUndefined();
  for (const delay of [5100, 8000]) {
    const late = blitzTurn(puzzle, 100);
    expect(late.submit(delay, "c2b2")?.result).toBe("timeout");
    expect(late.submit(delay + 1)).toBeUndefined();
  }
  expect(blitzTurn(puzzle, 0).submit(400, "c2c1")?.result).toBe("miss");
  expect(blitzTurn({ ...puzzle, solution: "c2c1" }, 0).submit(200, "c2b2")?.result).toBe("correct");
});
