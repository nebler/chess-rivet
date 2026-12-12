import { Chess } from "chess.js";
import { expect, it } from "vitest";
import { example, findFork } from "../../src/web/lab/fork.ts";

const { fen, mistake, check, defense } = example;

it("replays the sample fork and keeps the hypothetical check separate from the alternative", () => {
  const old = new Chess(fen);
  expect([mistake, check, "e1d1", "c2a1"].map(m => old.move(m).san)).toEqual(["h3", "Nc2+", "Kd1", "Nxa1"]);
  expect(findFork(fen, mistake, check)).toEqual(example);
  expect(findFork(fen, mistake, check, defense)).toEqual(example);
  const study = new Chess(fen);
  expect(study.move(defense).san).toBe("Bd3");
  const branch = new Chess(study.fen());
  expect(study.move(example.otherReply).lan).not.toBe(check);
  expect(branch.move(check).san).toBe("Nc2+");
  expect(branch.move("d3c2").san).toBe("Bxc2");
  expect(study.get("b4")?.type).toBe("n");
});

it("supports Black defending a queen", () => {
  const flipped = "q3kb2/7p/8/1N6/8/8/8/6K1 b - - 0 17";
  const fork = findFork(flipped, "h7h6", "b5c7", "f8d6");
  expect(fork?.color).toBe("black");
  const board = new Chess(flipped);
  expect([fork!.defense, fork!.check, "d6c7"].map(m => board.move(m).san)).toEqual(["Bd6", "Nc7+", "Bxc7"]);
});

it("rejects a pinned recapture even when the rook attacks the fork square", () => {
  const pinned = "4r1k1/8/8/8/1n6/4R3/7P/R3K3 w - - 0 1";
  const trial = new Chess(pinned);
  trial.move("Re2");
  trial.move(check);
  expect(trial.attackers("c2", "w")).toContain("e2");
  expect(findFork(pinned, mistake, check, "e3e2")).toBeNull();
  expect(findFork(pinned.replace("4r1k1", "6k1"), mistake, check, "e3e2")).not.toBeNull();
});

it("requires a different legal bot reply", () => {
  const forced = "8/8/8/8/1n6/B1k1P3/P3P2P/RR2K3 w - - 0 1";
  const trial = new Chess(forced);
  trial.move("Rc1+");
  expect(trial.moves()).toEqual(["Nc2+"]);
  trial.move(check);
  expect(trial.moves()).toContain("Rxc2+");
  expect(findFork(forced, mistake, check, "b1c1")).toBeNull();
});

it("requires a genuine old fork that could not already be captured", () => {
  expect(findFork(fen.replace("R1B1KB2", "2B1KB2"), mistake, check, defense)).toBeNull();
  expect(findFork(fen.replace("R1B1KB2", "R1R1KB2"), mistake, check, defense)).toBeNull();
  expect(findFork(fen, mistake, "b4c6", defense)).toBeNull();
  expect(findFork(fen, mistake, check, "e1d1")).toBeNull();
  expect(findFork(fen, mistake, check, "h2h4")).toBeNull();
});

it("does not mistake a discovered rook check for a knight fork", () => {
  const discovered = "4r1k1/8/8/4n3/8/R7/7P/4KB2 w - - 0 1";
  const old = new Chess(discovered);
  old.move(mistake);
  expect(old.move("e5c4").san).toBe("Nc4+");
  expect(old.attackers("e1", "b")).toEqual(["e8"]);
  const branch = new Chess(discovered);
  expect(["e1d2", "e5c4", "f1c4"].map(m => branch.move(m).san)).toEqual(["Kd2", "Nc4+", "Bxc4+"]);
  expect(findFork(discovered, mistake, "e5c4", "e1d2")).toBeNull();
});

it("skips malformed, illegal and finished positions without guessing a different move", () => {
  expect(findFork("bad fen", mistake, check)).toBeNull();
  expect(findFork(fen.replace("0 17", "100 17"), mistake, check)).toBeNull();
  expect(findFork(fen, "h3", check)).toBeNull();
  expect(findFork(fen, mistake, "Nc2+")).toBeNull();
  for (const invalid of ["", "Bd3", "f1d3q", "f1e4", mistake]) {
    expect(findFork(fen, mistake, check, invalid)).toBeNull();
  }
});
