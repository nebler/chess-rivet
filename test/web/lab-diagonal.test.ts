import { Chess } from "chess.js";
import { describe, expect, it } from "vitest";
import { examples, findDiagonal } from "../../src/web/lab/diagonal.ts";

describe("Rebuild the diagonal", () => {
  it.each([
    [0, ["d5", "f3"], ["Ne5", "d4", "a4", "a5"], "Bxb7"],
    [1, ["e4", "c6"], ["Nd4", "e5", "a6", "b3"], "Bxg2"],
    [2, ["g7", "d4"], ["d5", "g6"], "Bxh8"],
  ] as const)("rebuilds example %i and replays every intervening ply", (index, squares, moves, san) => {
    const { capture, replay, rewind } = findDiagonal(examples[index]!)!;
    expect(rewind.map(i => replay[i]!.from)).toEqual(squares);
    expect(replay.map(move => move.san)).toEqual(moves);
    expect(capture.san).toBe(san);
    const board = new Chess(replay[0]!.before);
    for (const move of [...replay, capture]) {
      expect(board.fen()).toBe(move.before);
      expect(board.move(move.san).after).toBe(move.after);
    }
  });

  it("restores the complete earlier positions, including turn and move clocks", () => {
    const { capture, rewind, replay } = findDiagonal(examples[0]!)!;
    expect(capture.before).toBe("rnbq1rk1/1pp1bpp1/4pn1p/p3N3/P2p4/3P2PP/1PP1PPB1/RNBQ1RK1 w - - 0 9");
    expect(rewind.map(i => replay[i]!.before)).toEqual([
      "rnbq1rk1/ppp1bpp1/4pn1p/3pN3/8/3P2PP/PPP1PPB1/RNBQ1RK1 b - - 1 7",
      "rnbq1rk1/ppp1bpp1/4pn1p/3p4/8/3P1NPP/PPP1PPB1/RNBQ1RK1 w - - 0 7",
    ]);
  });

  it("uses only the most recent exit of a square vacated twice", () => {
    const line = findDiagonal("1. Nf3 d5 2. g3 h6 3. Bg2 d4 4. Ne5 h5 5. Nf3 a5 6. Ne5 a4 7. Bxb7")!;
    expect(line.replay.map(move => move.san)).toEqual(["d4", "Ne5", "h5", "Nf3", "a5", "Ne5", "a4"]);
    expect(line.rewind).toEqual([5, 0]);
    expect(findDiagonal("1. Nf3 h6 2. g3 a6 3. Bg2 a5 4. Ne5 h5 5. Nf3 a4 6. Ne5 h4 7. Bxb7")).toBeNull();
  });

  it("extracts a line from a longer annotated game and stops before its capture", () => {
    const line = findDiagonal('[Event "Game"]\n\n1. d4 e6 2. b3 d6 3. Bb2 Nd7 4. e3 a6 5. d5 {[%clk 0:03:41]} g6 6. Bxh8 exd5 7. Qxd5 *');
    expect(line?.capture.lan).toBe("b2h8");
    expect(line?.replay.map(move => move.lan)).toEqual(["d4d5", "g7g6"]);
  });

  it("requires a stationary bishop and target throughout the two clearances", () => {
    expect(findDiagonal("1. Nf3 d5 2. g3 a6 3. Ne5 d4 4. Bg2 a5 5. Bxb7")).toBeNull();
    expect(findDiagonal("1. Nf3 d5 2. g3 a6 3. Bg2 b6 4. Ne5 d4 5. a3 Bb7 6. Bxb7")).toBeNull();
  });

  it("skips missing, invalid, oversized and unrelated histories", () => {
    for (const pgn of ["", "1. e4 e5 2. Bh6", "1. e4 d5 2. exd5", " ".repeat(16000) + examples[0]]) {
      expect(findDiagonal(pgn)).toBeNull();
    }
  });
});
