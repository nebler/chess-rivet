import { Chess } from "chess.js";
import { describe, expect, it } from "vitest";
import { pairs, position, recap } from "../../src/web/lab/mate.ts";

describe("Mate or exit", () => {
  it("uses legal, distinct twins with a unique mating move or a single quiet king reply", () => {
    const seen = new Set<string>();
    for (const group of pairs) {
      for (const [start, closed, open] of group) {
        const mate = position(start, closed);
        const exit = position(start, open);
        expect(mate.pawn.before).toBe(exit.pawn.before);
        expect(mate.pawn.from).not.toBe(exit.pawn.from);
        expect(mate.check.lan).toBe(exit.check.lan);
        for (const item of [mate, exit]) {
          const chess = new Chess(item.pawn.before);
          expect(chess.inCheck()).toBe(false);
          expect(chess.move(item.pawn.san).piece).toBe("p");
          const key = chess.fen().split(" ")[0]!;
          expect(seen.has(key)).toBe(false);
          seen.add(key);
          const mates = chess.moves().filter(move => move.endsWith("#"));
          expect(mates).toEqual(item === mate ? [item.check.san] : []);
          expect(chess.move(item.check.lan).piece).toBe("r");
          expect(chess.inCheck()).toBe(true);
          if (item === mate) {
            expect(chess.isCheckmate()).toBe(true);
            expect(item.answer).toBe(item.check.to);
          } else {
            expect(chess.moves()).toEqual(["K" + item.pawn.from]);
            expect(item.answer).toBe(item.pawn.from);
          }
        }
      }
    }
  });

  it("mixes both orientations and guarded openings in every possible set", () => {
    const groups = pairs.map(group => group.map(([start, push]) => {
      const mate = position(start, push);
      if (mate.guard) {
        const chess = new Chess(mate.check.after);
        expect(chess.isAttacked(mate.pawn.from, mate.check.color)).toBe(true);
        expect(mate.why).toContain(mate.guard);
      }
      return [mate.check.color, !!mate.guard];
    }));
    expect(groups).toEqual([
      [["w", false], ["w", false]],
      [["b", false], ["b", false]],
      [["w", true], ["w", true]],
      [["b", true], ["b", true]],
    ]);
  });

  it("separates false mate calls and timeouts, keeping only misses for practice", () => {
    const mate = position("6k1/1p3ppp/8/8/8/8/8/R5K1 b", "b6");
    const exit = position("6k1/1p3ppp/8/8/8/8/8/R5K1 b", "h6");
    const result = recap([
      { item: mate, choice: "a8" },
      { item: exit, choice: "a8" },
      { item: exit, choice: "h7" },
      { item: mate, choice: null },
      { item: exit, choice: "f7" },
    ]);
    expect(result).toEqual({
      correct: 2, missed: [exit, mate, exit], timeouts: 1, falseMates: 1,
      breakdown: "Mates spotted 1/2 · Exits found 1/3",
    });
    expect(recap([{ item: exit, choice: "h7" }]).breakdown).toBe("Exits found 1/1");
  });
});
