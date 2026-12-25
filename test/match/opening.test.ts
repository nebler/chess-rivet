import { describe, expect, it } from "vitest";
import { chosenOpening, openingForToday, preparedLines, reportedMistakes } from "../../src/actors/match/opening.ts";
import { matchPlan } from "../../src/actors/match/style.ts";
import { openingBook } from "../../src/domain/opening-book.ts";
import type { OpeningReport } from "../../src/domain/opening.ts";
import { matchCopy } from "../../src/web/rematch/planCopy.ts";
import { openingUrl, readOpening } from "../../src/web/rematch/opening.ts";

const englund = chosenOpening(["d2d4", "e7e5"], "white")!;
const game = (gameId: string, moves: string, color: "white" | "black" = "white") => ({ gameId, color, pgn: moves + " *" });

describe("lines prepared for a chosen opening", () => {
  const games = [
    game("a", "1. d4 e5 2. dxe5 Nc6 3. Nf3 Qe7 4. Bf4 Qb4+"),
    game("b", "1. d4 e5 2. dxe5 Nc6 3. Nf3 Qe7 4. Bf4 a6"),
    game("other", "1. d4 d5 2. c4 e6 3. Nc3 Nf6 4. Bg5 Be7"),
  ];

  it("leads to the positions where the player went wrong, the most frequent first", () => {
    const lines = preparedLines(englund, "white", [
      { gameId: "a", ply: 6, times: 1 }, { gameId: "b", ply: 6, times: 1 }, { gameId: "a", ply: 4, times: 1 },
      { gameId: "other", ply: 6, times: 9 }, { gameId: "gone", ply: 6, times: 9 },
    ], games);
    expect(lines.map(({ moves, gamesSeen }) => [moves.join(" "), gamesSeen])).toEqual([
      ["d2d4 e7e5 d4e5 b8c6 g1f3 d8e7", 2], ["d2d4 e7e5 d4e5 b8c6", 1],
    ]);
    expect(lines.every(line => line.prepared && line.color === "white")).toBe(true);
  });

  it("ignores mistakes with the other color, inside the opening itself, and late in the game", () => {
    expect(preparedLines(englund, "black", [{ gameId: "a", ply: 6, times: 1 }], games)).toEqual([]);
    expect(preparedLines(englund, "white", [{ gameId: "a", ply: 2, times: 1 }, { gameId: "a", ply: 40, times: 1 }], games)).toEqual([]);
  });

  it("reads the leaks of a finished report only", () => {
    expect(reportedMistakes({ pending: true, checked: 1, total: 2 }, "white")).toEqual([]);
    const report = { openings: [
      { color: "white", leak: { gameId: "a", ply: 6, times: 3 } }, { color: "black", leak: { gameId: "b", ply: 5, times: 2 } }, { color: "white", leak: null },
    ] } as unknown as OpeningReport;
    expect(reportedMistakes(report, "white")).toEqual([{ gameId: "a", ply: 6, times: 3 }]);
    // The report can bring the moves along; then no game has to be read.
    expect(preparedLines(englund, "white", [{ gameId: "x", ply: 4, times: 5, moves: ["d2d4", "e7e5", "d4e5", "d7d6"] }], [])
      .map(({ moves }) => moves.at(-1))).toEqual(["d7d6"]);
  });

  it("tells the player what the plan is", () => {
    const openingTargets = preparedLines(englund, "white", [{ gameId: "a", ply: 6, times: 3 }], games);
    const plan = matchPlan({ style: { version: 1, generation: 1, minGamesForStyleChange: 2, aggression: 0.5, openingTargets,
      targetPatterns: [{ exploit: "fork", kind: "blunder", patternKey: "fork", gamesSeen: 4, occurrences: 4, weight: 1 }] } }, "white")!;
    expect(plan.id).toBe("opening");
    expect(matchCopy(plan)).toEqual({ text: "It heads for a position where you went wrong before.", counter: "", label: "Nemesis plan" });
  });
});

it("reads only addresses that describe a playable start", () => {
  const read = (search: string) => readOpening(new URLSearchParams(search));
  const opening = { moves: ["e2e4", "c7c5", "g1f3"], color: "black" } as const;
  expect(read(openingUrl({ ...opening, moves: [...opening.moves] }).split("?")[1]!)).toEqual(opening);
  for (const bad of ["opening=", "opening=e2e5&color=white", "opening=e2e4", "opening=e2e4&color=red", "opening=e2e4..e7e5&color=white",
    "opening=<b>&color=white", "opening=" + Array(60).fill("g1f3").join(".") + "&color=white"]) {
    expect(read(bad), bad).toBeNull();
  }
});

it("starts a game from every line of the book, with its name", () => {
  // A sample: all 3865 take half a minute.
  const { lines } = openingBook();
  for (const { moves, name } of lines.filter((_, at) => at % 60 === 0)) {
    expect(chosenOpening(moves, "white"), name).toEqual({ moves, name });
    expect(readOpening(new URLSearchParams(openingUrl({ moves, color: "black" }).split("?")[1]!)), name).not.toBeNull();
  }
  expect(Math.max(...lines.map(({ moves }) => moves.length))).toBeLessThanOrEqual(40);
});

it("starts an opening that ends in mate where the player can still give it, or avoid it", () => {
  const fool = ["f2f3", "e7e5", "g2g4", "d8h4"], name = "Barnes Opening: Fool's Mate";
  expect(chosenOpening(fool, "black")).toEqual({ moves: fool.slice(0, 3), name });
  expect(chosenOpening(fool, "white")).toEqual({ moves: fool.slice(0, 2), name });
  expect(readOpening(new URLSearchParams(openingUrl({ moves: fool, color: "white" }).split("?")[1]!))).toEqual({ moves: fool, color: "white" });
  const cadet = openingBook().lines.find(line => line.name.includes("Sea-Cadet Mate"))!.moves;
  expect(chosenOpening(cadet, "white")!.moves).toHaveLength(18);
  // Black could still leave the queen alone; one move later the mate can't be stopped.
  expect(chosenOpening(cadet, "black")!.moves).toHaveLength(15);
  expect(chosenOpening(["e2e5"], "white")).toBeNull();
});

it("heads for one weak spot of this colour and not for the one of the latest games", () => {
  const line = (moves: string[], color: "white" | "black" = "white", weight = 1) =>
    ({ name: "opening", color, moves, gamesSeen: 1, weight, behavior: "", prepared: true });
  const italian = line(["e2e4", "e7e5", "g1f3", "b8c6"]), london = line(["d2d4", "d7d5"]), other = line(["c2c4", "e7e5"], "black");
  const all = [italian, london, other], picks = (random: number) => openingForToday(all, "white", [], () => random);
  expect(picks(0)).toEqual([italian]);
  expect(picks(0.9)).toEqual([london]);
  expect(openingForToday(all, "white", [[...italian.moves, "f1c4"]], () => 0)).toEqual([london]);
  expect(openingForToday([other], "white", [])).toEqual([]);
});
