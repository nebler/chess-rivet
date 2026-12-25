import { Chess } from "chess.js";
import { expect, it } from "vitest";
import { explain, teaser, why } from "../../src/web/review/why.ts";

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
  expect(why(m, "white")).toBe("Your queen on g4 was already under attack. Their bishop takes it. Qg5+ was better: it moves your queen out of danger.");
  expect(why(m, "black")).toBe("Their queen on g4 was already under attack. Your bishop takes it. Qg5+ was better for them: it moves their queen out of danger.");
});

it("does not call half of a trade a lost piece", () => {
  // Rcd8 Rxd8 Rxd8 is rook for rook.
  const m = mistake("2r2rkb/3R3p/p1p1p1qP/1p2p2R/4b1P1/1PQ1N3/P1P5/2K3N1 w - - 0 26", "Rd6", "Nh3", ["Rcd8", "Rxd8", "Rxd8", "Ne2"]);
  expect(why(m, "black")).toBe("Nh3 was better for them.");
});

it("names a price only when one piece is traded for the other", () => {
  // Qxa1 Qxa1 Bxa1 Rxa1: the queens come off too, so the rook did not cost Black a queen.
  const m = mistake("r1b1k1nr/pp1pppbp/2n2qp1/2P5/5B2/4PN2/P1PNBPPP/R2Q1RK1 w kq - 6 9", "Bb5", "Rb1", ["Qxa1", "Qxa1", "Bxa1", "Rxa1"]);
  expect(why(m, "white")).toBe("Your rook on a1 was already under attack. Their queen takes it. Rb1 was better: it moves your rook out of danger.");
  const knight = mistake("rnbqkb1r/ppp1pppp/3p1n2/4P3/3P4/8/PPP2PPP/RNBQKBNR b KQkq - 0 3", "g6", "dxe5", ["exf6", "e6"]);
  expect(why(knight, "black")).toBe("Your knight on f6 was already under attack. Their pawn takes it.");
});

it("does not call a square safe when the piece can be taken there", () => {
  // Nxf2 Rxf2 Bxf2+ gives two pieces for a rook and a pawn.
  const m = mistake("r1bqk2r/pp3ppp/3p4/2b1p1N1/1n2P1n1/8/PPP1BPPP/RNBQ1RK1 b kq - 1 9", "f5", "Nxf2", ["Bxg4", "h6", "Bxf5"]);
  expect(why(m, "white")).not.toMatch(/out of danger/);
});

it("names the better move alone when nothing on the board can be shown", () => {
  const m = mistake("r2qkb1r/ppp2p1p/2np1np1/4p3/2B1P1b1/2NP2Q1/PPP2PPP/R1B1K1NR b KQkq - 2 7", "Qe7", "Nd4", ["Bg5", "Be6", "Bb5"]);
  expect(why(m, "black")).toBe("This one is hard to see. Nd4 was better.");
});

it("says the same thing whatever the server wrote, and nothing for a move that was no mistake", () => {
  const m = { ...mistake("rnbq1b1r/p3k1pp/2p5/1p1pB3/6Q1/2NBP3/PPP2PPP/R3K2R w KQ - 4 12", "Bxg7", "Qg5+", ["Bxg4"]), note: "Loses the queen on g4 to Bxg4." };
  expect(why(m, "white")).toBe("Your queen on g4 was already under attack. Their bishop takes it. Qg5+ was better: it moves your queen out of danger.");
  expect(why({ ...m, note: null }, "white")).toBe(null);
});

it("names a checkmate in words", () => {
  const m = mistake("rnbqkbnr/pppp1ppp/8/4p3/8/5P2/PPPPP1PP/RNBQKBNR w KQkq - 0 2", "g4", "e4", ["Qh4#"]);
  expect(explain(m, "white")).toMatchObject({ text: "They can give checkmate at once: their queen goes to h4.", habit: "Before you move, look at every check they could give next." });
});

