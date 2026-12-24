import { it, expect } from "vitest";
import { evidence, type EvidenceGame } from "../../src/progress/evidence.ts";

it("keeps consecutive windows independent of early practice and never infers success from a clean game", () => {
  const games: EvidenceGame[] = Array.from({ length: 24 }, (_, i) => ({
    gameId: String(i), at: 24 - i, opponent: "rival", hanging: i < 10 ? 1 : 2, chances: [],
  }));
  const trained = [{ theme: "hangingPiece", startedAt: 3500 }];
  const miss = { ply: 2, moveNumber: 2, san: "Rf3", task: "save", theme: "hangingPiece", handled: false } as const;
  games[22]!.chances.push(miss);
  games[21]!.chances.push({ ...miss, handled: true }); // Same second as practice.
  games[0]!.chances.push({ ...miss, task: "take", handled: true });
  const result = evidence(games, trained, 30);
  expect(result.windows[0]).toEqual({ size: 10, latest: { games: 10, count: 10 }, prior: { games: 10, count: 20 } });
  expect(result.examples).toHaveLength(0);
  games[3]!.chances.push({ ...miss, handled: true });
  expect(evidence(games, trained, 30).examples).toMatchObject([{
    original: { gameId: "22", ply: 2 }, later: { gameId: "3", handled: true }, opportunities: 1,
  }]);
});
