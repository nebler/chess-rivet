import { Chess } from "chess.js";
import { expect, it } from "vitest";
import { example } from "../../src/web/lab/fork.ts";
import { savedFork } from "../../src/web/lab/nemesis.ts";

const original = ["h3", "Nc2+", "Kd1", "Nxa1"];

it("keeps the actual reply, even after further moves in a saved line", () => {
  const moves = ["Bd3", "e5", "Ne2"];
  const fork = savedFork(example.fen, original, moves);
  expect(fork).toEqual({ ...example, otherReply: "e6e5" });
  expect(moves).toEqual(["Bd3", "e5", "Ne2"]);
  const branch = new Chess(fork!.fen);
  for (const move of [fork!.defense, fork!.check, "Bxc2"]) branch.move(move);
  expect(branch.history()).toEqual(["Bd3", "Nc2+", "Bxc2"]);
});

it("waits for a different reply after a verified defense", () => {
  for (const moves of [[], ["Bd3"], ["Bd3", "Nc2+"], ["a3", "e5"], ["h3", "e5"], original]) {
    expect(savedFork(example.fen, original, moves)).toBeNull();
  }
  expect(savedFork(example.fen, ["h3"], ["Bd3", "e5"])).toBeNull();
});

it("compares the position at the first changed move after a shared continuation", () => {
  const before = "2b2rk1/pp2p1pp/8/8/1n2PN2/8/PPP2PPP/R1B1KB2 w - - 0 16";
  const prefix = ["c3", "e6"];
  const game = new Chess(before);
  for (const san of prefix) game.move(san);
  const fork = savedFork(before, [...prefix, ...original], [...prefix, "Bd3", "e5"]);
  expect(fork).toMatchObject({ fen: game.fen(), defense: "f1d3", check: "b4c2", otherReply: "e6e5" });
});
