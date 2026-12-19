import { Chess } from "chess.js";
import { describe, expect, it } from "vitest";
import { buildGameSheet, gradeLoss, isCounted, moveFact, slowerMate } from "../../src/domain/game-sheet.ts";
import { CHECK_VERSION, claimKey, gap } from "../../src/domain/tactic-check.ts";
import { winPercent, winPercentOfCp, WIN_CHANCE_CP_LIMIT } from "../../src/domain/threats.ts";
import type { Color, MomentRecord, PositionEvaluation } from "../../src/domain/types.ts";
import { playLine } from "../../src/server/analysis/moment-story.ts";

const cp = (value: number, best: string): PositionEvaluation => ({ cp: value, mate: false, pv: [best] });
const mate = (n: number, best?: string): PositionEvaluation =>
  ({ cp: n > 0 ? 10_000 - n : -10_000 - n, mate: true, mateIn: n, pv: best ? [best] : [] });

/** A game and the bank's scan of it, one scripted evaluation per position. */
function fixture(sans: string[], evaluations: PositionEvaluation[], fen?: string) {
  const board = fen ? new Chess(fen) : new Chess();
  for (const san of sans) board.move(san);
  const history = board.history({ verbose: true });
  const fens = [history[0]!.before, ...history.map(m => m.after)];
  expect(evaluations.length).toBe(fens.length);
  const scan = Object.fromEntries(fens.map((position, i) => ["ply:" + i, { fen: position, eval: evaluations[i]! }]));
  return { pgn: board.pgn(), fens, history, scan };
}

function lesson(game: ReturnType<typeof fixture>, ply: number, values: {
  kind?: MomentRecord["kind"]; beforeWin: number; afterWin: number; best: string[]; reply: string[];
  cpBefore: number; cpAfter: number; mateBefore?: number | null; mateAfter?: number | null;
}): MomentRecord {
  const move = game.history[ply]!;
  const bestLine = playLine(game.fens[ply]!, values.best);
  return {
    momentId: "g:ply:" + ply, revisionId: "h:p", gameId: "g", pgnHash: "h", profileId: "p", ply,
    moveNumber: Number(move.before.split(" ")[5]), kind: values.kind ?? "missed-tactic", tags: [], patternKey: "test",
    beforeWin: values.beforeWin, afterWin: values.afterWin, drop: values.beforeWin - values.afterWin,
    fen: game.fens[ply]!, playedUci: move.lan, playedSan: move.san, bestUci: bestLine[0]!.uci, bestSan: bestLine[0]!.san,
    evidence: {
      bestLine, punishLine: playLine(game.fens[ply + 1]!, values.reply), explanation: [], tacticalLesson: true,
      cpBefore: values.cpBefore, cpAfter: values.cpAfter, mateBefore: values.mateBefore ?? null, mateAfter: values.mateAfter ?? null,
      classifierVersion: "test",
    },
  };
}

const sheetOf = (game: ReturnType<typeof fixture>, color: Color, moments: MomentRecord[] = []) =>
  buildGameSheet({ pgn: game.pgn, color, revision: "r", scan: game.scan, moments })!;

