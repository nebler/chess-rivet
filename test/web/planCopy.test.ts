import { describe, expect, it } from "vitest";
import { behaviors } from "../../src/bot/strategy.ts";
import { counters, matchCopy, openingCopy, planCopy } from "../../src/web/rematch/planCopy.ts";

describe("Nemesis plan coaching", () => {
  it("uses the same plan and counter even if a saved description has changed", () => {
    for (const id of Object.keys(behaviors) as Array<keyof typeof behaviors>) {
      const copy = matchCopy({ id, behavior: "Old description" });
      expect(copy).toEqual({ text: planCopy[id], counter: counters[id], label: "Nemesis plan" });
    }
  });

  it("does not imply a saved profile or a sample size for a fallback", () => {
    const plan = { id: "fork", behavior: behaviors.fork } as const;
    expect(matchCopy({ ...plan, source: "bank" }).label).toBe("Nemesis plan");
    expect(matchCopy({ ...plan, source: "bank", gamesSeen: 1 }).label).toBe("Nemesis plan · From 1 imported game");
    expect(matchCopy({ ...plan, source: "bank", gamesSeen: 3 }).label).toBe("Nemesis plan · From 3 imported games");
    expect(matchCopy({ ...plan, source: "legacy", gamesSeen: 0 }).label).toBe("Nemesis plan");
    expect(matchCopy({ ...plan, source: "commit", gamesSeen: 1 }).label).toBe("Nemesis plan · From 1 of your games");
  });

  it("keeps the pinned opening and colour in the headline", () => {
    const behavior = "Replay the early moves from your Italian games as black";
    expect(matchCopy({ id: "opening", behavior })).toMatchObject(openingCopy(behavior));
    expect(openingCopy(behavior).text).toBe("It likes to replay the early moves from your Italian games as black.");
  });
});
