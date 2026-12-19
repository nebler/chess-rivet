import { expect, it } from "vitest";
import { costliestMove, costliestNote, noMistakesFound, noTurningPoint, smallCost, vocab } from "../../src/web/vocab.ts";
import { withoutUnprovenSlips } from "../../src/server/analysis/lesson-fact.ts";
import type { GameSheet } from "../../src/domain/game-sheet.ts";
import type { MomentRecord } from "../../src/domain/types.ts";

/**
 * A game without a turning point still opens on a move: its costliest counted mistake. The page
 * used to say "No mistake was confirmed · this move cost the most", next to a mistake counter
 * that said otherwise. And a lesson on an uncounted move read "X gave up a little: win chance
 * A% → B%", even when it gave up nothing.
 */
it("says a game has no turning point and that this is the costliest move, never that no mistake was found", () => {
  expect(noTurningPoint).toBe(`No ${vocab.turningPoint.toLowerCase()} in this game.`);
  expect(costliestMove).toBe("This is your costliest move.");
  expect(costliestNote).toBe("No turning point in this game. This is your costliest move.");
  for (const text of [noTurningPoint, costliestMove, costliestNote, noMistakesFound]) expect(text).not.toMatch(/confirmed|ungraded|·|→/i);
  // Only a game with no counted move at all says so.
  expect(noMistakesFound).toBe("No mistakes found in this game.");
});

it("gives an uncounted move its two numbers in plain words, and only says it cost something when it did", () => {
  expect(smallCost("Kf2", 85, 81)).toBe("Kf2 cost a little win chance: 85% before, 81% after.");
  expect(smallCost("Kf2", 85, 85)).toBe("Kf2 did not cost any win chance: 85% before, 85% after.");
  expect(smallCost("Kf2", 85, 88)).toBe("Kf2 did not cost any win chance: 85% before, 88% after.");
  for (const text of [smallCost("Kf2", 85, 81), smallCost("Kf2", 85, 85)]) {
    expect(text.toLowerCase()).toContain(vocab.winChance.toLowerCase());
    expect(text).not.toMatch(/→|gave up/);
  }
});

it("rewords the bank's stored \"lets the win slip\" for a move that is not counted", () => {
  const move = { ply: 4, san: "Kf2", before: 85, after: 81, grade: "ok" };
  const sheet = { moves: [, , , , move] } as unknown as GameSheet;
  const moment = { ply: 4, kind: "thrown-win", evidence: { explanation: ["Kf2 lets the win slip.", "Qd4 keeps it."] } } as unknown as MomentRecord;
  const body = withoutUnprovenSlips({ moments: [moment], insights: [] }, sheet);
  expect(body.moments[0]!.evidence.explanation).toEqual(["Kf2 cost a little win chance: 85% before, 81% after.", "Qd4 keeps it."]);
  // A counted move keeps the bank's words: there the win did slip.
  const counted = { moves: [, , , , { ...move, grade: "mistake" }] } as unknown as GameSheet;
  expect(withoutUnprovenSlips({ moments: [moment], insights: [] }, counted).moments[0]).toBe(moment);
});
