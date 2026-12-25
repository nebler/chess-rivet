import { expect, it } from "vitest";
import { costOf, habit, look, missedBy, opening, pointOf } from "../../src/domain/reason.ts";

it("says the piece was moved to where it could be taken, and what it got", () => {
  const fen = "r1bqnrk1/ppp1ppb1/2n3pp/4P3/5B2/3B1N2/PPP2PPP/RN1Q1RK1 b - - 3 10";
  expect(costOf(fen, "Nxe5", ["Bxe5", "Qd5", "Bc3", "Bg4", "Re1", "Bxf3"], "your"))
    .toMatchObject({ kind: "moved-into", target: "e5", by: "f4", text: "You took a pawn, but their bishop takes your knight." });
});

it("says the piece was already under attack", () => {
  const fen = "r1b1kbnr/pppp1ppp/2n5/4P3/5B1q/8/PPP1PPPP/RN1QKBNR w KQkq - 3 4";
  expect(costOf(fen, "Nf3", ["Qxf4", "e3", "Qb4+", "Nbd2"], "your"))
    .toMatchObject({ kind: "ignored", text: "Your bishop on f4 was already under attack. Their queen takes it." });
});

it("says the move left something without its guard", () => {
  const guarded = "3rk3/8/8/3N4/8/2N5/8/4K3 w - - 0 1";
  expect(costOf(guarded, "Na4", ["Rxd5"], "your"))
    .toMatchObject({ kind: "guard-left", target: "d5", text: "Your knight was guarding the knight on d5. Now their rook takes it." });
});

it("names a fork and the piece it wins", () => {
  const fen = "r2qkbnr/ppp1pppp/8/3p1b2/1n1P1B2/4PN2/PPP2PPP/RN1QKB1R w KQkq - 1 5";
  expect(costOf(fen, "c3", ["Nc2+", "Kd2", "Nxa1", "Qa4+", "c6", "Bd3"], "your"))
    .toMatchObject({ kind: "fork", text: "Their knight goes to c2 and attacks your king and rook at once. Then it takes the rook." });
});

it("does not call a queen trade a lost queen", () => {
  const fen = "r3r1k1/1R1b1pbp/p4np1/q1pPp3/P3P3/2NBBPP1/2P1N2P/Q5K1 b - - 0 19";
  expect(costOf(fen, "Bxa4", ["Qxa4", "Qxa4", "Nxa4", "Bf8", "Nxc5", "Rec8"], "your"))
    .toMatchObject({ text: "You took a pawn, but their queen takes your bishop." });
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
  expect(missedBy(fen, "c6", ["Qxd5"], ["Be4"], "you")).toMatchObject({ kind: "taken", target: "d5", text: "You could take their bishop on d5 with your queen." });
  expect(missedBy("4k3/8/8/8/8/8/4P3/4K3 w - - 0 1", "e3", ["e4", "Ke7"], ["Ke7"], "you")).toBeNull();
  expect(costOf("4k3/8/8/8/8/8/4P3/4K3 w - - 0 1", "e3", ["Ke7"], "your")).toBeNull();
});

it("names the queen, not the pawn that is taken with check on the way", () => {
  // 20...Qb5 21.Nxd6+ and 22.Nxb5.
  const fen = "r2b3r/pp1n1k2/3p1n1p/2qNpN2/8/4B2P/P1P2PP1/R2QR1K1 b - - 3 20";
  expect(costOf(fen, "Qb5", ["Nxd6+", "Kg7", "Nxb5", "Ba5", "Re2", "h5"], "your"))
    .toMatchObject({ kind: "fork", target: "b5", at: 2, text: "Their knight takes a pawn and attacks your king and queen at once. Then it takes the queen." });
});

it("names the queen that falls at once, even if the line wins something back later", () => {
  const fen = "r3r1k1/ppp1q1pp/2B2p2/bQ6/3P4/2P1n1PP/PP6/RN2R1K1 b - - 1 19";
  const cost = costOf(fen, "Nc2", ["Rxe7", "Rxe7", "Bxb7", "Re1+", "Kf2", "Nxa1"], "your")!;
  expect(cost).toMatchObject({ kind: "line-opened", target: "e7", text: "Moving your knight opened the way to your queen on e7. Their rook takes it. You only get a rook for it." });
  expect(habit(cost)).toBe("Before you move a piece, check what stands behind it.");
});

