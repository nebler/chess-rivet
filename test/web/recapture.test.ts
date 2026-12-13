import { Chess } from "chess.js";
import { expect, it } from "vitest";
import { canTradeAttacker } from "../../src/web/recapture.ts";

it.each([
  ["a pawn can legally take the queen back", "4kq1r/8/8/4P3/4N3/8/8/4K3 b - - 0 1", false],
  ["the pawn is pinned to its king", "4kq1r/4r3/8/4P3/4N3/8/8/4K3 b - - 0 1", true],
])("evaluates Qxf6 after a knight check when %s", (_, fen, canTrade) => {
  const board = new Chess(fen);
  board.move("h8h7");
  board.move("Nf6+");
  const original = board.fen();
  expect(canTradeAttacker(board, "f6")).toBe(canTrade);
  expect(board.fen()).toBe(original);
  board.move("Qxf6");
  expect(board.attackers("f6", "w")).toContain("e5");
  expect(board.moves().includes("exf6")).toBe(!canTrade);
});

it("recognizes an en passant answer to a checking pawn", () => {
  const board = new Chess("8/8/8/3k1r2/3p4/5P2/4P3/4K3 w - - 0 1");
  board.move("e4+");
  expect(board.moves().filter(move => move.includes("x"))).toEqual(["dxe3"]);
  expect(canTradeAttacker(board, "e4")).toBe(true);
});