it("tells what a move allowed before the practice, but never the better move", () => {
  const m = mistake("rnbq1b1r/p3k1pp/2p5/1p1pB3/6Q1/2NBP3/PPP2PPP/R3K2R w KQ - 4 12", "Bxg7", "Qg5+", ["Bxg4", "Bxh8", "Kf7"]);
  expect(teaser(m, { ...m, best: null, bestLine: [] }, "white")?.text).toBe("Your queen on g4 was already under attack. Their bishop takes it.");
  // A free piece that was not taken: what was lost may be said, the move and the square not.
  const missed = mistake("rnbq1b1r/ppp1pQpp/8/2kB4/3p4/P7/3B1PPP/RN2K1NR b KQ - 0 13", "c6", "Qxd5", ["Be4"]);
  expect(teaser(missed, { ...missed, best: null, bestLine: [] }, "black")?.text).toBe("You could have won a bishop here. Can you find how?");
  // The threat itself is the exercise: only that there was one is said.
  expect(teaser(m, { ...m, best: null, bestLine: [], reply: null, replyLine: [] }, "white"))
    .toEqual({ text: "One of your pieces was already under attack. Can you see which?", habit: "Before you move, check which of your pieces is under attack." });
  const mate = mistake("rnbqkbnr/pppp1ppp/8/4p3/8/5P2/PPPPP1PP/RNBQKBNR w KQkq - 0 2", "g4", "e4", ["Qh4#"]);
  expect(teaser(mate, { ...mate, best: null, bestLine: [], reply: null, replyLine: [] }, "white")?.text).toBe("After this move they can force checkmate. Can you see how?");
});

it("names the checkmate when the line stops on a piece given up to delay it", () => {
  const m = { ...mistake("rnbqkbnr/pppp1ppp/8/4p3/8/5P2/PPPPP1PP/RNBQKBNR w KQkq - 0 2", "a3", "e4", ["d5"]), note: "Allows mate in 4." };
  expect(why(m, "white")).toBe("They can force checkmate in 4 moves. It starts with their pawn on d5.");
  expect(why(m, "black")).toBe("You can force checkmate in 4 moves. It starts with your pawn on d5.");
});

// The same, with the whole line behind the better move.
const known = (fen: string, san: string, best: string[], line: string[]) => ({ ...mistake(fen, san, best[0]!, line), bestLine: best });

it("names an attack that wins nothing yet, and what to check next time", () => {
  const m = known("r1bq1r1k/5ppp/p1np1n2/1p1pp3/3P4/P1NBPP1N/1PP3PP/R2QK2R w KQ - 0 13", "Ng5", ["Nf2", "exd4"], ["h6", "h4", "Re8", "dxe5"]);
  expect(explain(m, "white")).toEqual({ text: "Their pawn goes to h6 and attacks your knight.", habit: "Before you move, check what they could attack next." });
});

it("says that a piece was lost anyway when the better move takes one for it", () => {
  const m = known("2k5/pp5p/1p5B/8/1P2P3/2bn4/P4PPP/3K4 w - - 0 25", "Bd2", ["Kc2", "Nxf2", "Kxc3", "Nxe4+", "Kd4", "Nd6"], ["Nxf2+", "Kc2", "Be5", "Be3", "Nxe4", "Kd3"]);
  expect(explain(m, "white")).toEqual({ text: "Your pawn on f2 was lost anyway. After Kc2 you take their bishop for it.",
    habit: "When you can’t save a piece, look for one you can take for it." });
});

it("names the queen trade that was there when ahead", () => {
  const m = known("1q4Q1/2kn4/p1p5/2P1P3/1P1Pp3/P6r/8/1R3RK1 w - - 3 30", "Qg4", ["Qxb8+", "Kxb8", "Kg2", "Rd3", "e6", "Kc7"], ["Qh8", "Rf7", "Rh1+", "Kf2", "Qh2+", "Ke3"]);
  expect(explain(m, "white")).toEqual({ text: "Qxb8+ was better: with more pieces, trading queens makes it easier to win.", habit: "When you are ahead, trade pieces, queens first." });
});

