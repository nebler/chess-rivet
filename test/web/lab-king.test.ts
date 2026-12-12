import { expect, it } from "vitest";
import { countText, finish, practice } from "../../src/web/lab/king.ts";
import type { KingHistory, KingPosition } from "../../src/domain/king-practice.ts";

const lesson: KingPosition = {
  color: "white", fen: "7k/5Q2/6K1/8/8/8/8/8 w - - 0 1", mate: "f7e8", played: "f7e6",
  gameId: "old", opponent: "A", playedAt: 1, ply: 0,
};
const game: KingPosition = { ...lesson, gameId: "later", opponent: "B", playedAt: 3, played: "f7g7" };
const history: KingHistory = {
  lesson, later: [game], reviewed: 5,
  before: { chances: 0, converted: 0 }, after: { chances: 2, converted: 1 },
};

it("accepts a mate different from both saved moves without changing the game or counts", () => {
  const snapshot = structuredClone(history);
  const pair = practice(history);
  expect(pair.reason).toBe("");
  expect(pair.lesson).toBe(lesson);
  expect(pair.games).toEqual([game]);
  expect(finish(game.fen, { from: "f7", to: "h7" })).toMatchObject({ mate: true, made: { san: "Qh7#" } });
  expect(finish(game.fen, game.played).mate).toBe(true);
  expect(history).toEqual(snapshot);
});

it("distinguishes underpromotion mate, stalemate and illegal predictions", () => {
  const fen = "7k/P4K1p/8/8/8/8/8/8 w - - 0 1";
  expect(finish(fen, { from: "a7", to: "a8", promotion: "r" }).mate).toBe(true);
  expect(finish(fen, { from: "a7", to: "a8", promotion: "n" }).mate).toBe(false);
  expect(finish(lesson.fen, lesson.played)).toMatchObject({ mate: false, detail: expect.stringContaining("Stalemate") });
  expect(() => finish(lesson.fen, { from: "f7", to: "g5" })).toThrow();
});

it("uses the complete demo pair when the request fails, practice is missing or there is no later game", () => {
  for (const unavailable of [null, { ...history, lesson: null, later: [] }, { ...history, later: [] }]) {
    const pair = practice(unavailable);
    expect(pair.reason).toBeTruthy();
    expect(pair.games).toHaveLength(1);
    const later = pair.games[0]!;
    expect(finish(pair.lesson.fen, pair.lesson.mate)).toMatchObject({
      mate: true, king: "g8", blocked: ["f7", "g7", "h7"], covered: ["f8", "h8"], exits: [],
    });
    expect(finish(later.fen, later.mate)).toMatchObject({
      mate: true, king: "g1", blocked: ["f2", "g2", "h2"], covered: ["f1", "h1"], exits: [],
    });
    const recorded = finish(later.fen, later.played);
    expect(recorded).toMatchObject({ mate: false, check: true, made: { san: "Nf3+" } });
    expect(recorded.exits.sort()).toEqual(["f1", "h1"]);
  }
});

it("does not mistake a legal interposition for a king escape or mate", () => {
  const result = finish("6k1/5ppp/3b4/8/8/8/8/R5K1 w - - 0 1", "a1a8");
  expect(result).toMatchObject({ check: true, exits: [], mate: false });
  expect(result.detail).toContain("B");
});

it("reports game chances, including zero conversions and empty windows", () => {
  expect(countText(history.before)).toBe("No opportunities");
  expect(countText(history.after)).toBe("1 of 2");
  expect(countText({ chances: 5, converted: 0 })).toBe("0 of 5");
});
