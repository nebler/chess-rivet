import { Chess } from "chess.js";
import { describe, expect, it } from "vitest";
import { pressure } from "../../src/web/analysis/shared/pressure.ts";

describe("square pressure", () => {
  it("uses attack patterns on empty squares, including diagonal pawn coverage", () => {
    const board = new Chess();
    expect(pressure(board, "e4").note).toMatch(/Neither/);
    const { groups } = pressure(board, "e3");
    expect(groups[1].squares.sort()).toEqual(["d2", "f2"]);
    board.move("e4");
    board.move("d5");
    expect(pressure(board, "d5").groups[0].squares).toEqual(["e4"]);
    expect(pressure(board, "d5").groups[1].squares).toEqual(["d8"]);
  });
  it("names a legal exchange without mutating the replay", () => {
    const board = new Chess();
    board.move("e4");
    board.move("d5");
    const fen = board.fen();
    expect(pressure(board, "d5").note).toBe("White can take with exd5. Black can take back with Qxd5.");
    expect(board.fen()).toBe(fen);
  });
  it("distinguishes a pinned attack from a legal capture", () => {
    const board = new Chess("4r2k/8/8/8/8/2p5/4N3/4K3 w - - 0 1");
    const info = pressure(board, "c3");
    expect(info.groups[0].squares).toEqual(["e2"]);
    expect(info.note).toMatch(/can’t take/);
  });
  it("reports check without suggesting a capture of the king", () => {
    const board = new Chess("7k/8/8/8/8/8/8/4K2R b - - 0 1");
    expect(pressure(board, "h8").note).toBe("The king is in check.");
  });
  it("does not mistake a king covering a defended square for a legal recapture", () => {
    const board = new Chess("7k/7p/6B1/8/8/8/8/4K2R w - - 0 1");
    expect(pressure(board, "h7").note).toMatch(/no legal recapture/);
    board.move("Bxh7");
    expect(pressure(board, "h8").note).toBe("The king is out of check.");
  });
});
