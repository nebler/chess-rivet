// Lichess puzzle difficulty, independent of the player's chess rating and daily results.
export const START_LEVEL = 1000;
export const MIN_LEVEL = 600;
export const MAX_LEVEL = 2000;

export function nextLevel(level: number, correct: number) {
  const step = correct >= 8 ? 100 : correct <= 4 ? -100 : 0;
  return Math.max(MIN_LEVEL, Math.min(MAX_LEVEL, level + step));
}
