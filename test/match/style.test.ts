import { expect, it } from "vitest";
import { matchPlan, resolveMatchStyle } from "../../src/actors/match/style.ts";
import type { NemesisStyle, NemesisWeaknesses } from "../../src/actors/nemesis/update.ts";

const weaknesses: NemesisWeaknesses = {
  version: 1, gamesAnalyzed: 2, countsByKind: {}, lastGameId: "b",
  recentGames: [{ gameId: "b", playedAt: 2 }, { gameId: "a", playedAt: 1 }],
  patterns: {
    "missed-threat:fork": {
      patternKey: "missed-threat:fork", kind: "missed-threat", gameIds: ["a", "b"],
      count: 2, gameCount: 2, recent: [],
    },
  },
};
const style: NemesisStyle = {
  version: 1, generation: 1, minGamesForStyleChange: 2, aggression: 0,
  targetPatterns: [{
    patternKey: "allowed-mate", kind: "allowed-mate", gamesSeen: 3, occurrences: 4, weight: 1,
  }],
};

it("keeps the committed style over legacy evidence and respects an intentionally retired plan", () => {
  const resolved = resolveMatchStyle({ style, weaknesses, bankGames: [] });
  expect(matchPlan(resolved, "white")).toMatchObject({
    id: "allowed-mate", patternKey: "allowed-mate", source: "commit", gamesSeen: 3,
  });
  const retired = resolveMatchStyle({ style: { ...style, targetPatterns: [] }, weaknesses, bankGames: [] });
  expect(matchPlan(retired, "white")).toBeNull();
  expect(matchPlan({ style }, "white")).not.toHaveProperty("source");
});

it("uses old profile patterns only when the profile has no learned generation", () => {
  const resolved = resolveMatchStyle({ style: { ...style, generation: 0 }, weaknesses, bankGames: [] });
  expect(matchPlan(resolved, "white")).toMatchObject({ id: "fork", source: "legacy", gamesSeen: 2 });
  expect(matchPlan(resolved, "white", { planId: "allowed-mate", history: [], uci: "e2e4" })).toBeNull();
});

it("attributes opening moves to a matching bank line, preserving explicit committed opening targets", () => {
  const game = {
    provider: "chesscom", opening: "King's Pawn", color: "white", result: "loss",
    pgn: "1. e4 e5 2. Nf3 Nc6 0-1",
  } as const;
  const bankGames = [game, game];
  const resolved = resolveMatchStyle({ style: null, weaknesses: null, bankGames });
  expect(matchPlan(resolved, "black")).toBeNull();
  const reply = { planId: "opening", history: ["e2e4"], uci: "e7e5" } as const;
  expect(matchPlan(resolved, "white", reply)).toMatchObject({ id: "opening", source: "bank", gamesSeen: 2 });
  expect(matchPlan(resolved, "white", { ...reply, uci: "c7c5" })).toBeNull();
  const sampled = { ...weaknesses, recentGames: [{
    gameId: "a", playedAt: 1, exploits: [], opening: {
      name: game.opening, color: game.color, moves: ["e2e4", "e7e5", "g1f3", "b8c6"], lost: true, missedInOpening: false,
    },
  }] };
  const fallback = resolveMatchStyle({ style, weaknesses: sampled, bankGames });
  expect(matchPlan(fallback, "white", reply)).toMatchObject({ source: "bank", gamesSeen: 2 });
  const retired = resolveMatchStyle({ style: { ...style, openingTargets: [] }, weaknesses: sampled, bankGames });
  expect(matchPlan(retired, "white", reply)).toBeNull();
  const committed = resolveMatchStyle({ style: resolved.style, weaknesses: sampled, bankGames });
  expect(matchPlan(committed, "white", reply)).toMatchObject({ source: "commit" });
});
