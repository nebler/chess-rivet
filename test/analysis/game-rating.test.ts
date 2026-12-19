import { describe, expect, it } from "vitest";
import { gameRatings, type RatingGame } from "../../src/server/analysis/review-scoring.ts";

function sample(): RatingGame[] {
  return Array.from({ length: 42 }, (_, i) => {
    const rating = 700 + i * 11;
    const gap = i % 9 - 4;
    return {
      gameId: String(i), timeClass: i % 3 ? "blitz" : "rapid",
      white: { rating: rating + gap * 2, accuracy: 80 + gap },
      black: { rating, accuracy: 80 },
    };
  });
}

describe("game rating", () => {
  it("recovers a known linear relation on held-out games, in both directions", () => {
    const games = sample();
    const model = gameRatings(games)!;
    expect(model.fit).toEqual({ n: 84, mae: 0, range: 0, r2: 1 });
    for (const g of games) expect(model.estimates.get(g.gameId)).toEqual({ white: g.white.rating, black: g.black.rating });
  });

  it("holds both sides out and measures the errors of the displayed estimates", () => {
    const games = sample();
    for (const [i, g] of games.entries()) g.white.rating! += i % 5 * 17;
    const model = gameRatings(games)!;
    const actual = games.flatMap(g => [g.white.rating!, g.black.rating!]);
    const errors = [...model.estimates.values()].flatMap(r => [r.white, r.black]).map((v, i) => Math.abs(v - actual[i]!));
    const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
    const mean = sum(actual) / actual.length;
    expect(model.fit.mae).toBeCloseTo(sum(errors) / errors.length);
    expect(model.fit.r2).toBeCloseTo(1 - sum(errors.map(e => e ** 2)) / sum(actual.map(v => (v - mean) ** 2)));
    expect(errors.filter(e => e <= model.fit.range).length).toBeGreaterThanOrEqual(errors.length * 0.9);
    expect(errors.filter(e => e <= model.fit.range - 5).length).toBeLessThan(errors.length * 0.9);
    games[0]!.white.rating = 2200;
    expect(gameRatings(games)!.estimates.get("0")!.white).toEqual(model.estimates.get("0")!.white);
  });

  it("handles identical accuracies, missing ratings and too little history", () => {
    const games = sample();
    for (const game of games) game.white.accuracy = game.black.accuracy;
    games[0]!.black.rating = null;
    expect(gameRatings(games.slice(0, 20))).toBeNull();
    const model = gameRatings(games)!;
    expect(model.estimates.has("0")).toBe(false);
    expect(model.fit.n).toBe(82);
    expect(Number.isFinite(model.fit.mae)).toBe(true);
    for (const game of games) game.white.rating = game.black.rating = 700;
    expect(gameRatings(games)).toBeNull();
  });
});