describe("the grade and the practice pick are separate", () => {
  // White's 2.Nf3 is not the engine's move but costs nothing; 3.Bc4 costs 13 (50 to 37); 4.d3 costs 32 (37 to 5).
  const game = fixture(["e4", "e5", "Nf3", "Nc6", "Bc4", "Nf6", "d3", "Be7"], [
    cp(0, "e2e4"), cp(0, "e7e5"), cp(0, "b1c3"), cp(0, "b8c6"), cp(0, "f1b5"),
    cp(145, "g8f6"), cp(-145, "d2d4"), cp(800, "f8e7"), cp(-800, "e1g1"),
  ]);

  it("leaves a move chosen for practice at its own grade", () => {
    const pick = lesson(game, 2, { beforeWin: 50, afterWin: 50, best: ["b1c3"], reply: ["b8c6"], cpBefore: 0, cpAfter: 0 });
    const sheet = sheetOf(game, "white", [pick]);
    expect(sheet.moves[2]).toMatchObject({ san: "Nf3", loss: 0, grade: "ok", practice: true, turningPoint: false });
    // Chosen for practice, but not a counted mistake: a practice position, never a turning point and never in the count.
    expect(sheet.summary.moves.map(m => m.ply)).toEqual([4, 6]);
    expect(sheet.summary).toMatchObject({ mistakes: 2, blunders: 1, practice: [2], turningPoints: [], lessons: [], primary: null, biggest: 6 });
    expect(sheet.summary.lessonMoves).toEqual([]);
    // Without the pick, every other move has the same grade.
    const plain = sheetOf(game, "white");
    expect(plain.moves.map(m => m.grade)).toEqual(sheet.moves.map(m => m.grade));
    expect(plain.summary).toMatchObject({ turningPoints: [], lessons: [], practice: [], primary: null, mistakes: 2 });
  });

  it("never makes an inaccuracy a turning point, whatever the bank chose", () => {
    // 3.Bc4 costs 8 points here: an inaccuracy. The bank still chose it as a lesson.
    const mild = fixture(["e4", "e5", "Nf3", "Nc6", "Bc4", "Nf6", "d3", "Be7"], [
      cp(0, "e2e4"), cp(0, "e7e5"), cp(0, "b1c3"), cp(0, "b8c6"), cp(0, "f1b5"),
      cp(90, "g8f6"), cp(-90, "d2d4"), cp(800, "f8e7"), cp(-800, "e1g1"),
    ]);
    const pick = lesson(mild, 4, { beforeWin: 50, afterWin: 42, best: ["f1b5"], reply: ["g8f6"], cpBefore: 0, cpAfter: -90 });
    const sheet = sheetOf(mild, "white", [pick]);
    expect(sheet.moves[4]).toMatchObject({ san: "Bc4", grade: "inaccuracy", practice: true, turningPoint: false });
    expect(sheet.summary).toMatchObject({ mistakes: 1, practice: [4], turningPoints: [], lessons: [], lessonMoves: [], primary: null, biggest: 6 });
    // Every turning point is a counted move, on every sheet.
    for (const ply of sheet.summary.turningPoints) expect(sheet.summary.moves.map(m => m.ply)).toContain(ply);
    // It is still a position to practise, and still told what the better move did.
    expect(moveFact(sheet, 4)).toEqual({ kind: "stronger" });
  });

  it("ranks once: biggest by loss alone, turning points by loss, ties by the earlier move", () => {
    const zero = lesson(game, 2, { beforeWin: 50, afterWin: 50, best: ["b1c3"], reply: ["b8c6"], cpBefore: 0, cpAfter: 0 });
    const small = lesson(game, 4, { beforeWin: 50, afterWin: 37, best: ["f1b5"], reply: ["g8f6"], cpBefore: 0, cpAfter: -145 });
    const sheet = sheetOf(game, "white", [zero, small]);
    expect(sheet.summary.ranked).toEqual([6, 4]);
    expect(sheet.summary.biggest).toBe(6);
    // 3.Bc4 is a counted mistake, so it is the turning point; the uncounted pick is practice only.
    expect(sheet.summary.lessons).toEqual([4]);
    expect(sheet.summary.primary).toBe(4);
    expect(sheet.summary.turningPoints).toEqual([4]);
    expect(sheet.summary.practice).toEqual([2, 4]);
    // The largest loss was not chosen for practice. "Biggest" and "chosen" are different lists.
    expect(sheet.summary.lessons).not.toContain(sheet.summary.biggest);
  });

  it("breaks equal losses by the earlier move", () => {
    // White drops from 50 to 37 twice. The same loss is ranked in game order, on every route.
    const even = fixture(["e4", "e5", "Nf3", "Nc6"], [cp(0, "d2d4"), cp(145, "e7e5"), cp(0, "b1c3"), cp(145, "b8c6"), cp(-145, "f1b5")]);
    const sheet = sheetOf(even, "white");
    expect([sheet.moves[0]!.loss, sheet.moves[2]!.loss]).toEqual([13, 13]);
    expect(sheet.summary.ranked).toEqual([0, 2]);
    expect(sheet.summary.biggest).toBe(0);
  });

  it("applies the missed-mate and thrown-win rules on their own", () => {
    expect(gradeLoss(0, 100, 100, false, true)).toBe("mistake");
    expect(gradeLoss(3, 98, 95, false, false, true)).toBe("mistake");
    expect(gradeLoss(3, 98, 95, false, false)).toBe("ok");
    // A verified thrown win is graded by the bank's check even when the win chance barely moves.
    const thrown = { ...lesson(game, 2, { kind: "thrown-win", beforeWin: 50, afterWin: 50, best: ["b1c3"], reply: ["b8c6"], cpBefore: 0, cpAfter: 0 }) };
    const withEvidence: MomentRecord = { ...thrown, evidence: { ...thrown.evidence,
      conversion: { entryPly: 2, entry: {} as never, position: {} as never, source: "tablebase", result: "draw", termination: "agreed" } } };
    expect(sheetOf(game, "white", [withEvidence]).moves[2]!.grade).toBe("mistake");
    expect(sheetOf(game, "white", [thrown]).moves[2]!.grade).toBe("ok");
    // An engine score that only slipped under the bank's line is a reason to practise, not a grade.
    const byEngine: MomentRecord = { ...withEvidence, evidence: { ...withEvidence.evidence,
      conversion: { ...withEvidence.evidence.conversion!, source: "engine" } } };
    const sheet = sheetOf(game, "white", [byEngine]);
    expect(sheet.moves[2]).toMatchObject({ grade: "ok", practice: true, turningPoint: false });
    expect(sheet.summary.moves.map(m => m.ply)).not.toContain(2);
    // Graded by the tablebase, the same lesson is counted and so a turning point.
    expect(sheetOf(game, "white", [withEvidence]).moves[2]).toMatchObject({ grade: "mistake", practice: true, turningPoint: true });
  });
});

