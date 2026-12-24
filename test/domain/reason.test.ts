import { expect, it } from "vitest";
import { costOf, missedBy } from "../../src/domain/reason.ts";

it("says the piece was moved to where it could be taken, and what it got", () => {
  const fen = "r1bqnrk1/ppp1ppb1/2n3pp/4P3/5B2/3B1N2/PPP2PPP/RN1Q1RK1 b - - 3 10";
  expect(costOf(fen, "Nxe5", ["Bxe5", "Qd5", "Bc3", "Bg4", "Re1", "Bxf3"], "your"))
    .toMatchObject({ kind: "moved-into", target: "e5", by: "f4", text: "Bxe5 takes your knight. You only got a pawn." });
});

it("says the piece was already under attack", () => {
  const fen = "r1b1kbnr/pppp1ppp/2n5/4P3/5B1q/8/PPP1PPPP/RN1QKBNR w KQkq - 3 4";
  expect(costOf(fen, "Nf3", ["Qxf4", "e3", "Qb4+", "Nbd2"], "your"))
    .toMatchObject({ kind: "ignored", text: "Your bishop on f4 was already under attack. Qxf4 takes it." });
});

it("says the move left something without its guard", () => {
  const guarded = "3rk3/8/8/3N4/8/2N5/8/4K3 w - - 0 1";
  expect(costOf(guarded, "Na4", ["Rxd5"], "your"))
    .toMatchObject({ kind: "guard-left", target: "d5", text: "Your knight was guarding the knight on d5. Now Rxd5 takes it." });
});

it("names a fork and the piece it wins", () => {
  const fen = "r2qkbnr/ppp1pppp/8/3p1b2/1n1P1B2/4PN2/PPP2PPP/RN1QKB1R w KQkq - 1 5";
  expect(costOf(fen, "c3", ["Nc2+", "Kd2", "Nxa1", "Qa4+", "c6", "Bd3"], "your"))
    .toMatchObject({ kind: "fork", text: "Nc2+ attacks your king and rook at once. Then Nxa1 takes the rook." });
});

it("does not call a queen trade a lost queen", () => {
  const fen = "r3r1k1/1R1b1pbp/p4np1/q1pPp3/P3P3/2NBBPP1/2P1N2P/Q5K1 b - - 0 19";
  expect(costOf(fen, "Bxa4", ["Qxa4", "Qxa4", "Nxa4", "Bf8", "Nxc5", "Rec8"], "your"))
    .toMatchObject({ text: "Qxa4 takes your bishop. You only got a pawn." });
});

it("does not call a knight for a pawn a win", () => {
  const fen = "rnbq1rk1/ppp1ppbp/5np1/4P3/5B2/3B1N2/PPP2PPP/RN1QK2R b KQ - 0 7";
  expect(missedBy(fen, "Ne8", ["Nh5", "Be3", "Nc6", "Nc3", "Nxe5", "Nxe5"], ["Qe2"], "you")?.text ?? "").not.toMatch(/for a knight/);
});

it("does not count a line that stops before the piece is won back", () => {
  // 6.Nxd4 axb5 7.Nxb5: Black's bishop capture is real, the queen "won" at the end is not.
  const fen = "r1bqkbnr/1p2pppp/p1n5/1B1p4/3p4/2N1PN2/PPP2PPP/R1BQK2R w KQkq - 0 6";
  expect(costOf(fen, "Nxd4", ["axb5"], "your")?.text ?? "").not.toMatch(/queen/);
});

it("names the free piece that was missed, and stays silent without proof", () => {
  const fen = "rnbq1b1r/ppp1pQpp/8/2kB4/3p4/P7/3B1PPP/RN2K1NR b KQ - 0 13";
  expect(missedBy(fen, "c6", ["Qxd5"], ["Be4"], "you")).toMatchObject({ kind: "taken", target: "d5", text: "You missed Qxd5, which takes their bishop." });
  expect(missedBy("4k3/8/8/8/8/8/4P3/4K3 w - - 0 1", "e3", ["e4", "Ke7"], ["Ke7"], "you")).toBeNull();
  expect(costOf("4k3/8/8/8/8/8/4P3/4K3 w - - 0 1", "e3", ["Ke7"], "your")).toBeNull();
});
