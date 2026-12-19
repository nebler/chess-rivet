import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import type { GameSummary } from "../../src/domain/game-sheet.ts";
import { MOMENT_MOTIFS, type MomentRecord } from "../../src/domain/types.ts";
import { takeawayText } from "../../src/web/games/copy.ts";
import { practiceReason, queueText } from "../../src/web/practice.ts";
import { annotation } from "../../src/web/games/dom.ts";
import { symbolFor, symbolLabel } from "../../src/web/symbols.ts";
import { cause, gameMistakes, gradeMarks, gradeName, mistakeCounter, reviewMistakes, mistakeLabel, mistakeTheme, themeLabel, vocab } from "../../src/web/vocab.ts";

it("keeps the static navigation in sync with the vocabulary", () => {
  const page = readFileSync(new URL("../../src/web/index.html", import.meta.url), "utf8");
  const links = [...page.matchAll(/<a href="([^"]+)">([^<]+)<\/a>/g)];
  const labels = Object.fromEntries(links.map(([, href, label]) => [href, label]));
  expect(labels).toMatchObject({
    "/games": vocab.games, "/review": vocab.review, "/drills?mode=coach": vocab.coach,
    "/drills": vocab.practice, "/rematch": vocab.nemesis, "/analysis": vocab.lessons, "/progress": vocab.progress,
  });
  expect(links.filter(([, , label]) => label === "Review").map(([, href]) => href)).toEqual(["/review"]);
});

it("uses the same words for themes in game lists and puzzle badges", () => {
  for (const motif of MOMENT_MOTIFS) {
    // Different endgames share one icon. Their names still distinguish the pieces.
    if (symbolFor(motif) === motif) expect(symbolLabel[motif]).toBe(themeLabel(motif));
  }
  expect(themeLabel("defensiveMove")).toBe("Stopping a threat");
  expect(mistakeTheme("defensiveMove")).toBe("Didn’t stop a threat");
  expect(["hangingPiece", "skewer", "deflection", "discoveredAttack"].map(themeLabel))
    .toEqual(["Hanging piece", "Skewer", "Deflection", "Discovered attack"]);
});

it("labels a saved move with its grade and keeps the reason separate", () => {
  const move = { ply: 30, moveNumber: 16, san: "Qg5", before: 47, after: 6, grade: "blunder" } as const;
  const summary: GameSummary = {
    revision: "example", mistakes: 1, blunders: 1, turningPoints: [30],
    practice: [30], lessons: [30], primary: 30, ranked: [30], biggest: 30,
    moves: [move], lessonMoves: [move],
  };
  const pick = { ...summary, turningPoints: [], moves: [], ranked: [], biggest: null, mistakes: 0, blunders: 0,
    lessonMoves: [{ ...move, grade: "inaccuracy" as const }] };
  expect(gameMistakes(pick)).toBe("No mistakes");
  expect(gameMistakes({ ...pick, mistakes: 2 })).toBe("2 mistakes");
  expect(annotation({ kind: "blunder", ply: 30 }, pick)).toBe("?!");
  expect(mistakeLabel("blunder", 30, pick)).toBe("Inaccuracy");
  expect(annotation({ kind: "missed-tactic", ply: 30 }, summary)).toBe("??");
  expect(cause.piece).toBe(themeLabel("hangingPiece"));
  expect(gradeMarks["missed-win"]).toBe("⬟");
  expect(gradeName.inaccuracy).toBe("Inaccuracy");
  expect(mistakeLabel("blunder", 30, summary)).toBe("Blunder");
  expect(gradeName["missed-win"]).toBe("Missed win");
  expect(cause.slip).toBe("Lost a winning position");
  expect(gameMistakes(summary)).toBe("1 mistake, 1 turning point");
  const older = { ...summary, mistakes: 2, practice: [5, 30], moves: [{ ...move, ply: 13 }, move] };
  expect(gameMistakes(older)).toBe("2 mistakes, 1 turning point");
  expect(gameMistakes({ ...older, turningPoints: [13, 30] })).toBe("2 mistakes, 2 turning points");
  expect(mistakeLabel("missed-threat", 30, summary)).toBe(gradeName.blunder + " · missed threat");
  expect(mistakeLabel("missed-threat", 20, summary)).toBe(cause.threat);
  expect(mistakeLabel("missed-threat", 30, null)).toBe(cause.threat);
});

it("shows the next counted move before, between and after mistakes", () => {
  const moves = [
    { ply: 20, moveNumber: 11, san: "f3", before: 95, after: 64, grade: "blunder" },
    { ply: 30, moveNumber: 16, san: "Qg5", before: 80, after: 58, grade: "missed-win" },
  ] as const;
  expect(mistakeCounter(moves, -1)).toBe("Next mistake 1 of 2 · Move 11");
  expect(mistakeCounter(moves, 20)).toBe("Mistake 1 of 2");
  expect(mistakeCounter(moves, 21)).toBe("Next mistake 2 of 2 · Move 16");
  expect(mistakeCounter(moves, 30)).toBe("Mistake 2 of 2");
  expect(mistakeCounter(moves, 31)).toBe("No more mistakes. Next returns to the first.");
  expect(mistakeCounter([], 0)).toBe("No mistakes");
});

it("distinguishes a subset of mistakes from the practice queue", () => {
  expect(reviewMistakes(8, 3)).toBe("8 mistakes, 3 of them blunders");
  expect(reviewMistakes(1, 1)).toBe("1 mistake, a blunder");
  expect(reviewMistakes(2, 0)).toBe("2 mistakes");
  expect(reviewMistakes(0, 0)).toBe("No mistakes");
  expect(queueText({ waiting: 2, learning: 3, fixed: 1, nextMomentId: null, retryAt: Date.now() + 1000 })).toBe("2 waiting · 3 learning · 1 fixed");
  expect(queueText({ waiting: 0, learning: 1, fixed: 0, nextMomentId: null })).toBe("0 waiting · 1 learning · 0 fixed");
});

it("explains why a position has no alternative to practise", () => {
  const moment: MomentRecord = {
    gameId: "game", momentId: "game:ply:0", revisionId: "r", pgnHash: "pgn", profileId: "profile",
    ply: 0, moveNumber: 1, kind: "mistake", tags: [], patternKey: "mistake", fen: "fixture",
    beforeWin: 50, afterWin: 50, drop: 0, playedUci: "e2e4", playedSan: "e4", bestUci: "e2e4", bestSan: "e4",
    evidence: { classifierVersion: "fixture", cpBefore: 0, cpAfter: 0, mateBefore: null, mateAfter: null,
      bestLine: [{ uci: "e2e4", san: "e4", from: "e2", to: "e4", fen: "fixture" }], punishLine: [] },
  };
  expect(practiceReason(moment)).toBe("You already played the best move.");
  expect(practiceReason({ ...moment, bestUci: null })).toBe("No other move was confirmed for practice.");
  expect(practiceReason({ ...moment, bestUci: "d2d4" })).toBe("No other move was confirmed for practice.");
});

it("updates earlier takeaways without guessing a win percentage", () => {
  expect(takeawayText("You won and still held an advantage of about +2.5 when the game ended after Nf3."))
    .toBe("You were still ahead when the game ended after Nf3.");
  expect(takeawayText("A position worth replaying is move 5. You played Nc3 and lost about 1.5 points of advantage."))
    .toBe("Look at move 5. Your win chance fell after Nc3.");
});
