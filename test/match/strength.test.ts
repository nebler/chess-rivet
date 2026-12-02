import { expect, it } from "vitest";
import { matchStrength } from "../../src/actors/match/strength.ts";
import type { ImportedGame } from "../../src/domain/types.ts";

function game(overrides: Partial<ImportedGame> = {}): ImportedGame {
  return {
    gameId: "chesscom:game", provider: "chesscom", externalId: "game", pgnHash: "hash",
    pgn: "1. e4 e5 2. Nf3 Nc6 0-1", playedAt: 1, color: "white", result: "loss",
    termination: "resigned", rated: true, timeControl: "600", timeClass: "rapid",
    myRating: 1_000, opponentRating: 1_100, opponent: "rival", opening: "", url: "",
    ...overrides,
  };
}

it("starts from the latest rated rapid game even when other time classes and rematches are newer", () => {
  const games = [
    game({ provider: "rematch", myRating: 1_800, rated: false }),
    game({ timeClass: "bullet", myRating: 1_500 }),
    game(),
    game({ myRating: 1_700 }),
  ];
  expect(matchStrength(games)).toEqual({ ownerRating: 1_000, targetElo: 1_125 });
  expect(matchStrength([])).toEqual({ ownerRating: 1_000, targetElo: 1_125 });
});

it("adjusts gradually after played rematches and caps the adjustment", () => {
  const rematch = (result: ImportedGame["result"]) => game({ provider: "rematch", rated: false, result });
  const abandoned = game({ provider: "rematch", rated: false, pgn: "1. e4 0-1" });
  expect(matchStrength([abandoned, rematch("win"), game()]).targetElo).toBe(1_125);
  expect(matchStrength([rematch("win"), rematch("win"), game()]).targetElo).toBe(1_155);
  expect(matchStrength([rematch("loss"), rematch("loss"), game()]).targetElo).toBe(1_095);
  expect(matchStrength([...Array.from({ length: 10 }, () => rematch("win")), game()]).targetElo).toBe(1_200);
  expect(matchStrength([rematch("loss"), rematch("draw"), rematch("win"), game()]).targetElo).toBe(1_125);
});
