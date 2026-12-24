import { describe, expect, it } from "vitest";
import { compare, defaultPracticeTheme, groupGames, hangingTrend, heroComparisonTheme, topTheme } from "../../src/web/progress/summary.ts";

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
    expect(compare(row(5, 4, 0))).toMatchObject({ direction: "fewer", clear: false, small: true });
  });
  it("does not call one game in thirty a change", () => {
    expect(compare(row(30, 21, 20))).toMatchObject({ direction: "fewer", clear: false });
    expect(compare(row(30, 21, 13))).toMatchObject({ direction: "fewer", clear: true });
    // Every game or no game on both sides has no spread at all.
    expect(compare(row(30, 30, 30))).toMatchObject({ direction: "same", clear: false });
  });
});

describe("hangingTrend", () => {
  const side = (games: number, count: number) => ({ games, count });
  const ten = (latest: [number, number], prior: [number, number]) => ({ size: 10, latest: side(...latest), prior: side(...prior) });
  it("compares two full windows, the largest that both sides fill", () => {
    const thirty = { size: 30, latest: side(30, 20), prior: side(30, 45) };
    expect(hangingTrend([ten([10, 6], [10, 7]), thirty])).toEqual({ kind: "compare", games: 30, latest: 20, prior: 45, direction: "fewer" });
    expect(hangingTrend([ten([10, 25], [10, 9]), { ...thirty, prior: side(12, 9) }])).toEqual(
      { kind: "compare", games: 10, latest: 25, prior: 9, direction: "more" });
  });
  it("does not call a gap chance often makes a change", () => {
    expect(hangingTrend([ten([10, 12], [10, 14])])).toMatchObject({ direction: "same" });
    expect(hangingTrend([ten([10, 0], [10, 0])])).toMatchObject({ direction: "same" });
  });
  it("says how many games are missing instead of comparing uneven groups", () => {
    expect(hangingTrend([ten([6, 8], [0, 0])])).toEqual({ kind: "wait", games: 6, count: 8, needed: 14 });
    expect(hangingTrend([ten([10, 12], [9, 14])])).toMatchObject({ kind: "wait", needed: 1 });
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