describe("thresholds and saturation", () => {
  it("grades at exactly 6, 12 and 25 points, and a missed win across 80 and 60", () => {
    expect([5, 6, 11, 12, 24, 25].map(loss => gradeLoss(loss, 70, 70 - loss, false, false)))
      .toEqual(["ok", "inaccuracy", "inaccuracy", "mistake", "mistake", "blunder"]);
    expect(gradeLoss(21, 80, 59, false, false)).toBe("missed-win");
    expect(gradeLoss(21, 79, 58, false, false)).toBe("mistake");
    expect(gradeLoss(20, 80, 60, false, false)).toBe("mistake");
    expect(["ok", "inaccuracy", "mistake", "blunder", "missed-win", "best"].filter(isCounted)).toEqual(["mistake", "blunder", "missed-win"]);
  });

  it("tops out at 98% without a mate, on one curve for every caller", () => {
    expect(WIN_CHANCE_CP_LIMIT).toBe(1000);
    const of = (value: number) => winPercent({ cp: value, mate: false, pv: [] }, "w", "w");
    expect([0, 1000, 1500, 5000, -1500].map(of)).toEqual([50, 98, 98, 98, 2]);
    expect(winPercent(mate(3), "w", "w")).toBe(100);
    expect(winPercent(mate(3), "w", "b")).toBe(0);
    expect([winPercentOfCp(1500), winPercentOfCp(9997), winPercentOfCp(-9997)]).toEqual([98, 100, 0]);
    // The grade next to the ceiling: a huge edge to 93% is 5 points, not an inaccuracy.
    expect(gradeLoss(of(1500) - 93, of(1500), 93, false, false)).toBe("ok");
    expect(gradeLoss(of(1500) - 92, of(1500), 92, false, false)).toBe("inaccuracy");
  });

  it("checks tactic claims on the same ceiling, under a new version", () => {
    expect(CHECK_VERSION).toBe(5);
    expect(claimKey({ kind: "found", fen: "f", played: "e2e4" }).startsWith("5|")).toBe(true);
    // +15 against +5.9 pawns: 97.5% against 89.8%, under the 8-point margin, so not a clear gap.
    expect(gap({ cp: 1500, mate: null }, { cp: 590, mate: null })).toBe("close");
    expect(gap({ cp: 1500, mate: null }, { cp: 500, mate: null })).toBe("clear");
    expect(gap({ cp: 1500, mate: null }, { cp: 1000, mate: null })).toBe("same-won");
  });
});

