import { Chess } from "chess.js";
import { expect, it, vi } from "vitest";
import { continuation } from "../../src/drill/continuation.ts";
import { playLine } from "../../src/domain/threats.ts";
import { attackTargets, markAttacks } from "../../src/puzzles/attacks.ts";
import { gain, settled } from "../../src/puzzles/payoff.ts";

it("marks pawns alongside pieces, ignores illegal captures and grades the entire set", () => {
  const targets = attackTargets("4k3/8/8/4p3/3P1N2/8/8/4K3 w - - 0 1", "e5");
  expect(targets.sort()).toEqual(["d4", "f4"]);
  expect(markAttacks(targets, new Set(["d4", "e1"]))).toEqual({
    right: false, correct: ["d4"], wrong: ["e1"], missed: ["f4"],
  });
  expect(markAttacks(targets, new Set(["d4", "f4"])).right).toBe(true);
  expect(attackTargets("4k3/8/8/4p3/3P1N2/8/8/4R1K1 w - - 0 1", "e5")).toEqual([]);
  expect(attackTargets("4k3/8/8/8/8/8/1p6/R3K3 w - - 0 1", "b2")).toEqual(["a1"]);
});

it("plays through a fork and does not award an immediately recaptured piece", () => {
  const start = "4r3/1k6/3p4/8/2N5/8/P4PPP/6K1 w - - 0 1";
  const line = playLine(new Chess(start), ["c4d6", "b7a6", "d6e8", "a6b5"]);
  expect(settled(start, line.moves.slice(0, 1), line.steps.slice(1))).toBe(false);
  expect(settled(start, line.moves.slice(0, 2), line.steps.slice(2))).toBe(false);
  expect(settled(start, line.moves.slice(0, 3), line.steps.slice(3))).toBe(true);
  expect(gain(start, line.end)).toBe(6);
  const recapture = "4r1k1/8/8/4n3/8/8/4R3/6K1 w - - 0 1";
  const trade = playLine(new Chess(recapture), ["e2e5", "e8e5"]);
  expect(settled(recapture, trade.moves.slice(0, 1), trade.steps.slice(1))).toBe(false);
  expect(gain(recapture, trade.end)).toBe(-2);
});

it("accepts equivalent follow-ups, keeping the attempted move's own reply", async () => {
  const evaluate = vi.fn(async ({ searchMove }: { searchMove?: string | undefined }) => searchMove === "d2d4"
    ? { cp: 18, mate: false, pv: ["d2d4", "d7d5"] }
    : searchMove ? { cp: -250, mate: false, pv: ["g2g4", "e7e5"] }
    : { cp: 30, mate: false, pv: ["e2e4", "c7c5"] });
  const fen = new Chess().fen();
  const result = await continuation({ evaluate }, fen, "d2d4");
  expect(result.accepted).toBe(true);
  expect(result.line.map(m => m.san)).toEqual(["d4", "d5"]);
  const miss = await continuation({ evaluate }, fen, "g2g4");
  expect(miss.accepted).toBe(false);
  expect(miss.line.map(m => m.san)).toEqual(["g4", "e5"]);
  await expect(continuation({ evaluate }, fen, "a1a8")).rejects.toThrow();
});
