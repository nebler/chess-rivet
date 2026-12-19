import { Chess } from "chess.js";
import { describe, expect, it } from "vitest";
import { materialFact, materialWords, namesLoss } from "../../src/domain/material-fact.ts";
import { focusAndCost } from "../../src/server/analysis/focus.ts";
import { findingFor, playLine, threatOf } from "../../src/server/analysis/moment-story.ts";

/** Play SAN from a FEN and return the UCI moves: the played move first, then the reply line. */
function line(fen: string, sans: string) {
  const board = new Chess(fen);
  return sans.split(" ").map(san => board.move(san).lan);
}

/** The Analysis headline and cost for a move, written from a given fact. */
function analysis(fen: string, played: string, reply: string[], fact: ReturnType<typeof materialFact>) {
  const board = new Chess(fen);
  const move = board.move({ from: played.slice(0, 2), to: played.slice(2, 4) });
  const finding = findingFor({ fenBefore: fen, moveNumber: Number(fen.split(" ")[5]), played: { uci: played, san: move.san },
    punish: reply, mateIn: null, before: 60, after: 20, threat: threatOf(null, null, fen), material: fact });
  return { finding, ...focusAndCost(fen, move.after, playLine(move.after, reply), finding, 60, 20, null, fact) };
}

describe("one material fact for Review and Analysis", () => {
  // From a real game: Black takes on e5, the queens come off, and the knight is lost for a pawn.
  const fen = "r1bq1rk1/ppp2ppp/2n5/4P3/8/5N2/PPP2PPP/R1BQ1RK1 b - - 0 10";

  it("cancels like-for-like trades, so a queen trade is never a lost queen", () => {
    const [played, ...reply] = line(fen, "Nxe5 Qxd8 Rxd8 Nxe5");
    const fact = materialFact(fen, played!, reply);
    expect(fact).toEqual({ lost: [{ type: "n", count: 1 }], won: [{ type: "p", count: 1 }], net: 2 });
    expect(materialWords(fact!)).toBe("a knight for a pawn");

    // Analysis says what Review says: the knight, not "a queen and a knight for a queen and a pawn".
    const told = analysis(fen, played!, reply, fact);
    expect(told.finding.headline).toContain("a knight for a pawn");
    expect(told.finding.headline).not.toContain("queen");
    expect(told.cost).toMatchObject({ kind: "piece", piece: { type: "n", square: "e5" }, text: "You lose the knight on e5." });
    // A note may name the knight, and never the queen.
    expect(namesLoss(fact, "n")).toBe(true);
    expect(namesLoss(fact, "q")).toBe(false);
  });

  it("names no material on either page when the line shows no loss", () => {
    // A clean trade of queens.
    const [played, ...reply] = line(fen, "Qxd1 Rxd1");
    expect(materialFact(fen, played!, reply)).toBeNull();
    const told = analysis(fen, played!, reply, null);
    expect(told.finding.headline).not.toMatch(/You lost|risked/);
    expect(told.cost.kind).toBe("position");
    expect(namesLoss(null, "n")).toBe(false);
  });

  it("finishes a trade the line stops in the middle of", () => {
    // The line ends on White's Qxd8: Black takes back, so no queen was won or lost.
    const [played, ...reply] = line(fen, "Nxe5 Qxd8");
    expect(materialFact(fen, played!, reply)).toBeNull();
  });

  it("counts in words, the same on both pages", () => {
    const pawns = "4k3/pp6/8/8/8/8/1R6/4K3 b - - 0 1";
    const [played, ...reply] = line(pawns, "Kd8 Rxb7 Kc8 Rxa7");
    const fact = materialFact(pawns, played!, reply);
    expect(materialWords(fact!)).toBe("two pawns");
  });

  it("says nothing when the trade is too tangled for one sentence", () => {
    expect(materialWords({ lost: [{ type: "q", count: 1 }], won: [{ type: "r", count: 1 }, { type: "b", count: 1 }], net: 1 })).toBeNull();
  });
});
