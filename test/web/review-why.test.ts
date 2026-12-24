import { Chess } from "chess.js";
import { expect, it } from "vitest";
import { why } from "../../src/web/review/why.ts";

// [position, move played, better move, the reply and the line after it]
function mistake(fen: string, san: string, best: string, line: string[]) {
  const board = new Chess(fen);
  const move = board.move(san);
  const ref = (at: string, played: string) => {
    const m = new Chess(at).move(played);
    return { san: m.san, uci: m.lan, from: m.from, to: m.to };
  };
  return {
    color: move.color === "w" ? "white" as const : "black" as const, san, fenBefore: fen, fenAfter: move.after,
    best: ref(fen, best), bestLine: [best], reply: ref(move.after, line[0]!), replyLine: line,
    note: `Your win chance was 92% with ${best} and 8% after ${san}.`,
  };
}

it("names the queen the reply takes", () => {
  const m = mistake("rnbq1b1r/p3k1pp/2p5/1p1pB3/6Q1/2NBP3/PPP2PPP/R3K2R w KQ - 4 12", "Bxg7", "Qg5+", ["Bxg4", "Bxh8", "Kf7"]);
  expect(why(m, "white")).toBe("Your queen on g4 was already under attack. Bxg4 takes it. Qg5+ was better: it moves your queen out of danger.");
  expect(why(m, "black")).toBe("Their queen on g4 was already under attack. Bxg4 takes it. Qg5+ was better for them: it moves their queen out of danger.");
});

it("does not call half of a trade a lost piece", () => {
  // Rcd8 Rxd8 Rxd8 is rook for rook.
  const m = mistake("2r2rkb/3R3p/p1p1p1qP/1p2p2R/4b1P1/1PQ1N3/P1P5/2K3N1 w - - 0 26", "Rd6", "Nh3", ["Rcd8", "Rxd8", "Rxd8", "Ne2"]);
  expect(why(m, "black")).toBe("Nh3 was better for them.");
});

it("names a price only when one piece is traded for the other", () => {
  // Qxa1 Qxa1 Bxa1 Rxa1: the queens come off too, so the rook did not cost Black a queen.
  const m = mistake("r1b1k1nr/pp1pppbp/2n2qp1/2P5/5B2/4PN2/P1PNBPPP/R2Q1RK1 w kq - 6 9", "Bb5", "Rb1", ["Qxa1", "Qxa1", "Bxa1", "Rxa1"]);
  expect(why(m, "white")).toBe("Your rook on a1 was already under attack. Qxa1 takes it. Rb1 was better: it moves your rook out of danger.");
  const knight = mistake("rnbqkb1r/ppp1pppp/3p1n2/4P3/3P4/8/PPP2PPP/RNBQKBNR b KQkq - 0 3", "g6", "dxe5", ["exf6", "e6"]);
  expect(why(knight, "black")).toBe("Your knight on f6 was already under attack. exf6 takes it.");
});

it("does not call a square safe when the piece can be taken there", () => {
  // Nxf2 Rxf2 Bxf2+ gives two pieces for a rook and a pawn.
  const m = mistake("r1bqk2r/pp3ppp/3p4/2b1p1N1/1n2P1n1/8/PPP1BPPP/RNBQ1RK1 b kq - 1 9", "f5", "Nxf2", ["Bxg4", "h6", "Bxf5"]);
  expect(why(m, "white")).not.toMatch(/out of danger/);
});

it("names the better move alone when nothing on the board can be shown", () => {
  const m = mistake("r2qkb1r/ppp2p1p/2np1np1/4p3/2B1P1b1/2NP2Q1/PPP2PPP/R1B1K1NR b KQkq - 2 7", "Qe7", "Nd4", ["Bg5", "Be6", "Bb5"]);
  expect(why(m, "black")).toBe("Nd4 was better.");
});

it("keeps a sentence that already says what was lost", () => {
  const m = { ...mistake("rnbq1b1r/p3k1pp/2p5/1p1pB3/6Q1/2NBP3/PPP2PPP/R3K2R w KQ - 4 12", "Bxg7", "Qg5+", ["Bxg4"]), note: "Allows mate in 2." };
  expect(why(m, "white")).toBe("Allows mate in 2.");
  expect(why({ ...m, note: null }, "white")).toBe(null);
});
