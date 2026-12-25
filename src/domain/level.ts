/**
 * How demanding the app is for a player. A rating only says where to start: exercises that can be scored
 * follow the results from there, because a low blitz rating can hide a good eye.
 */
export type Level = 0 | 1 | 2 | 3;
/** Chess.com ratings at which the next level starts. */
export const LEVEL_FROM = [0, 700, 1200, 1700] as const;

export function levelOf(rating: number | null | undefined): Level {
  if (!rating || !Number.isFinite(rating)) return 0;
  return rating >= LEVEL_FROM[3] ? 3 : rating >= LEVEL_FROM[2] ? 2 : rating >= LEVEL_FROM[1] ? 1 : 0;
}
