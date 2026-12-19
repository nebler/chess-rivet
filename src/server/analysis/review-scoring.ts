import type { Color, ImportedGame } from "../../domain/types.ts";
import type { ReviewedMove } from "./review-types.ts";

const clamp = (n: number, low: number, high: number) => Math.min(high, Math.max(low, n));
const mean = (values: number[]) => values.reduce((sum, n) => sum + n, 0) / values.length;

// Published formula (without an uncertainty bonus): https://lichess.org/page/accuracy
export function moveAccuracy(drop: number) {
  return drop <= 0 ? 100 : clamp(103.1668 * Math.exp(-0.04354 * drop) - 3.1669, 0, 100);
}

export type AccuracySample = Pick<ReviewedMove, "color" | "whiteBefore" | "whiteAfter" | "loss">;

// Trailing windows over BOTH players, repeating the first window at the start.
// https://github.com/lichess-org/lila/blob/master/modules/analyse/src/main/AccuracyPercent.scala
export function accuracy(moves: readonly AccuracySample[], color: Color) {
  if (!moves.length) return 0;
  const chances = [moves[0]!.whiteBefore, ...moves.map(m => m.whiteAfter)];
  const size = clamp(Math.floor(moves.length / 10), 2, 8);
  let count = 0, total = 0, weights = 0, inverse = 0;
  for (const [i, move] of moves.entries()) {
    if (move.color !== color) continue;
    const end = Math.max(size, i + 2);
    const window = chances.slice(end - size, end);
    const avg = mean(window);
    const weight = clamp(Math.sqrt(mean(window.map(x => (x - avg) ** 2))), 0.5, 12);
    const score = moveAccuracy(move.loss);
    count++;
    total += weight * score;
    weights += weight;
    // A zero score gives an infinite reciprocal, hence a zero harmonic mean.
    inverse += 1 / score;
  }
  return count ? Math.round(5 * (total / weights + count / inverse)) / 10 : 0;
}

// A rough one-standard-error Wilson interval for score (draw = half).
// Invert the average Elo expectation against the actual field at both ends.
export function strength(games: readonly Pick<ImportedGame, "result" | "opponentRating">[]) {
  const n = games.length;
  if (n !== 20) return null;
  const score = games.reduce((sum, g) => sum + (g.result === "win" ? 1 : g.result === "draw" ? 0.5 : 0), 0);
  const center = (score + 0.5) / (n + 1);
  const radius = Math.sqrt(score * (1 - score / n) + 0.25) / (n + 1);
  function rating(target: number) {
    let low = 0, high = 4000;
    while (high - low > 1) {
      const mid = Math.floor((high + low) / 2);
      const expected = mean(games.map(g => 1 / (1 + 10 ** ((g.opponentRating - mid) / 400))));
      if (expected < target) low = mid;
      else high = mid;
    }
    return Math.round(high / 10) * 10;
  }
  // Use the observed score unless it is perfect or zero (no finite Elo solution).
  const performance = score === 0 || score === n ? center : score / n;
  return { low: rating(center - radius), center: rating(performance), high: rating(center + radius) };
}

export type RatingGame = {
  gameId: string;
  timeClass: string | null;
  white: { rating: number | null; accuracy: number };
  black: { rating: number | null; accuracy: number };
};

// Both sides of a game are observations. Swapping them exchanges predictor and
// target and negates the accuracy gap. Thus x and y have identical class means,
// the gap has mean zero, and sum(x * gap) = -sum(y * gap).
function totals() {
  return { n: 0, sum: 0, squares: 0, product: 0, gapSquares: 0, gapRating: 0 };
}
function include(t: ReturnType<typeof totals>, a: number, b: number, gap: number, sign: 1 | -1) {
  t.n += sign * 2;
  t.sum += sign * (a + b);
  t.squares += sign * (a * a + b * b);
  t.product += sign * 2 * a * b;
  t.gapSquares += sign * 2 * gap * gap;
  t.gapRating += sign * (a - b) * gap;
}

/** Leave one entire game out, including the other side for which today's
 * target would be an input. Use those same unseen predictions on screen.
 * Sufficient statistics keep the cost linear for a fixed set of time classes.
 */
export function gameRatings(games: readonly RatingGame[]) {
  const groups = new Map<string | null, ReturnType<typeof totals>>();
  const all = totals();
  const pairs = games.flatMap(({ gameId, timeClass, white, black }) => {
    const a = white.rating, b = black.rating, gap = white.accuracy - black.accuracy;
    if (!a || !b || !Number.isFinite(gap)) return [];
    const group = groups.get(timeClass) ?? totals();
    groups.set(timeClass, group);
    include(group, a, b, gap, 1);
    include(all, a, b, gap, 1);
    return [{ gameId, group, a, b, gap }];
  });
  // Avoid claiming a calibrated tail error on just a handful of games.
  if (pairs.length < 20) return null;
  const variance = all.squares - all.sum ** 2 / all.n;
  if (variance <= 0) return null;

  const estimates = new Map<string, Record<Color, number>>();
  const errors: number[] = [];
  for (const { gameId, group, a, b, gap } of pairs) {
    include(group, a, b, gap, -1);
    include(all, a, b, gap, -1);
    // Least squares with a time-class intercept, shrunk toward the overall
    // intercept by ten games so sparse or unseen classes can borrow strength.
    const center = (g: typeof all) => (g.sum + 20 * all.sum / all.n) / (g.n + 20);
    let offset = 0;
    for (const g of groups.values()) offset += g.sum * center(g);
    const xx = all.squares - offset, xy = all.product - offset;
    const gg = all.gapSquares, gy = all.gapRating;
    // Solve the two normal equations. With no independent gap variation,
    // fall back to opponent alone (or the class mean for a constant field).
    const determinant = xx * gg - gy * gy;
    const opponent = determinant > 1e-8 ? (xy * gg + gy * gy) / determinant : xx > 0 ? xy / xx : 0;
    const accuracyGap = determinant > 1e-8 ? gy * (1 + opponent) / gg : 0;
    const intercept = (1 - opponent) * center(group);
    const predict = (rating: number, diff: number) => Math.max(0, Math.round(intercept + opponent * rating + accuracyGap * diff));
    const white = predict(b, gap), black = predict(a, -gap);
    estimates.set(gameId, { white, black });
    errors.push(Math.abs(a - white), Math.abs(b - black));
    include(group, a, b, gap, 1);
    include(all, a, b, gap, 1);
  }
  errors.sort((a, b) => a - b);
  const n = errors.length;
  const fit = {
    n, mae: mean(errors), r2: 1 - mean(errors.map(e => e * e)) * n / variance,
    // Empirical 90th percentile, rounded outwards to five points.
    range: Math.ceil(errors[Math.ceil(n * 0.9) - 1]! / 5) * 5,
  };
  return { estimates, fit };
}
