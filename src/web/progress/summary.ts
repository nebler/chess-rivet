import type { PlayerProgress, ProgressCounts, ThemeRecurrence } from "../../progress/query.ts";

/** Each side of a before/after comparison needs this many reviewed games. */
export const MIN_GAMES_PER_SIDE = 5;
/** Below this many games per side the comparison names no direction and carries a small-sample warning. */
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
    // Somebody who looks every day would sooner or later see a change in five games that is only luck.
    clear: n >= SMALL_SAMPLE && beyondChance(change, 2 * n * share * (1 - share)), small: n < SMALL_SAMPLE,
  };
}

type Windows = NonNullable<PlayerProgress["evidence"]>["windows"];
export type HangingTrend =
  | { kind: "wait"; games: number; count: number; needed: number }
  | { kind: "compare"; games: number; latest: number; prior: number; direction: "fewer" | "more" | "same" };

/**
 * Pieces left hanging in the latest games against as many games before them: the largest window that
 * both sides fill. Lessons can't answer this, because a game saves at most two of them.
 */
export function hangingTrend(windows: Windows): HangingTrend {
  const full = windows.filter(w => w.latest.games === w.size && w.prior.games === w.size).at(-1);
  if (!full) {
    const smallest = windows[0]!;
    const { games, count } = smallest.latest;
    return { kind: "wait", games, count, needed: 2 * smallest.size - games - smallest.prior.games };
  }
  const { size: games, latest: { count: latest }, prior: { count: prior } } = full;
  return { kind: "compare", games, latest, prior,
    direction: !beyondChance(latest - prior, latest + prior) ? "same" : latest < prior ? "fewer" : "more" };
}

/** What the games in a group are called. Only Chess.com groups are rated; Nemesis practice never is. */
export function groupGames(selection: string): string {
  return selection === "rematch" ? "Nemesis games" : `rated ${selection} games`;
}

/** The theme whose before/after comparison the hero already shows, if there are games on both sides. */
export function heroComparisonTheme(data: Pick<PlayerProgress, "totals" | "recurrence">): string | undefined {
  const top = topTheme(data.totals);
  return top && data.recurrence?.some(row => row.theme === top.theme && compare(row).kind !== "waiting") ? top.theme : undefined;
}

/** The before/after details open on a theme the hero is not already showing, when there is one. */
export function defaultPracticeTheme(rows: Pick<ThemeRecurrence, "theme">[], shown?: string): string | undefined {
  return (rows.find(row => row.theme !== shown) ?? rows[0])?.theme;
}
