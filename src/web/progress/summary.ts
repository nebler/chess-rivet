import type { PlayerProgress, ProgressCounts, ThemeRecurrence } from "../../progress/query.ts";

/** Each side of a before/after comparison needs this many reviewed games. */
export const MIN_GAMES_PER_SIDE = 5;
/** Below this many games per side the comparison carries a small-sample warning. */
export const SMALL_SAMPLE = 10;

export type TopTheme = {
  theme: string;
  /** Flagged moments with this theme. */
  count: number;
  /** All flagged moments, including uncategorized ones. */
  moments: number;
  gamesReviewed: number;
  tied: boolean;
};

/** The most frequent named theme across all reviewed games in the group. Uncategorized moments never lead. */
export function topTheme(totals: ProgressCounts): TopTheme | undefined {
  const ranked = Object.entries(totals.byMotif)
    .filter((entry): entry is [string, number] => entry[0] !== "untagged" && (entry[1] ?? 0) > 0)
    .sort(([a, aCount], [b, bCount]) => bCount - aCount || a.localeCompare(b));
  const [first, second] = ranked;
  if (!first) return;
  return { theme: first[0], count: first[1], moments: totals.moments, gamesReviewed: totals.gamesReviewed, tied: second?.[1] === first[1] };
}

export type Comparison =
  | { kind: "waiting"; availableBefore: number; availableAfter: number }
  | { kind: "few"; n: number; before: number; after: number }
  | { kind: "compare"; n: number; before: number; after: number; direction: "fewer" | "more" | "same"; clear: boolean; small: boolean };

/**
 * Is a gap between two equal samples bigger than chance alone usually makes? `spread` is the
 * variance of the difference if nothing had changed. 1.64 standard errors is a 90% range.
 */
const beyondChance = (gap: number, spread: number) => Math.abs(gap) > 1.64 * Math.sqrt(spread);

/** How a theme's before/after row can be read honestly. */
export function compare(row: ThemeRecurrence): Comparison {
  const n = row.gamesPerSide;
  if (!n) return { kind: "waiting", availableBefore: row.availableBefore, availableAfter: row.availableAfter };
  if (n < MIN_GAMES_PER_SIDE) return { kind: "few", n, before: row.beforeAffected, after: row.afterAffected };
  const change = row.afterAffected - row.beforeAffected;
  const share = (row.afterAffected + row.beforeAffected) / (2 * n);
  return {
    kind: "compare", n, before: row.beforeAffected, after: row.afterAffected,
    direction: change === 0 ? "same" : change < 0 ? "fewer" : "more",
    clear: beyondChance(change, 2 * n * share * (1 - share)), small: n < SMALL_SAMPLE,
  };
}

export type RecentTrend =
  | { kind: "none" }
  | { kind: "needs-more"; needed: number; games: number }
  | { kind: "compare"; games: number; latest: number; previous: number; direction: "fewer" | "more" | "same"; clear: boolean };

/**
 * Latest window against the window before it. The server only sends `previous` when the selection
 * asks for it; it only counts as a comparison when it holds exactly as many games as the latest window.
 */
export function recentTrend(data: Pick<PlayerProgress, "lastGames" | "previous" | "totals">, games: number): RecentTrend {
  const latest = data.lastGames;
  if (!latest.gamesReviewed) return { kind: "none" };
  const previous = data.previous;
  if (previous && previous.gamesReviewed === games && latest.gamesReviewed === games) {
    const a = latest.moments / games;
    const b = previous.moments / games;
    return { kind: "compare", games, latest: a, previous: b, direction: a === b ? "same" : a < b ? "fewer" : "more",
      clear: beyondChance(latest.moments - previous.moments, latest.moments + previous.moments) };
  }
  const needed = games * 2 - data.totals.gamesReviewed;
  return needed > 0 ? { kind: "needs-more", needed, games } : { kind: "none" };
}

/** Window sizes offered by the "Latest games" select. */
export const WINDOW_SIZES = [10, 30, 50, 100, 500] as const;

/**
 * The largest smaller window that can be compared with the one before it, given how many games are reviewed.
 * Undefined when none fits, so the page can say how far away a comparison is instead of suggesting one.
 */
export function comparableWindow(reviewed: number, games: number, sizes: readonly number[] = WINDOW_SIZES): number | undefined {
  return sizes.filter(size => size < games && size * 2 <= reviewed).at(-1);
}

/** What the games in a group are called. Only Chess.com groups are rated; Nemesis practice never is. */
export function groupGames(selection: string): string {
  return selection === "rematch" ? "Nemesis practice games" : `rated ${selection} games`;
}

/** The theme whose before/after comparison the hero already shows, if any. */
export function heroComparisonTheme(data: Pick<PlayerProgress, "totals" | "recurrence">): string | undefined {
  const top = topTheme(data.totals);
  return top && data.recurrence?.some(row => row.theme === top.theme) ? top.theme : undefined;
}

/** The before/after details open on a theme the hero is not already showing, when there is one. */
export function defaultPracticeTheme(rows: Pick<ThemeRecurrence, "theme">[], shown?: string): string | undefined {
  return (rows.find(row => row.theme !== shown) ?? rows[0])?.theme;
}
