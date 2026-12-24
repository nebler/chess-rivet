import { expect, it } from "vitest";
import { loadMatchStrength, matchStrength, type ListStrengthGames } from "../../src/actors/match/strength.ts";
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
  expect(matchStrength(games)).toEqual({ ownerRating: 1_000, targetElo: 800 });
  expect(matchStrength([])).toEqual({ ownerRating: 1_000, targetElo: 800 });
});

it("starts a little below the player, follows the last eight played rematches and never drops below 100", () => {
  const rematch = (result: ImportedGame["result"]) => game({ provider: "rematch", rated: false, result });
  const abandoned = game({ provider: "rematch", rated: false, pgn: "1. e4 0-1" });
  expect(matchStrength([abandoned, rematch("win"), game()]).targetElo).toBe(800);
  expect(matchStrength([rematch("win"), rematch("win"), game()]).targetElo).toBe(850);
  expect(matchStrength([rematch("loss"), rematch("loss"), game()]).targetElo).toBe(750);
  expect(matchStrength([...Array.from({ length: 10 }, () => rematch("win")), game()]).targetElo).toBe(1_000);
  expect(matchStrength([...Array.from({ length: 10 }, () => rematch("loss")), game({ myRating: 200 })]).targetElo).toBe(100);
  expect(matchStrength([rematch("loss"), rematch("draw"), rematch("win"), game()]).targetElo).toBe(800);
});

it("queries the rapid rating and played rematches independently of 60 newer blitz games", async () => {
  const games = [
    ...Array.from({ length: 60 }, () => game({ timeClass: "blitz", myRating: 650 })),
    ...Array.from({ length: 8 }, () => game({ provider: "rematch", rated: false, pgn: "1. e4 0-1" })),
    game(),
    ...Array.from({ length: 8 }, () => game({ provider: "rematch", rated: false, result: "win" })),
  ];
  const selections: Parameters<ListStrengthGames>[0][] = [];
  const list: ListStrengthGames = async ({ selection, limit, offset = 0 }) => {
    selections.push({ selection, limit, offset });
    const filtered = games.filter((candidate) => selection === "rematch" ? candidate.provider === "rematch"
      : candidate.rated && (selection === "rated" || candidate.timeClass === "rapid"));
    return { games: filtered.slice(offset, offset + limit) };
  };
  expect(matchStrength(games.slice(0, 60))).toEqual({ ownerRating: 650, targetElo: 450 });
  expect(await loadMatchStrength(list)).toEqual({ ownerRating: 1000, targetElo: 1000 });
  expect(selections.map(({ selection, offset }) => [selection, offset]))
    .toEqual([["rated-rapid", 0], ["rematch", 0], ["rematch", 8]]);
});
