import { expect, it } from "vitest";
import { firstPly, thrownAway } from "../../src/web/review/first.ts";

type Grade = "good" | "mistake" | "blunder";
/** Twelve moves of a game by White, with the losses given per ply. */
function game(losses: Record<number, number>, extra: { termination?: string; result?: "win" | "loss" | "draw"; end?: number; primary?: number | null } = {}) {
  const moves = Array.from({ length: 12 }, (_, ply) => ({
    color: ply % 2 ? "black" as const : "white" as const, loss: losses[ply] ?? 0,
    grade: ((losses[ply] ?? 0) >= 20 ? "blunder" : losses[ply] ? "mistake" : "good") as Grade, whiteAfter: extra.end ?? 20,
  }));
  const ranked = Object.keys(losses).map(Number).filter(ply => ply % 2 === 0).toSorted((a, b) => losses[b]! - losses[a]!);
  return { ownerColor: "white" as const, result: extra.result ?? "loss", termination: extra.termination ?? "checkmated", moves, summary: { ranked, primary: extra.primary ?? null } };
}

it("opens on the clock when the game was lost by it and not on the board", () => {
  const won = game({ 4: 12 }, { termination: "timeout", end: 95 });
  expect(firstPly(won, new Set())).toBe(11);
  expect(thrownAway(won)?.text).toBe("Your time ran out, but on the board you were winning. Your win chance was 95%.");
  expect(thrownAway(game({}, { termination: "resigned", end: 86 }))?.title).toBe("You resigned");
  // Behind on the board too: then a move decided it.
  expect(firstPly(game({ 4: 12 }, { termination: "timeout", end: 30 }), new Set())).toBe(4);
  expect(thrownAway(game({}, { termination: "timeout", end: 95, result: "win" }))).toBeNull();
});

it("opens on the biggest mistake with a reason, and never on a small slip because it can be practised", () => {
  expect(firstPly(game({ 2: 40, 6: 12 }, { primary: 6 }), new Set())).toBe(2);
  expect(firstPly(game({ 2: 40, 6: 35 }, { primary: 6 }), new Set())).toBe(6);
  expect(firstPly(game({ 2: 40, 6: 12 }), new Set([2]))).toBe(6);
  expect(firstPly(game({ 2: 40, 6: 12 }), new Set([2, 6]))).toBe(2);
});

it("without a mistake of your own opens on what they gave you, else on the end", () => {
  expect(firstPly(game({ 3: 15, 7: 44 }, { result: "win" }), new Set())).toBe(7);
  expect(firstPly(game({}, { result: "draw" }), new Set())).toBe(11);
});
