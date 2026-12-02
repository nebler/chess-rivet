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

  it("reports a thrown win and the move that stalemated", () => {
    const pgn = '[SetUp "1"]\n[FEN "k7/8/2K5/2Q5/8/8/8/8 w - - 0 1"]\n\n1. Qb6 1/2-1/2';
    expect(inspect(pgn, [700, 0], { result: "draw", termination: "stalemate" }))
      .toEqual(expect.arrayContaining([
        expect.objectContaining({ kind: "thrown-win", ply: 0 }),
        expect.objectContaining({ kind: "stalemate", ply: 0 }),
      ]));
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
