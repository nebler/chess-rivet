import { describe, expect, it } from "vitest";
import { comparableWindow, compare, defaultPracticeTheme, groupGames, heroComparisonTheme, recentTrend, topTheme } from "../../src/web/progress/summary.ts";

const counts = (gamesReviewed: number, moments: number, byMotif: Record<string, number> = {}) =>
  ({ gamesReviewed, moments, byKind: {}, byMotif });
const row = (gamesPerSide: number, beforeAffected: number, afterAffected: number) =>
  ({ theme: "fork", startedAt: 0, gamesPerSide, beforeAffected, afterAffected, availableBefore: 40, availableAfter: gamesPerSide });

describe("topTheme", () => {
  it("leads with the most frequent named theme and never with uncategorized moments", () => {
    expect(topTheme(counts(1000, 750, { untagged: 400, fork: 300, pin: 50 }))).toEqual(
      { theme: "fork", count: 300, moments: 750, gamesReviewed: 1000, tied: false });
  });
  it("marks ties and breaks them alphabetically", () => {
    expect(topTheme(counts(10, 4, { pin: 2, fork: 2 }))).toMatchObject({ theme: "fork", tied: true });
  });
  it("is empty without named themes", () => {
    expect(topTheme(counts(0, 0))).toBeUndefined();
    expect(topTheme(counts(5, 3, { untagged: 3, fork: 0 }))).toBeUndefined();
  });
});

describe("compare", () => {
  it("waits when no games follow practice", () => {
    expect(compare(row(0, 0, 0))).toMatchObject({ kind: "waiting", availableBefore: 40 });
  });
  it("refuses a direction below five games per side", () => {
    expect(compare(row(4, 3, 0))).toEqual({ kind: "few", n: 4, before: 3, after: 0 });
  });
  it("reports fewer, same and more with a small-sample flag", () => {
    expect(compare(row(20, 8, 3))).toEqual({ kind: "compare", n: 20, before: 8, after: 3, direction: "fewer", clear: true, small: false });
    expect(compare(row(10, 3, 3))).toMatchObject({ direction: "same", clear: false, small: false });
    expect(compare(row(5, 0, 1))).toMatchObject({ direction: "more", clear: false, small: true });
  });
  it("does not call one game in thirty a change", () => {
    expect(compare(row(30, 21, 20))).toMatchObject({ direction: "fewer", clear: false });
    expect(compare(row(30, 21, 13))).toMatchObject({ direction: "fewer", clear: true });
    // Every game or no game on both sides has no spread at all.
    expect(compare(row(30, 30, 30))).toMatchObject({ direction: "same", clear: false });
  });
});

describe("recentTrend", () => {
  const data = (latest: number, previous?: [number, number], total = 60) => ({
    lastGames: { ...counts(latest, latest / 2), limit: 30 },
    ...(previous && { previous: counts(...previous) }),
    totals: counts(total, 0),
  });
  it("compares equal windows only", () => {
    expect(recentTrend(data(30, [30, 30]), 30)).toEqual({ kind: "compare", games: 30, latest: 0.5, previous: 1, direction: "fewer", clear: true });
    expect(recentTrend({ ...data(30, [30, 46]), lastGames: { ...counts(30, 48), limit: 30 } }, 30)).toMatchObject({ direction: "more", clear: false });
    expect(recentTrend({ ...data(30, [30, 80]), lastGames: { ...counts(30, 48), limit: 30 } }, 30)).toMatchObject({ direction: "fewer", clear: true });
    expect(recentTrend(data(30, [30, 15]), 30)).toMatchObject({ direction: "same" });
    expect(recentTrend(data(30, [20, 5], 50), 30)).toEqual({ kind: "needs-more", needed: 10, games: 30 });
  });
  it("says nothing without reviews or when the server sends no prior window", () => {
    expect(recentTrend(data(0), 30)).toEqual({ kind: "none" });
    expect(recentTrend(data(30, undefined, 90), 30)).toEqual({ kind: "none" });
  });
});

describe("comparableWindow", () => {
  it("suggests the largest smaller window with two full windows of reviews", () => {
    expect(comparableWindow(40, 500)).toBe(10);
    expect(comparableWindow(120, 500)).toBe(50);
    expect(comparableWindow(999, 500)).toBe(100);
  });
  it("suggests nothing when no smaller window fits", () => {
    expect(comparableWindow(12, 100)).toBeUndefined();
    expect(comparableWindow(19, 30)).toBeUndefined();
    expect(comparableWindow(1000, 10)).toBeUndefined();
  });
});

describe("groupGames", () => {
  it("never calls Nemesis practice games rated", () => {
    expect(groupGames("rematch")).toBe("Nemesis practice games");
    expect(groupGames("blitz")).toBe("rated blitz games");
  });
});

describe("before and after details", () => {
  const themed = (theme: string) => ({ ...row(20, 8, 3), theme });
  it("knows which theme the hero already compares", () => {
    const totals = counts(100, 50, { fork: 20, pin: 5 });
    expect(heroComparisonTheme({ totals, recurrence: [themed("pin"), themed("fork")] })).toBe("fork");
    expect(heroComparisonTheme({ totals, recurrence: [themed("pin")] })).toBeUndefined();
    expect(heroComparisonTheme({ totals })).toBeUndefined();
  });
  it("opens on a theme the hero is not showing, falling back to the only one", () => {
    expect(defaultPracticeTheme([themed("fork"), themed("pin")], "fork")).toBe("pin");
    expect(defaultPracticeTheme([themed("fork"), themed("pin")], "pin")).toBe("fork");
    expect(defaultPracticeTheme([themed("fork")], "fork")).toBe("fork");
    expect(defaultPracticeTheme([themed("fork")])).toBe("fork");
    expect(defaultPracticeTheme([])).toBeUndefined();
  });
});