it("does not count a piece as won when it got away and was given up later", () => {
  // ...d5 Bd3 c5 Bxb5: the bishop had left, and takes a pawn before it falls.
  const m = known("r3kb1r/1bpn1n1p/p2pq1p1/1p2p3/1P2B2P/P1N2NP1/2PPQP2/R1B2RK1 b kq - 0 18", "Bxe4", ["d5", "Bd3", "c5", "Bxb5", "axb5", "Nxb5"], ["Nxe4", "Be7", "a4", "d5", "Neg5", "Bxg5"]);
  expect(why(m, "black")).not.toMatch(/takes the bishop/);
});

it("tells a slow opening move from a lost piece", () => {
  const m = known("rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2", "h4", ["Nf3", "Nc6", "Bb5", "a6"], ["Nf6", "Nc3", "Bb4", "d3"]);
  expect(explain(m, "white")).toMatchObject({ text: expect.stringMatching(/^You moved a pawn on the side, but four of your knights and bishops are still at home\./),
    habit: "In the first moves, bring out a new piece before you move a pawn on the side." });
});

it("says so when a mistake is too hard to see, without a lesson for the next game", () => {
  const m = known("r4rk1/p1pq1pp1/3p1n1p/1p6/3pP2P/3P1Q2/PPP2PP1/2KR1B1R w - - 0 15", "h5", ["g3", "Qg4", "Qxg4", "Nxg4", "Rd2", "a5"], ["b4", "g4", "Qxg4", "Qxg4", "Nxg4", "Rh4"]);
  expect(explain(m, "white")).toEqual({ hard: true, text: "This one is hard to see. g3 was better." });
  // A strong player gets both lines played out instead of an excuse.
  expect(explain(m, "white", 2)).toEqual({ hard: true, text: "g3 was better." });
});

it("does not tell a strong player what they do without thinking", () => {
  const loose = known("r1b1kbnr/pppp1ppp/2n5/4P3/5B1q/8/PPP1PPPP/RN1QKBNR w KQkq - 3 4", "Nf3", ["e3", "Qe7", "Nf3"], ["Qxf4", "e3", "Qb4+", "Nbd2"]);
  const slow = known("rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2", "h4", ["Nf3", "Nc6", "Bb5", "a6"], ["Nf6", "Nc3", "Bb4", "d3"]);
  const check = known("r1b3nr/p4k1p/1p1P1qp1/4pp2/Q7/2NR4/PPP2PPP/2KR4 b - - 3 18", "Qg5+", ["Be6", "Nd5", "Bxd5"], ["f4", "Qxf4+", "Qxf4", "exf4", "d7", "Bxd7"]);
  for (const m of [loose, slow]) {
    const first = explain(m, "white")!;
    expect(first.habit).toBeTruthy();
    expect(explain(m, "white", 1)).toEqual(first);
    expect(explain(m, "white", 2)).toEqual({ ...first, habit: undefined });
  }
  // What a 1400 still forgets stays until 1700.
  expect(explain(check, "black", 2)?.habit).toBe("Before you give a check, see how they can stop it.");
  expect(explain(check, "black", 3)?.habit).toBeUndefined();
});

it("keeps a chase that was missed for the practice, but tells what a check did", () => {
  const hidden = (m: ReturnType<typeof known>) => teaser(m, { ...m, best: null, bestLine: [] }, m.color);
  const chase = known("r1bq1rk1/1pp2ppp/1bn1pn2/p7/1P1P4/2PQ1N2/PB2BPPP/RN2K2R w KQ - 0 13", "bxa5", ["b5", "Ne7", "c4"], ["Rxa5", "O-O", "e5", "dxe5", "Qxd3", "Bxd3"]);
  expect(explain(chase, "white")).toMatchObject({ habit: "Before you take, look for a safe move that attacks a bigger piece.", point: { kind: "chase" } });
  expect(hidden(chase)?.text).toBe("You had a chance here and missed it. Can you find it?");
  const check = known("r1b3nr/p4k1p/1p1P1qp1/4pp2/Q7/2NR4/PPP2PPP/2KR4 b - - 3 18", "Qg5+", ["Be6", "Nd5", "Bxd5"], ["f4", "Qxf4+", "Qxf4", "exf4", "d7", "Bxd7"]);
  expect(hidden(check)).toEqual({ text: "Your check on g5 wins nothing: their pawn stops it on f4 and attacks your queen.", habit: "Before you give a check, see how they can stop it." });
});
