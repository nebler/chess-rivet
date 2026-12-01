export const DAY_MS = 86_400_000;
const intervals = [1, 3, 7, 14] as const;

export function nextDue(previous: number, clean: boolean, now: number) {
  const streak = clean ? Math.min(previous + 1, intervals.length) : 0;
  return { streak, dueAt: now + intervals[Math.max(0, streak - 1)]! * DAY_MS };
}
