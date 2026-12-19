import { describe, it, expect } from "vitest";
import { Chess, type Color } from "chess.js";
import { endings, endingConcepts } from "../../src/web/coach/endings.ts";
import type { Insight } from "../../src/web/coach/insight.ts";

function game(fen: string, sans: string) {
  const b = new Chess(fen);
  for (const san of sans.split(" ").filter(Boolean)) b.move(san);
  return b.history({ verbose: true });
}
function run(fen: string, sans: string, color: Color = "w") {
  const moves = game(fen, sans);
  const found = endings(moves, color);
  for (const i of found) valid(i, moves, color);
  return Object.fromEntries(found.map((i) => [i.concept, i])) as Record<string, Insight>;
}
// Every insight must replay legally from its own FEN and use the guides mark format.
function valid(i: Insight, moves: ReturnType<typeof game>, color: Color) {
  expect(endingConcepts).toContain(i.concept);
  expect(moves[i.ply]!.color).toBe(color);
  expect(i.fen).toBe(moves[i.ply]!.before);
  expect(i.answers.length).toBeGreaterThan(0);
  expect(i.steps.length).toBeGreaterThan(0);
  const b = new Chess(i.fen);
  for (const [n, s] of i.steps.entries()) {
    const mover = b.turn();
    expect(b.move(s.san).san).toBe(s.san);
    expect(s.text).toMatch(/^(In the game|Possible)/);
    for (const mark of s.marks) expect(mark).toMatch(/^(!?[a-h][1-8][a-h][1-8]|[a-h][1-8])$/);
    expect(s.marks[0]!.startsWith("!")).toBe(mover !== color);
    if (s.text.startsWith("In the game")) expect(moves[i.ply + n]!.san).toBe(s.san);
  }
}

