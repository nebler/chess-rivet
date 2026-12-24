import { describe, expect, it } from "vitest";
import { evidenceLine, evidenceOf, goalOf, goals, spotRank, tally, whyLine } from "../../src/web/coach/goals.ts";
import { groupSpots } from "../../src/web/coach/personal.ts";
import { scan } from "../../src/web/coach/scan.ts";
import { course } from "../../src/web/coach/course.ts";
import { chapters } from "../../src/web/coach/chapters.ts";
import { homeGames } from "./coach-home-fixture.ts";

const spot = (concept: string, outcome: "missed" | "found" | "example", counted = false, timeClass = "blitz") => ({
  item: { id: concept + outcome, concept, outcome, ...(counted ? { check: { counted, text: "" } } : {}) },
  game: { timeClass },
});

describe("goal evidence", () => {
  it("covers every set position and guided study exactly once", () => {
    expect(goals.map((g) => g.topic).sort()).toEqual([0, 1, 2, 3]);
    const studies = goals.flatMap((g) => g.studies);
    expect(new Set(studies).size).toBe(studies.length);
    for (const id of studies) expect(chapters.some((c) => c.id === id)).toBe(true);
    for (const l of course) expect(goals.some((g) => g.topic === l.topic)).toBe(true);
    expect(goalOf("stalemate-check")?.id).toBe("finish");
    expect(goalOf("central-break")?.id).toBe("london");
  });

  it("confirms a miss only from the engine or the game record", () => {
    expect(evidenceOf(spot("forking-check", "missed").item)).toBe("missed");
    expect(evidenceOf(spot("forking-check", "missed", true).item)).toBe("confirmed");
    expect(evidenceOf(spot("stalemate-check", "missed").item)).toBe("confirmed");
    expect(evidenceOf(spot("central-break", "example").item)).toBe("example");
  });

  it("never lets an example on a goal outrank a proven miss, and prefers the goal between equal evidence", () => {
    const example = spotRank(spot("central-break", "example"), false);
    const offGoalMiss = spotRank(spot("unknown-idea", "missed", true), false);
    const goalMiss = spotRank(spot("forking-check", "missed", true), false);
    expect(offGoalMiss).toBeGreaterThan(example);
    expect(goalMiss).toBeGreaterThan(offGoalMiss);
    // What costs beginners most comes first, before an endgame plan and before a wing attack.
    expect(goals.map(g => g.id)).toEqual(["convert", "finish", "endgame", "london"]);
    expect(spotRank(spot("left-hanging", "example"), false)).toBeGreaterThan(spotRank(spot("endgame-checklist", "missed"), false));
    // Unseen positions always come before ones already answered.
    expect(spotRank(spot("central-break", "example"), false)).toBeGreaterThan(spotRank(spot("stalemate-check", "missed"), true));
  });

  it("describes examples as practice, never as misses", () => {
    const examples = [spot("central-break", "example"), spot("central-break", "example", false, "rapid")];
    expect(evidenceLine(tally(examples))).toBe("2 positions");
    expect(whyLine(examples)).toMatch(/practice position from your games · Goal: London wing pawns$/);
    expect(whyLine(examples)).not.toMatch(/miss/);
    const mixed = [spot("forking-check", "missed", true), spot("forking-check", "missed"), spot("forking-check", "found")];
    expect(evidenceLine(tally(mixed))).toBe("1 mistake · 1 missed chance · 1 chance found · 3 positions");
    const rapid = spot("forking-check", "missed", true, "rapid");
    expect(whyLine([rapid, spot("forking-check", "missed")])).not.toContain("in blitz");
    expect(whyLine(mixed)).toBe("Why this next · 1 mistake in your games, 1 in blitz · Goal: Keep your pieces");
  });

  it("keeps an unseen confirmed miss above a fresh example even after rotating the theme", () => {
    const base = scan(homeGames.stalemate);
    const games = Array.from({ length: 5 }, (_, i) => ({
      ...base, gameId: String(i), timeClass: "rapid" as const,
      insights: base.insights.filter(x => x.concept === "stalemate-check").map(x => ({
        ...x, id: "stale" + i, outcome: i === 4 ? "missed" as const : "example" as const,
      })),
    }));
    const seen = new Set(["stale0", "stale1", "stale2", "stale3"]);
    expect(groupSpots([...games, scan(homeGames.london)], seen)[0]![0]!.item.id).toBe("stale4");
  });

  it("leads with the stalemate from a won position over a London example in real scanned games", () => {
    const games = Object.values(homeGames).map((g) => scan(g));
    // No engine verdicts yet: the tactical claims stay examples, the stalemate is proven by the game.
    const unsettled = games.map((g) => ({
      ...g,
      insights: g.insights.map((i) => (i.concept === "forking-check" || i.concept === "moved-into-attack" ? { ...i, outcome: "example" as const } : i)),
    }));
    const groups = groupSpots(unsettled, new Map());
    expect(groups[0]![0]!.item.concept).toBe("stalemate-check");
    // Once answered, the next unseen idea takes the lead.
    const answered = new Map([[groups[0]![0]!.item.id, {}]]);
    expect(groupSpots(unsettled, answered)[0]![0]!.item.concept).not.toBe("stalemate-check");
  });
});
