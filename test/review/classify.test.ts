import { describe, expect, it } from "vitest";
import {
  BLUNDER_DROP_THRESHOLD,
  MISTAKE_DROP_THRESHOLD,
  classifyWinChanceDrop,
  cpFromPlayerPov,
  mateDistance,
  selectMomentsByWinDrop,
  winChance,
  type CandidateMoveInput,
} from "../../src/domain/classify.ts";

describe("classify", () => {
  it("computes symmetric Lichess winChance curve", () => {
    expect(Math.round(winChance(0))).toBe(50);
    expect(winChance(300)).toBeGreaterThan(70);
    expect(winChance(-300)).toBeCloseTo(100 - winChance(300), 6);
    expect(Math.round(winChance(10_000))).toBe(100);
    expect(Math.round(winChance(-10_000))).toBe(0);
  });

  it("inverts centipawn sign when side-to-move is not the player", () => {
    const whiteToMove = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
    const blackToMove = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";

    expect(cpFromPlayerPov({ cp: 150, mate: false, pv: [] }, whiteToMove, "white")).toBe(150);
    expect(cpFromPlayerPov({ cp: 150, mate: false, pv: [] }, blackToMove, "white")).toBe(-150);
    expect(cpFromPlayerPov({ cp: 150, mate: false, pv: [] }, blackToMove, "black")).toBe(150);
    expect(cpFromPlayerPov({ cp: 150, mate: false, pv: [] }, whiteToMove, "black")).toBe(-150);
  });

  it("enforces exact mistake (12) and blunder severity (25) threshold boundaries", () => {
    expect(classifyWinChanceDrop(0)).toBeNull();
    expect(classifyWinChanceDrop(MISTAKE_DROP_THRESHOLD - 1)).toBeNull();

    const mistake = classifyWinChanceDrop(MISTAKE_DROP_THRESHOLD);
    expect(mistake?.kind).toBe("blunder");
    expect(mistake?.tags).toEqual(["mistake"]);

    const highMistake = classifyWinChanceDrop(BLUNDER_DROP_THRESHOLD - 1);
    expect(highMistake?.tags).toEqual(["mistake"]);

    const blunder = classifyWinChanceDrop(BLUNDER_DROP_THRESHOLD);
    expect(blunder?.kind).toBe("blunder");
    expect(blunder?.tags).toEqual(["blunder"]);
  });

  it("derives signed mate distances", () => {
    expect(mateDistance({ cp: 100, mate: false, pv: [] })).toBeNull();
    expect(mateDistance({ cp: 9997, mate: true, pv: [] })).toBe(3);
    expect(mateDistance({ cp: -9998, mate: true, pv: [] })).toBe(-2);
    expect(mateDistance({ cp: -10_000, mate: true, pv: [] })).toBe(0);
    expect(mateDistance({ cp: 9997, mate: true, mateIn: 3, pv: [] })).toBe(3);
  });

  it("selects only player mistakes, ranks by drop, caps at maxMoments, and returns chronological ply order", () => {
    const wFen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
    const bFen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 0 1";

    const moves: CandidateMoveInput[] = [
      // ply 0: white small mistake (~15pt drop: +150 -> 0)
      {
        ply: 0,
        moverColor: "white",
        fenBefore: wFen,
        fenAfter: bFen,
        evalBefore: { cp: 200, mate: false, pv: ["e2e4"] },
        evalAfter: { cp: 0, mate: false, pv: ["e7e5"] },
      },
      // ply 1: black blunders massively — must be ignored for white!
      {
        ply: 1,
        moverColor: "black",
        fenBefore: bFen,
        fenAfter: wFen,
        evalBefore: { cp: 0, mate: false, pv: [] },
        evalAfter: { cp: 600, mate: false, pv: [] },
      },
      // ply 2: white huge blunder (from +600 to -300 from white's POV -> black has +300)
      {
        ply: 2,
        moverColor: "white",
        fenBefore: wFen,
        fenAfter: bFen,
        evalBefore: { cp: 600, mate: false, pv: ["d2d4"] },
        evalAfter: { cp: 300, mate: false, pv: ["d7d5"] },
      },
      // ply 4: white medium mistake (from 0 to -250 -> black has +250)
      {
        ply: 4,
        moverColor: "white",
        fenBefore: wFen,
        fenAfter: bFen,
        evalBefore: { cp: 0, mate: false, pv: ["g1f3"] },
        evalAfter: { cp: 250, mate: false, pv: ["b8c6"] },
      },
    ];

    const selected = selectMomentsByWinDrop(moves, "white", { maxMoments: 2 });
    expect(selected).toHaveLength(2);
    // Top 2 drops are ply 2 (blunder) and ply 4 (mistake), returned in ply order
    expect(selected[0]!.ply).toBe(2);
    expect(selected[0]!.kind).toBe("blunder");
    expect(selected[1]!.ply).toBe(4);
    expect(selected[1]!.tags).toContain("mistake");
  });

  it("returns empty array for a clean game", () => {
    const wFen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
    const bFen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 0 1";
    const moves: CandidateMoveInput[] = [
      {
        ply: 0,
        moverColor: "white",
        fenBefore: wFen,
        fenAfter: bFen,
        evalBefore: { cp: 20, mate: false, pv: [] },
        evalAfter: { cp: -10, mate: false, pv: [] },
      },
    ];
    expect(selectMomentsByWinDrop(moves, "white")).toEqual([]);
  });
});