describe("endgame concepts", () => {
  it("finds a pushed pawn the king can't catch", () => {
    const r = run("8/8/8/P7/8/8/5k2/K7 w - - 0 1", "a6 Ke3 a7 Kd4 a8=Q");
    expect(r["unstoppable-pawn"]).toMatchObject({ outcome: "found", answers: ["a5"], ply: 0 });
  });
  it("calls it missed only when the opponent has no pawns and nothing promoted", () => {
    const r = run("8/8/8/P7/8/8/5k2/K7 w - - 0 1", "Kb1 Ke3 Kc1 Kd4 Kd1 Kc5 Ke1 Kb5 Kd2 Kxa5");
    expect(r["unstoppable-pawn"]!.outcome).toBe("missed");
    expect(r["unstoppable-pawn"]!.steps.every((s) => s.text.startsWith("Possible"))).toBe(true);
    const withPawn = run("8/7p/8/P7/8/8/5k2/K7 w - - 0 1", "Kb1 Ke3");
    expect(withPawn["unstoppable-pawn"]!.outcome).toBe("example");
  });
  it("ignores pawns inside the square or not passed", () => {
    expect(run("8/8/2k5/P7/8/8/8/K7 w - - 0 1", "a6 Kb6")["unstoppable-pawn"]).toBeUndefined();
    expect(run("8/1p6/8/P7/8/8/5k2/K7 w - - 0 1", "a6 Ke3")["unstoppable-pawn"]).toBeUndefined();
    expect(run("8/8/8/P7/8/8/5k2/K6n w - - 0 1", "a6 Ke3")["unstoppable-pawn"]).toBeUndefined();
  });

  it("catches a running pawn from the edge of its square", () => {
    const found = run("7k/8/8/p7/8/5K2/8/8 w - - 0 1", "Ke3 a4 Kd3 a3 Kc2 a2 Kb2 Kg7 Kxa2");
    expect(found["catch-the-pawn"]).toMatchObject({
      outcome: "found",
      answers: expect.arrayContaining(["e2", "e3", "e4"]),
    });
    const missed = run("7k/8/8/p7/8/5K2/8/8 w - - 0 1", "Kg4 a4 Kf3 a3 Ke2 a2 Kd2 a1=Q");
    expect(missed["catch-the-pawn"]!.outcome).toBe("missed");
    expect(missed["catch-the-pawn"]!.why).toContain("later promoted");
  });
  it("stays quiet when the king had time to spare or the pawn never promoted", () => {
    expect(
      run("7k/8/8/p7/8/4K3/8/8 w - - 0 1", "Kf3 a4 Ke2 a3 Kd2 a2 Kc2")["catch-the-pawn"],
    ).toBeUndefined();
    expect(run("7k/8/8/p7/8/5K2/8/8 w - - 0 1", "Kg4 Kg7")["catch-the-pawn"]).toBeUndefined();
    // A passer of your own means racing might be right, so no chase advice.
    expect(
      run("7k/8/8/p7/8/5K2/7P/8 w - - 0 1", "Kg4 a4 Kf3 a3 Ke2 a2 Kd2 a1=Q")["catch-the-pawn"],
    ).toBeUndefined();
  });

  it("records a trade that creates a safe passed pawn", () => {
    const r = run("7k/8/8/3p4/4P3/8/P7/K7 w - - 0 1", "exd5 Kg7 Kb2");
    expect(r["create-passed-pawn"]).toMatchObject({ outcome: "found", answers: ["e4"] });
  });
  it("skips passers that can be taken at once and middlegames", () => {
    expect(run("8/8/4k3/3p4/4P3/8/8/K7 w - - 0 1", "exd5+ Kxd5")["create-passed-pawn"]).toBeUndefined();
    expect(run("q6k/8/8/3p4/4P3/8/P7/K6Q w - - 0 1", "exd5 Kg7")["create-passed-pawn"]).toBeUndefined();
  });

  it("puts the rook behind a passed pawn, or shows where it could go", () => {
    const found = run("7r/6k1/8/P7/8/8/6K1/7R w - - 0 1", "Ra1 Ra8 a6");
    expect(found["rook-behind-passer"]).toMatchObject({ outcome: "found" });
    expect(found["rook-behind-passer"]!.answers).toEqual(["a1"]);
    const example = run("7r/6k1/8/P7/8/8/6K1/7R w - - 0 1", "Kf3 Ra8");
    expect(example["rook-behind-passer"]!.outcome).toBe("example");
    expect(example["rook-behind-passer"]!.steps[0]!.text).toMatch(/^Possible.*In the game you played Kf3/);
  });
  it("never suggests a rook square that hangs or a pawn that isn't passed", () => {
    expect(run("8/6k1/8/P7/8/6K1/r7/7R w - - 0 1", "Kf3 Kf7")["rook-behind-passer"]).toBeUndefined();
    expect(run("7r/1p4k1/8/P7/8/8/6K1/7R w - - 0 1", "Ra1 Kf7")["rook-behind-passer"]).toBeUndefined();
  });

  it("records taking the opposition, only in pawn endings", () => {
    const r = run("8/8/4k3/8/3K4/8/4P3/8 w - - 0 1", "Ke4 Kd6 Kf5");
    expect(r.opposition).toMatchObject({ outcome: "found", answers: ["e4"] });
    expect(r.opposition!.steps[0]!.marks).toContain("e5");
    expect(run("r7/8/4k3/8/3K4/8/4P3/7R w - - 0 1", "Ke4 Kd6")["opposition"]).toBeUndefined();
    expect(run("8/8/4k3/8/4K3/8/4P3/8 w - - 0 1", "Kd4 Kd6")["opposition"]).toBeUndefined();
  });

  it("returns nothing for an opening and works for Black", () => {
    expect(endings(game(new Chess().fen(), "e4 e5 Nf3 Nc6"), "w")).toEqual([]);
    const r = run("k7/5K2/8/8/p7/8/8/8 b - - 0 1", "a3 Ke6 a2 Kd5 a1=Q", "b");
    expect(r["unstoppable-pawn"]).toMatchObject({ outcome: "found", answers: ["a4"] });
  });
});