describe("mate counts after a lesson move", () => {
  // The owner has mate in one, plays a king move instead and mates a move later.
  const cases = [
    { color: "white" as const, fen: "7k/8/5K2/8/8/8/8/6Q1 w - - 0 1", sans: ["Kf7", "Kh7", "Qg7#"], best: "g1g7", reply: ["h8h7", "g1g7"] },
    { color: "black" as const, fen: "6q1/8/8/8/8/5k2/8/7K b - - 0 1", sans: ["Kf2", "Kh2", "Qg2#"], best: "g8g2", reply: ["h1h2", "g8g2"] },
  ];
  for (const { color, fen, sans, best, reply } of cases) {
    it(`counts the moves left for ${color} once the move is played`, () => {
      const game = fixture(sans, [mate(1, best), mate(-1, reply[0]), mate(1, reply[1]), mate(0)], fen);
      expect(new Chess(game.fens.at(-1)!).isCheckmate()).toBe(true);
      // The bank searched the played move from the position before it: mate in two, counting that move.
      const pick = lesson(game, 0, { beforeWin: 100, afterWin: 100, best: [best], reply, cpBefore: 9999, cpAfter: 9998, mateBefore: 1, mateAfter: 2 });
      const sheet = sheetOf(game, color, [pick]);
      // One move is left after it, and the side to move is the one being mated.
      expect(sheet.positions[1]).toMatchObject({ mate: -1, cp: -9999, confirmed: true });
      expect(sheet.positions[1]!.white).toBe(color === "white" ? 100 : 0);
      expect(sheet.positions[1]).toEqual({ ...sheetOf(game, color).positions[1], pv: reply, confirmed: true });
      // The mate was kept, only slower: no loss, no counted mistake, still a lesson.
      expect(sheet.moves[0]).toMatchObject({ loss: 0, missedMate: false, grade: "ok", practice: true, turningPoint: false });
      expect(slowerMate(sheet, 0)).toEqual({ best: 1, played: 2 });
      expect(moveFact(sheet, 0)).toEqual({ kind: "slower-mate", best: 1, played: 2 });
      // Not a lesson and not a short mate passed over: nothing to say about the move.
      expect(moveFact(sheetOf(game, color), 0)).toBeNull();
      expect(sheet.summary).toMatchObject({ mistakes: 0, practice: [0], turningPoints: [], primary: null, biggest: null });
      // The game's own ending is untouched.
      expect(sheet.positions.at(-1)).toMatchObject({ mate: 0, white: color === "white" ? 100 : 0 });
    });
  }

  it("keeps a mate against the mover at the opponent's own count", () => {
    const game = fixture(["e4", "e5", "Bc4", "Nc6", "Qh5", "Nf6", "Qxf7#"], [
      cp(0, "e2e4"), cp(0, "e7e5"), cp(0, "f1c4"), cp(0, "g8f6"), cp(150, "d1h5"), cp(-150, "g7g6"), mate(1, "h5f7"), mate(0),
    ]);
    const pick = lesson(game, 5, { kind: "blunder", beforeWin: 47.6, afterWin: 0, best: ["g7g6"], reply: ["h5f7"],
      cpBefore: -26, cpAfter: -9999, mateAfter: -1 });
    const sheet = sheetOf(game, "black", [pick]);
    expect(sheet.positions[6]).toMatchObject({ mate: 1, cp: 9999, white: 100 });
    expect(slowerMate(sheet, 5)).toBeNull();
  });
});

describe("the fact behind a lesson or a missed mate", () => {
  it("says a mate was given up, for a short mate and for a lesson with a longer one", () => {
    // White has mate in one and plays a move that keeps no mate at all.
    const short = fixture(["Qg2", "Kh7"], [mate(1, "g1g7"), cp(-900, "h8h7"), cp(900, "g2g7")], "7k/8/5K2/8/8/8/8/6Q1 w - - 0 1");
    const sheet = sheetOf(short, "white");
    expect(sheet.moves[0]).toMatchObject({ missedMate: true, grade: "mistake", turningPoint: false });
    expect(moveFact(sheet, 0)).toEqual({ kind: "missed-mate", best: 1 });
    // A mate in five is not the short-mate rule. Chosen for practice, it is still told as a missed mate.
    const long = fixture(["Qg2", "Kh7"], [mate(5, "g1g7"), cp(-900, "h8h7"), cp(900, "g2g7")], "7k/8/5K2/8/8/8/8/6Q1 w - - 0 1");
    const pick = lesson(long, 0, { beforeWin: 100, afterWin: 98, best: ["g1g7"], reply: ["h8h7"], cpBefore: 9995, cpAfter: 900, mateBefore: 5 });
    expect(moveFact(sheetOf(long, "white"), 0), "100% to 90%: neither counted nor a lesson").toBeNull();
    // A counted mistake that gave up a mate is told the same way, lesson or not.
    const costly = fixture(["Qg2", "Kh7"], [mate(6, "g1g7"), cp(-300, "h8h7"), cp(300, "g2g7")], "7k/8/5K2/8/8/8/8/6Q1 w - - 0 1");
    expect(sheetOf(costly, "white").moves[0]).toMatchObject({ missedMate: false, grade: "blunder", turningPoint: false });
    expect(moveFact(sheetOf(costly, "white"), 0)).toEqual({ kind: "missed-mate", best: 6 });
    expect(sheetOf(long, "white", [pick]).moves[0]).toMatchObject({ missedMate: false, grade: "ok", practice: true, turningPoint: false });
    expect(moveFact(sheetOf(long, "white", [pick]), 0)).toEqual({ kind: "missed-mate", best: 5 });
  });

  it("says only that the other move was stronger when a lesson is not a counted mistake, and nothing for a counted one", () => {
    const game = fixture(["e4", "e5", "Nf3", "Nc6", "Bc4", "Nf6", "d3", "Be7"], [
      cp(0, "e2e4"), cp(0, "e7e5"), cp(0, "b1c3"), cp(0, "b8c6"), cp(0, "f1b5"),
      cp(145, "g8f6"), cp(-145, "d2d4"), cp(800, "f8e7"), cp(-800, "e1g1"),
    ]);
    const quiet = lesson(game, 2, { beforeWin: 50, afterWin: 50, best: ["b1c3"], reply: ["b8c6"], cpBefore: 0, cpAfter: 0 });
    const costly = lesson(game, 6, { kind: "blunder", beforeWin: 37, afterWin: 5, best: ["d2d4"], reply: ["f8e7"], cpBefore: -145, cpAfter: -800 });
    const sheet = sheetOf(game, "white", [quiet, costly]);
    expect(moveFact(sheet, 2)).toEqual({ kind: "stronger" });
    expect(sheet.moves[6]!.grade).toBe("blunder");
    expect(moveFact(sheet, 6)).toBeNull();
    // The engine's own move has no better move to name.
    expect(moveFact(sheet, 0)).toBeNull();
  });
});

