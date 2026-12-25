import { expect, it } from "vitest";
import { loadMatchStrength, matchStrength, strengthLimit, type ListStrengthGames } from "../../src/actors/match/strength.ts";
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
  expect(matchStrength(games).ownerRating).toBe(1_000);
  expect(matchStrength(games.slice(1))).toEqual({ ownerRating: 1_000, targetElo: 800 });
  // Measured: about 200 points of head start up to 1400, 350 at 1900.
  expect([400, 1_400, 1_650, 1_900, 2_100].map(myRating => myRating - matchStrength([game({ myRating })]).targetElo))
    .toEqual([200, 200, 275, 350, 350]);
  expect(matchStrength([])).toEqual({ ownerRating: 1_000, targetElo: 800 });
});

const rematch = (result: ImportedGame["result"], opponentRating = 800, overrides: Partial<ImportedGame> = {}) =>
  game({ provider: "rematch", rated: false, result, opponentRating, ...overrides });

it("starts below the player, moves up and down with the results and stays within what it can play", () => {
  const abandoned = rematch("win", 800, { pgn: "1. e4 0-1" });
  expect(matchStrength([abandoned, game()]).targetElo).toBe(800);
  const won = matchStrength([rematch("win"), game()]).targetElo;
  const lost = matchStrength([rematch("loss"), game()]).targetElo;
  expect(won).toBeGreaterThan(880);
  expect(won).toBeLessThan(1_000);
  expect(won - 800).toBe(800 - lost);
  expect(matchStrength([rematch("draw"), game()]).targetElo).toBe(800);
  // Beating a stronger Nemesis says more than beating a weak one.
  expect(matchStrength([rematch("win", 1_200), game()]).targetElo).toBeGreaterThan(won);
  expect(matchStrength(Array.from({ length: 10 }, () => rematch("loss", 100)).concat(game({ myRating: 200 }))).targetElo).toBe(100);
  expect(matchStrength(Array.from({ length: 10 }, () => rematch("win", 2_500)).concat(game({ myRating: 2_400 }))).targetElo).toBe(2_500);
});

it("finds a player who is far better than the rating within a few games, and comes back down as fast", () => {
  const history: ImportedGame[] = [];
  const target = () => matchStrength([...history, game({ myRating: 400 })]).targetElo;
  const steps = [target()];
  for (const result of ["win", "win", "win", "win", "win", "win"] as const) {
    history.unshift(rematch(result, target()));
    steps.push(target());
  }
  expect(steps.every((step, i) => !i || step > steps[i - 1]! + 40)).toBe(true);
  expect(steps[6]! - steps[0]!).toBeGreaterThan(450);
  const top = target();
  for (let i = 0; i < 3; i++) history.unshift(rematch("loss", target()));
  expect(target()).toBeLessThan(top - 150);
});

it("does not count moves that a chosen opening had set up", () => {
  const pgn = '[OpeningPlies "4"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 0-1';
  expect(matchStrength([rematch("loss", 800, { pgn }), game()]).targetElo).toBe(800);
  expect(matchStrength([rematch("loss", 800, { pgn: pgn.replace("0-1", "a6 4. Ba4 Nf6 0-1") }), game()]).targetElo).toBeLessThan(800);
});

it("queries the rapid rating and played rematches independently of 60 newer blitz games", async () => {
  const games = [
    ...Array.from({ length: 60 }, () => game({ timeClass: "blitz", myRating: 650 })),
    ...Array.from({ length: 8 }, () => game({ provider: "rematch", rated: false, pgn: "1. e4 0-1" })),
    game(),
    ...Array.from({ length: 8 }, () => game({ provider: "rematch", rated: false, result: "win", opponentRating: 900 })),
  ];
  const selections: Parameters<ListStrengthGames>[0][] = [];
  const list: ListStrengthGames = async ({ selection, limit, offset = 0 }) => {
    selections.push({ selection, limit, offset });
    const filtered = games.filter((candidate) => selection === "rematch" ? candidate.provider === "rematch"
      : candidate.rated && (selection === "rated" || candidate.timeClass === "rapid"));
    return { games: filtered.slice(offset, offset + limit) };
  };
  expect(matchStrength(games.slice(0, 60))).toEqual({ ownerRating: 650, targetElo: 450 });
  const found = await loadMatchStrength(list);
  expect(found.ownerRating).toBe(1000);
  expect(found.targetElo).toBeGreaterThan(1000);
  expect(selections.map(({ selection, offset }) => [selection, offset]))
    .toEqual([["rated-rapid", 0], ["rated", 0], ["rematch", 0], ["rematch", 10]]);
});

it("does not take an old rapid rating or a daily one for the strength of somebody who plays blitz", () => {
  const year = 365 * 86_400, blitz = game({ timeClass: "blitz", myRating: 1_900, playedAt: 3 * year });
  expect(matchStrength([blitz, game({ myRating: 800, playedAt: year })]).ownerRating).toBe(1_900);
  expect(matchStrength([blitz, game({ myRating: 1_700, playedAt: 2.5 * year })]).ownerRating).toBe(1_700);
  expect(matchStrength([game({ timeClass: "daily", myRating: 2_000, playedAt: 3 * year }), blitz]).ownerRating).toBe(1_900);
  expect(matchStrength([game({ timeClass: "daily", myRating: 1_200 })]).ownerRating).toBe(1_200);
  const bullet = game({ timeClass: "bullet", myRating: 900, playedAt: 4 * year });
  expect(matchStrength([bullet, blitz, blitz]).ownerRating).toBe(1_900);
});

it("finds the strength of a player without a rating faster", () => {
  const first = (result: ImportedGame["result"], ...rated: ImportedGame[]) => matchStrength([rematch(result), ...rated]).targetElo;
  expect(first("loss")).toBeLessThan(first("loss", game()) - 100);
  expect(first("win")).toBeGreaterThan(first("win", game()) + 100);
});

it("says when it can get no weaker or no stronger", () => {
  const limit = (myRating: number) => strengthLimit(matchStrength([game({ myRating })]).targetElo);
  expect([100, 250, 1_500, 2_300, 2_800].map(limit)).toEqual(["easiest", "easiest", undefined, undefined, "strongest"]);
  // Somebody below that rating who keeps winning gets there as well.
  expect(strengthLimit(matchStrength(Array.from({ length: 10 }, () => rematch("win", 2_400)).concat(game({ myRating: 2_300 }))).targetElo)).toBe("strongest");
});
