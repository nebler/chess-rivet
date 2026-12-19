import { describe, expect, it } from "vitest";
import type { GameRecord, PositionEvaluation } from "../../src/domain/types.ts";
import { buildGameInsights, clockSeconds, type InsightMoment } from "../../src/review/insights.ts";
import { extractGamePositions } from "../../src/review/index.ts";

const baseGame: GameRecord = {
  gameId: "fixture", externalId: "fixture", pgnHash: "fixture", pgn: "", provider: "chesscom",
  playedAt: 0, importedAt: 0, reviewPhase: null, momentCount: 0, color: "white", result: "loss",
  termination: "resigned", rated: true, timeControl: "600", timeClass: "rapid",
  myRating: 1000, opponentRating: 1000, opponent: "fixture", opening: "fixture", url: "https://example.test",
};

const evaluate = (cp: number): PositionEvaluation => ({ cp, mate: false, pv: [] });
function inspect(pgn: string, scores: number[], options: Partial<GameRecord> = {}, moments: InsightMoment[] = []) {
  const positions = extractGamePositions(pgn);
  return buildGameInsights({ game: { ...baseGame, pgn, ...options }, ...positions, evaluations: scores.map(evaluate), moments });
}

describe("PGN game insights", () => {
  it("reads each player's remaining clock and accounts for increment before calling a move too fast", () => {
    const pgn = "1. e4 {[%clk 00:03:00.5]} e5 {[%clk 00:02:54]} 2. Bc4 {[%clk 00:02:58]} Nc6";
    expect(extractGamePositions(pgn).clocks).toEqual([180.5, 174, 178, undefined]);
    expect(clockSeconds("[%clk 00:60:00]")).toBeUndefined();
    const makeMoment = (ply: number, playedSan: string): InsightMoment => ({
      ply, playedSan, moveNumber: 1 + ply / 2, kind: "blunder", evidence: { punishLine: [] },
    });
    const insights = inspect(pgn, [20, 20, -20, 20, -20], { timeControl: "180+2" },
      [makeMoment(0, "e4"), makeMoment(2, "Bc4")]);
    expect(insights).toContainEqual(expect.objectContaining({ kind: "too-fast", ply: 0 }));
    expect(insights).not.toContainEqual(expect.objectContaining({ kind: "too-fast", ply: 2 }));
  });

  it("attributes a costly Black move to time trouble using Black's earlier clock", () => {
    const pgn = "1. e4 {[%clk 00:09:25]} e5 {[%clk 00:00:20]} 2. Bc4 {[%clk 00:09:10]} Nc6 {[%clk 00:00:13]}";
    const moment = { ply: 3, playedSan: "Nc6", moveNumber: 2, kind: "blunder", evidence: { punishLine: [] } } satisfies InsightMoment;
    expect(inspect(pgn, [20, 20, -20, 20, 0], { color: "black" }, [moment]))
      .toContainEqual(expect.objectContaining({ kind: "time-pressure", ply: 3 }));
  });

  it.each([["resigned", "resign-in-non-lost"], ["timeout", "flag-in-non-lost"]])(
    "reports %s in a playable position from Black's perspective", (termination, kind) => {
      expect(inspect("1. e4", [20, -50], { color: "black", termination }))
        .toContainEqual(expect.objectContaining({ kind }));
      expect(inspect("1. e4", [20, -400], { color: "black", termination }))
        .not.toContainEqual(expect.objectContaining({ kind }));
    },
  );

  it("points to a lasting disadvantage established by move twelve", () => {
    const pgn = "1. e4 e5 2. Bc4 Nc6";
    const scores = [0, 20, 0, 350, -400];
    expect(inspect(pgn, scores)).toContainEqual(expect.objectContaining({ kind: "opening-loss", ply: 2 }));
  });

  it("gives win chances from the player’s side in summary takeaways", () => {
    expect(inspect("1. e4 e5", [0, 0, 150], { result: "draw", color: "black" })[0]?.explanation)
      .toBe("On move 1 you played e5. Win chance 50% → 37%.");
    expect(inspect("1. e4", [0, -250], { result: "win" })[0]?.explanation)
      .toBe("You won after e4. Your win chance was 72% when the game ended.");
  });

  it("reports a thrown win and the move that stalemated", () => {
    const pgn = '[SetUp "1"]\n[FEN "k7/8/2K5/2Q5/8/8/8/8 w - - 0 1"]\n\n1. Qb6 1/2-1/2';
    expect(inspect(pgn, [700, 0], { result: "draw", termination: "stalemate" }))
      .toEqual(expect.arrayContaining([
        expect.objectContaining({ kind: "thrown-win", ply: 0 }),
        expect.objectContaining({ kind: "stalemate", ply: 0 }),
      ]));
  });

  it("does not call an engine-only slip of a few points a thrown win", () => {
    // White is winning (about 90%), plays a move the engine likes two points less, and later loses the game.
    const pgn = "1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 1-0";
    const scores = [620, -620, 620, -590, 580, -200, -700];
    const slip = (extra: Partial<InsightMoment> = {}, conversion?: "engine" | "tablebase"): InsightMoment => ({
      ply: 2, playedSan: "Nf3", moveNumber: 2, kind: "thrown-win", beforeWin: 91, afterWin: 89,
      evidence: { punishLine: [], explanation: ["Nf3 lets the win slip.", "d4 keeps the winning position."],
        ...(conversion && { conversion: { source: conversion } as never }) }, ...extra,
    });
    // The lesson is still a lesson; the takeaway moves to the move that really gave the lead away (3.Bc4, 90% to 32%).
    const engineOnly = inspect(pgn, scores, { result: "loss" }, [slip({}, "engine")]).filter(i => i.kind === "thrown-win");
    expect(engineOnly).toEqual([{ kind: "thrown-win", ply: 4,
      explanation: "You were winning earlier. After Bc4 on move 3, you lost the lead and never got it back." }]);
    // A counted loss at the lesson, or a tablebase proof, keeps the bank's own words there.
    expect(inspect(pgn, scores, { result: "loss" }, [slip({ afterWin: 70 }, "engine")]).filter(i => i.kind === "thrown-win"))
      .toEqual([{ kind: "thrown-win", ply: 2, explanation: "Nf3 lets the win slip. d4 keeps the winning position." }]);
    expect(inspect(pgn, scores, { result: "loss" }, [slip({}, "tablebase")]).filter(i => i.kind === "thrown-win"))
      .toEqual([{ kind: "thrown-win", ply: 2, explanation: "Nf3 lets the win slip. d4 keeps the winning position." }]);
    // Without any move that cost enough there is no thrown-win takeaway at all.
    expect(inspect(pgn, [620, -620, 620, -590, 580, -570, 560], { result: "draw" }, [slip({}, "engine")]).filter(i => i.kind === "thrown-win")).toEqual([]);
  });

  it("credits a clean rook endgame conversion without any moments", () => {
    const pgn = '[SetUp "1"]\n[FEN "8/1P2K2r/8/8/8/8/1R6/7k w - - 0 1"]\n\n1. Kf6 1-0';
    expect(inspect(pgn, [650, -700], { result: "win" })).toEqual([
      { kind: "conversion", ply: 0, explanation: "You converted the rook endgame from about +6.5." },
    ]);
  });

  it("produces a result insight even when the game ends before the first move", () => {
    expect(inspect('[Result "1/2-1/2"]\n\n1/2-1/2', [0], { result: "draw" }))
      .toEqual([expect.objectContaining({ kind: "game-summary" })]);
  });
});