describe("an incomplete scan", () => {
  it("builds no sheet when a position that is not the end of the game has no legal first move", () => {
    const game = fixture(["e4", "e5", "Nf3"], [cp(0, "e2e4"), cp(0, "e7e5"), cp(0, "g1f3"), cp(0, "b8c6")]);
    const build = (scan: typeof game.scan, moments: MomentRecord[] = []) => buildGameSheet({ pgn: game.pgn, color: "white", revision: "r", scan, moments });
    expect(build({ ...game.scan, "ply:1": { fen: game.fens[1]!, eval: { cp: 0, mate: false, pv: [] } } }), "an empty line").toBeNull();
    expect(build({ ...game.scan, "ply:0": { fen: game.fens[0]!, eval: cp(0, "e2e6") } }), "an illegal move").toBeNull();
    expect(build({ ...game.scan, "ply:3": { fen: game.fens[3]!, eval: { cp: 0, mate: false, pv: [] } } }), "the last position is not over").toBeNull();
    // A lesson's own line replaces the scan's, so it is checked after the replacement.
    const pick = lesson(game, 2, { beforeWin: 50, afterWin: 50, best: ["b1c3"], reply: ["b8c6"], cpBefore: 0, cpAfter: 0 });
    expect(build(game.scan, [pick])).not.toBeNull();
    expect(build(game.scan, [{ ...pick, bestUci: null, evidence: { ...pick.evidence, bestLine: [] } }])!.positions[2]!.pv, "falls back to the scan's line").toEqual(["g1f3"]);
    expect(build(game.scan, [{ ...pick, evidence: { ...pick.evidence, punishLine: [] } }])!.positions[3]!.pv, "an empty reply keeps the scan's line").toEqual(["b8c6"]);
    // The end of the game needs no line: checkmate on the board.
    const over = fixture(["e4", "e5", "Bc4", "Nc6", "Qh5", "Nf6", "Qxf7#"], [
      cp(0, "e2e4"), cp(0, "e7e5"), cp(0, "f1c4"), cp(0, "g8f6"), cp(150, "d1h5"), cp(-150, "g7g6"), mate(1, "h5f7"), mate(0),
    ]);
    expect(sheetOf(over, "black").positions.at(-1)!.pv).toEqual([]);
  });


  it("builds no sheet when a position is missing or belongs to another game", () => {
    const game = fixture(["e4", "e5", "Nf3"], [cp(0, "e2e4"), cp(0, "e7e5"), cp(0, "g1f3"), cp(0, "b8c6")]);
    const { ["ply:2"]: _dropped, ...partial } = game.scan;
    expect(buildGameSheet({ pgn: game.pgn, color: "white", revision: "r", scan: partial, moments: [] })).toBeNull();
    const other = { ...game.scan, "ply:2": { fen: game.fens[1]!, eval: cp(0, "e7e5") } };
    expect(buildGameSheet({ pgn: game.pgn, color: "white", revision: "r", scan: other, moments: [] })).toBeNull();
    expect(buildGameSheet({ pgn: game.pgn, color: "white", revision: "r", scan: game.scan, moments: [] })).not.toBeNull();
  });
});
