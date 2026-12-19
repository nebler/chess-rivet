import { test, expect } from "vitest";
import { Chess } from "chess.js";
import { positions } from "../../src/web/analysis/shared/positions.ts";

test("the position can repeat without changing what the first visit reveals", () => {
  const b = new Chess();
  const before = b.fen();
  for (const san of ["Nf3","Nf6","Ng1","Ng8","Nf3"]) b.move(san);
  const review = positions(b.pgn())!;
  expect(review.repeats(before)).toEqual([0,4]);
  expect(review.history(before, "g1")).toContain("Still on g1");
  expect(review.history(b.fen(), "f3")).toContain("3.Nf3");
});
test("castling and en passant move the right pieces", () => {
  const b = new Chess();
  for (const san of ["e4","a6","e5","d5","exd6","exd6","Nf3","Nf6","Be2","Be7","O-O"]) b.move(san);
  const review = positions(b.pgn())!;
  expect(review.history(b.fen(),"f1")).toContain("Started on h1");
  expect(review.history(b.fen(),"d5")).toBeUndefined();
  expect(review.history(b.fen(),"d6")).toContain("Started on e7");
});