it("says when an attacked piece cannot get away", () => {
  const fen = "r1bqkb1r/pppppppp/2n2n2/4P3/3P4/8/PPP2PPP/RNBQKBNR b KQkq - 0 3";
  expect(costOf(fen, "Ne4", ["f3", "e6", "fxe4", "Qh4+", "Ke2", "d6"], "your"))
    .toMatchObject({ kind: "attack", trapped: true, text: "Their pawn goes to f3 and attacks your knight, which has no safe square. Then it takes the knight." });
});

it("names a threatened checkmate and a lost right to castle when no piece falls", () => {
  const mate = costOf("4rrk1/ppp2ppp/8/8/8/2B5/PP3PPP/3Q2K1 b - - 0 1", "a6", ["Qg4", "g6"], "your")!;
  expect(mate).toMatchObject({ kind: "mate-threat", mate: { to: "g7" }, text: "Their queen goes to g4 and threatens checkmate on g7." });
  const fen = "rn1qkbnr/ppp2ppp/3p4/4p3/4P3/5b1P/PPPP1PP1/RNBQKB1R w KQkq - 0 5";
  expect(costOf(fen, "a3", ["Qh4", "g3"], "your")).toBeNull();
  const open = "rnbqkbnr/pppp1ppp/8/4p3/4P1P1/5P2/PPPP3P/RNBQKBNR b KQkq - 0 2";
  expect(costOf(open.replace(" b ", " w "), "Nh3", ["Qh4+", "Nf2"], "your")).toBeNull();
  expect(costOf("rnbqkbnr/pppp1ppp/8/4p3/4PP2/8/PPPP2PP/RNBQKBNR w KQkq - 0 3", "a3", ["Qh4+", "Ke2"], "your"))
    .toMatchObject({ kind: "castling", text: "Their queen checks your king. Once it moves, you can no longer castle." });
});

it("does not say you missed a piece you took another way", () => {
  // 28...Kxe7 took the queen too; ...Bxe7 was only the better way to take it.
  expect(missedBy("4k3/4Q3/3b4/8/8/8/8/4K3 b - - 0 1", "Kxe7", ["Bxe7"], ["Kd2"], "you")).toBeNull();
});

it("says a piece already stood under attack when the line only takes it a move later", () => {
  const cost = costOf("r1b1k1nr/pp4pp/2p1p3/b7/Q3P2q/2P3P1/PP5P/RNB1KB1R b KQkq - 0 12", "Qg4", ["Be2", "Qg6", "Qxa5", "Nf6", "Nd2", "Nxe4"], "your")!;
  expect(cost).toMatchObject({ kind: "ignored", target: "a5", text: "Your bishop on a5 was already under attack. Their queen takes it." });
  expect(habit(cost)).toBe("Before you move, check which of your pieces is under attack.");
});

it("chooses the advice by what the move was", () => {
  expect(look("Nxe4", false)).toBe("Before you take, look for a move that attacks something.");
  expect(look("a5", true)).toBe("Before a quiet move, look for something you can take.");
});

it("names a check that is simply stopped, and a line that was opened to the king", () => {
  expect(pointOf("r1b3nr/p4k1p/1p1P1qp1/4pp2/Q7/2NR4/PPP2PPP/2KR4 b - - 3 18", "Qg5+", ["Be6", "Nd5", "Bxd5"], ["f4", "Qxf4+", "Qxf4", "exf4"], "your"))
    .toMatchObject({ kind: "blocked", missed: false, attacks: true, text: "Your check on g5 wins nothing: their pawn stops it on f4 and attacks your queen." });
  expect(pointOf("r1bqkbnr/ppp3pp/2np1p2/8/3P1p2/2P1P2N/PP4PP/RNBQKB1R w KQkq - 0 6", "exf4", ["Nxf4", "f5"], ["Qe7+", "Be2", "Bxh3"], "your"))
    .toMatchObject({ kind: "king-line", missed: false, at: 0, text: "Your pawn opened the way to your king: their queen checks on e7." });
});

