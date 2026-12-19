import { it, expect } from "vitest";
import { Chess } from "chess.js";
import { scan } from "../../src/web/coach/scan.ts";
import { another, groupSpots } from "../../src/web/coach/personal.ts";
import { coachResult } from "../../src/domain/coach.ts";
const game = {
  gameId: "one",
  color: "black",
  result: "win",
  timeClass: "blitz",
  opponent: "Example",
  rated: true,
  pgnHash: "a".repeat(64),
  pgn: "1. f3 e5 2. g4 Nc6 3. a3 Qh4#",
} as const;
it("distinguishes a missed mate in a win from the move played, and persists the generated id", () => {
  const a = scan(game);
  const m = a.insights.find((i) => i.concept === "mate-in-one")!;
  expect(m).toMatchObject({ outcome: "missed", answers: ["h4"], played: "Nc6", recorded: 0, ply: 3 });
  const b = new Chess(m.fen);
  b.move(m.steps[0]!.san);
  expect(b.isCheckmate()).toBe(true);
  const attempt = {
    id: m.id,
    at: 1,
    seconds: 0,
    plan: true,
    move: true,
    finish: null,
    hint: false,
    revealed: false,
  };
  expect(coachResult(attempt)).toEqual(attempt);
  expect(coachResult({ ...attempt, id: m.id + "/" })).toBeNull();
  expect(scan({ ...game, color: "white" }).insights.some((i) => i.concept === "mate-in-one")).toBe(false);
});
it("reserves a different, unseen board for transfer and does not inflate concept counts", () => {
  const games = [
    scan(game),
    scan({ ...game, gameId: "two", pgnHash: "b", pgn: "1. f3 e5 2. g4 Qh4#" }),
    scan({ ...game, gameId: "three", pgnHash: "c", result: "draw", pgn: "1. f4 e6 2. g4 Qh4#" }),
  ];
  const group = groupSpots(games, new Map()).find((g) => g[0]?.item.concept === "mate-in-one")!;
  expect(group).toHaveLength(3);
  expect(group[0]!.item.outcome).toBe("missed");
  expect(another(group, group[0]!, new Map())?.game.gameId).toBe("three");
  expect(group[2]!.item.recorded).toBe(1);
});

it("teaches the pawn's other job in a real kingside capture without grading the pawn move", () => {
  const fen = "3r1rk1/2p1qp2/p3p1pp/1p2P1P1/b2R1P2/2P1P3/PP2Q3/2K2B1R w - - 0 20";
  function example(f: string, san: string) {
    const b = new Chess(f);
    b.move(san);
    return scan({ ...game, color: "white", pgn: b.pgn() }).insights.find(
      (i) => i.concept === "supported-entry",
    );
  }
  const item = example(fen, "gxh6")!;
  expect(item).toMatchObject({ answers: ["g5"], alternative: "gxh6", outcome: "example", recorded: 0 });
  expect(item.steps[0]).toMatchObject({ san: "Rxh6", marks: ["h1h6", "g5h6", "h6"] });
  expect(example(fen, "Rxh6")?.recorded).toBe(1);
  expect(example(fen.replace("B1R", "B2"), "gxh6")).toBeUndefined();
  expect(example(fen.replace("3r1rk1", "3r2kr"), "gxh6")).toBeUndefined();
});
