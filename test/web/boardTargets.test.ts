import { Chess } from "chess.js";
import { expect, it } from "vitest";
import { legalTargets } from "../../src/web/boardTargets.ts";

it("marks en passant as a capture even though the destination is empty", () => {
  const board = new Chess();
  for (const move of ["e4", "a6", "e5", "d5"]) board.move(move);
  expect(board.get("d6")).toBeUndefined();
  expect(legalTargets(board, "e5")).toEqual(new Map([["e6", "move"], ["d6", "capture"]]));
});

it("marks each promotion square once and distinguishes captures", () => {
  const board = new Chess("k6r/6P1/8/8/8/8/8/K7 w - - 0 1");
  expect(legalTargets(board, "g7")).toEqual(new Map([["g8", "move"], ["h8", "capture"]]));
});

it("only shows destinations for legal moves", () => {
  const board = new Chess("4k3/4n3/8/5B2/8/8/8/4R1K1 b - - 0 1");
  expect(legalTargets(board, "e7").size).toBe(0);
});