it("names a check or a chase that was there, only as far as the saved line shows it", () => {
  const chase = (fen: string, best: string[]) => pointOf(fen, "bxa5", best, ["Rxa5", "O-O"], "your");
  const fen = "r1bq1rk1/1pp2ppp/1bn1pn2/p7/1P1P4/2PQ1N2/PB2BPPP/RN2K2R w KQ - 0 13";
  expect(chase(fen, ["b5", "Ne7", "c4"])).toMatchObject({ kind: "chase", missed: true, text: "b5 was better: your pawn attacks their knight and drives it to e7." });
  // The knight stayed where it was: nothing was driven away.
  expect(chase(fen, ["b5", "a4"])).toBeNull();
  const out = "rn1qkb1r/pb5p/1p3p2/3Pp3/8/P4N2/1P4PP/R1BQKB1R w KQkq - 1 13";
  expect(pointOf(out, "Bc4", ["Bb5+", "Ke7", "Qe2"], ["Qd7", "Be3"], "your")).toMatchObject({ kind: "king-out", text: "Bb5+ was better: after Ke7 they can no longer castle." });
  expect(pointOf(out, "Bc4", ["Bb5+", "Nd7", "Qe2"], ["Qd7", "Be3"], "your")).toBeNull();
  expect(pointOf("r1bq1b1r/4kp2/1ppp1N1p/p7/2BpP3/P2P1Q2/1PP2PPP/R3K2R w KQ - 1 13", "Ng4", ["Ng8+", "Kd7", "Qxf7+"], ["f5", "exf5"], "your"))
    .toMatchObject({ kind: "checks", text: "Ng8+ was better: after Kd7 you check again with Qxf7+." });
  // A king that goes after a bishop is no small piece chasing a bigger one.
  expect(pointOf("8/2B2k2/8/2b5/1p2P1p1/1K6/P7/8 w - - 0 41", "e5", ["Kc4", "Bf2", "Kxb4"], ["Ke6", "Kc4", "g3"], "your")).toBeNull();
});

it("knows the slow opening moves of a beginner", () => {
  expect(opening("rnbqkbnr/pppp1ppp/8/4p3/2B1P3/8/PPPP1PPP/RNBQK1NR b KQkq - 1 2", "f6", "Nf6", "your"))
    .toEqual({ text: "Your pawn now stands on f6, where your knight wants to go.", habit: "In the first moves, leave your f pawn at home." });
  expect(opening("rnbqkbnr/ppp2ppp/8/3p4/1P2p3/P3P3/1BPP1PPP/RN1QKBNR b KQkq - 1 4", "Nh6", "Nf6", "your")?.text).toBe("At the edge your knight reaches 4 squares. On f6 it would reach 8.");
  expect(opening("rn1qk1nr/2p2ppp/1p1pp3/p7/P1PP4/2P1PQP1/5P1P/R1B1KB1R b KQkq - 0 9", "Ra6", "Nd7", "your")?.text).toBe("You moved a rook, but two of your knights and bishops are still at home.");
});

// Found in strong games: what the line shows is not always what the move cost.
it("does not call a piece won that its owner gives up in the engine's line", () => {
  const line = "g5 Rxa7+ Kxa7 Qxc6 Rxh2 Qxd7+".split(" ");
  expect(costOf("7r/pk1n1p2/2p1p1p1/8/3P1qp1/2P1R1Nr/1PQ2P1P/R5K1 w - - 0 25", "Qe4", line, "your")?.kind).not.toBe("later");
});
it("does not call a pawn lost that can be taken back", () => {
  const fen = "8/1p2rpk1/r2p1p1p/2PQb3/p7/P5P1/1P2P2P/1K1R4 w - - 1 27";
  expect(costOf(fen, "Rd3", "dxc5 Qf3 Ra8 Qg4+ Kf8 Qh5".split(" "), "your")).toBeNull();
  expect(missedBy("8/1p2rpk1/r2p1p1p/2PQb3/p7/P2R2P1/1P2P2P/1K6 b - - 2 27", "Re6", "dxc5 Qxc5 Ree6 Qc4".split(" "), ["Qxb7"], "you")).toBeNull();
});
it("says what is taken for a piece on another square", () => {
  expect(costOf("3r4/pk4pp/1pp5/4BN2/4n3/1B6/PR2KP1P/6r1 w - - 13 28", "Ng3", "Re8 f4 Rg2+ Ke3 Rxb2 Nxe4".split(" "), "your")?.text)
    .toBe("They win your rook on b2: first their rook goes to e8, then their rook takes it. You only get a knight for it.");
});
it("names the piece that threatens checkmate, not the one that steps aside", () => {
  expect(costOf("7r/1k1n1p2/4p3/R2p2p1/5qp1/2PQR1N1/1P3P1r/6K1 w - - 0 29", "Qa6+", ["Kc7", "Qa7+", "Kd8", "Qxd7+", "Kxd7"], "your")?.text)
    .toContain("Their king goes to c7, and their queen threatens checkmate on f2.");
});
