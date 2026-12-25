import { Chess } from "chess.js";
import { expect, it } from "vitest";
import { markPaths } from "../../src/web/marks/marks.ts";
import { mistakeStory, quietStory } from "../../src/web/marks/story.ts";

const mistake = (fenBefore: string, san: string, replyLine: string[], bestLine: string[]) => {
  const best = new Chess(fenBefore).move(bestLine[0]!);
  return { fenBefore, san, replyLine, bestLine, best: { san: best.san, uci: best.lan, from: best.from, to: best.to } };
};
const told = (m: ReturnType<typeof mistake>) => mistakeStory(m)?.map(beat => beat.say);

it("shows the loose piece, the punishment, then the move that guards it", () => {
  const beats = mistakeStory(mistake("r1b1kbnr/pppp1ppp/2n5/4P3/5B1q/8/PPP1PPPP/RN1QKBNR w KQkq - 3 4", "Nf3",
    ["Qxf4", "e3", "Qb4+", "Nbd2"], ["e3", "Qe7", "Nf3"]))!;
  expect(beats.map(beat => beat.say)).toEqual(["You leave your bishop under attack.", "Their queen takes your bishop.", "Better: your pawn goes to e3 and guards your bishop."]);
  expect(beats[0]!.marks).toEqual([{ kind: "arrow", from: "h4", to: "f4", by: "them" }, { kind: "tilt", at: "f4" }]);
  expect(beats[2]).toMatchObject({ better: true, marks: [{ kind: "arrow", from: "h4", to: "f4" }, { kind: "bar", from: "e3", to: "f4", by: "you" }] });
});

it("draws both targets of a fork before a piece is taken", () => {
  const beats = mistakeStory(mistake("r2qkbnr/ppp1pppp/8/3p1b2/1n1P1B2/4PN2/PPP2PPP/RN1QKB1R w KQkq - 1 5", "c3",
    ["Nc2+", "Kd2", "Nxa1", "Qa4+", "c6", "Bd3"], ["Bb5+", "c6", "Ba4"]))!;
  expect(beats[1]).toMatchObject({ say: "Their knight goes to c2 and attacks your king and rook at once.", marks: [{ from: "c2", to: "e1" }, { from: "c2", to: "a1" }] });
  expect(beats[3]!.say).toBe("Their knight takes your rook.");
});

it("does not make a point of a queen trade", () => {
  expect(told(mistake("rnbqk2r/pppn1pbp/4p1p1/4P1N1/2B5/8/PPP2PPP/RNBQ1RK1 b kq - 1 8", "O-O",
    ["f4", "Nb6"], ["Nxe5", "Qxd8+", "Kxd8", "Bb3"]))).toEqual(["You castle.", "Better: your knight takes their pawn."]);
});

it("has nothing to tell when the board shows no reason", () => {
  const m = mistake("4k3/8/8/8/8/8/4P3/4K3 w - - 0 1", "e3", ["Ke7"], ["e4", "Ke7"]);
  expect(mistakeStory(m)).toBeNull();
  // The review still shows the moves themselves, without claiming a reason.
  expect(quietStory(m)!.map(beat => beat.say)).toEqual(["Your pawn goes to e3.", "Their best answer: their king goes to e7.", "Better: your pawn goes to e4."]);
  // For a strong player both lines go on.
  const both = quietStory({ ...m, replyLine: ["Ke7", "e4", "Ke6"] }, null, true)!;
  expect(both.map(beat => [beat.move.san, beat.better, !!beat.quick])).toEqual([["e3", false, false], ["Ke7", false, false], ["e4", false, true], ["Ke6", false, true],
    ["e4", true, false], ["Ke7", true, true]]);
});

it("plays each step from where the last one of its side ended, in every direction", () => {
  const beats = mistakeStory(mistake("r1bq1rk1/ppp3p1/5P2/3p3Q/8/4P1P1/PPp2PP1/2KR3R w - - 4 22", "Rd4", ["Qxf6"], ["f7+", "Rxf7", "Qh8#"]))!;
  expect(beats.at(-1)).toMatchObject({ say: "Your queen goes to h8. Checkmate.", marks: [{ kind: "arrow", from: "h8", to: "g8", by: "you" }] });
  beats.forEach((beat, i) => {
    const first = i === 0 || beat.better && !beats[i - 1]!.better;
    expect(beat.move.before).toBe(first ? beats[0]!.move.before : beats[i - 1]!.move.after);
  });
});

it("draws every mark inside the board, also turned around and for knights", () => {
  for (const flip of [false, true]) for (const kind of ["arrow", "bar", "break"] as const) for (const [from, to] of [["a1", "h8"], ["g1", "f3"], ["e4", "e5"], ["h8", "a8"]] as const) {
    const { paths } = markPaths({ kind, from, to, by: "you" }, flip);
    expect(paths).toHaveLength(kind === "break" ? 2 : 1);
    for (const { d } of paths) for (const value of d.match(/-?[\d.]+/g)!.map(Number)) {
      expect(Number.isFinite(value) && value > -.1 && value < 8.1, `${kind} ${from}${to} ${d}`).toBe(true);
    }
  }
});

it("skips the pawn that fell when the better move would have won a piece", () => {
  expect(told(mistake("4k3/8/8/3b4/7p/1P6/3Q3P/4K3 w - - 0 1", "Kf2", ["Be4"], ["Qxd5"])))
    .toEqual(["Your king goes to f2.", "Better: your queen takes their bishop."]);
});

it("shows a stalemate as a draw", () => {
  expect(told(mistake("7k/8/5KP1/8/8/8/8/6Q1 w - - 0 1", "Kf7", [], ["Qh2+", "Kg8"]))?.[0]).toBe("Your king goes to f7. They have no move left, so it is a draw.");
});

it("tells only the checkmate that was missed, not the pawn that fell beside it", () => {
  const beats = told(mistake("N4b1r/pp3k1p/5p1n/4p3/P1P1P1pN/3P3P/P3KBP1/2q2B1R b - - 5 24", "Bb4",
    ["hxg4", "Nxg4", "Bxa7", "Qe1+", "Kf3", "Nh2+"], ["Qc2+", "Ke3", "Bc5+", "d4", "Bxd4#"]))!;
  expect(beats.slice(0, 2)).toEqual(["Your bishop goes to b4.", "Better: your queen goes to c2."]);
  expect(beats.at(-1)).toMatch(/Checkmate\.$/);
});

it("plays the second check when the king stands in the open", () => {
  const m = mistake("r1bq1k2/ppp3r1/7Q/P3p1P1/2p5/PnK4N/6PP/7R w - - 2 28", "Kxc4",
    ["Nxa5+", "Kb5", "Qd3+", "Kb4", "Qb3+", "Kxa5"], ["Qh8+", "Rg8", "Rf1+", "Ke7", "Qxe5+", "Be6"]);
  const beats = quietStory(m, "Their knight takes your pawn with check, and more checks follow.")!;
  expect(beats.map(beat => beat.move.san)).toEqual(["Kxc4", "Nxa5+", "Kb5", "Qd3+", "Qh8+"]);
  expect(beats[3]!.marks).toEqual([{ kind: "arrow", from: "d3", to: "b5", by: "them" }]);
});

it("plays the check that was stopped, and the chase that was missed", () => {
  const check = mistakeStory(mistake("r1b3nr/p4k1p/1p1P1qp1/4pp2/Q7/2NR4/PPP2PPP/2KR4 b - - 3 18", "Qg5+", ["f4", "Qxf4+", "Qxf4", "exf4", "d7", "Bxd7"], ["Be6", "Nd5", "Bxd5"]))!;
  expect(check.map(beat => beat.say)).toEqual(["Your queen goes to g5 with check.", "Their pawn goes to f4 and stops the check. Now it attacks your queen.", "Better: your bishop goes to e6."]);
  expect(check[1]!.marks).toEqual([{ kind: "arrow", from: "f4", to: "g5", by: "them" }]);
  const chase = mistakeStory(mistake("r1bq1rk1/1pp2ppp/1bn1pn2/p7/1P1P4/2PQ1N2/PB2BPPP/RN2K2R w KQ - 0 13", "bxa5", ["Rxa5", "O-O", "e5", "dxe5", "Qxd3", "Bxd3"], ["b5", "Ne7", "c4"]))!;
  expect(chase.map(beat => beat.say)).toEqual(["Your pawn takes their pawn.", "Better: your pawn goes to b5 and attacks their knight.", "Their knight has to leave."]);
  expect(chase[1]).toMatchObject({ better: true, marks: [{ kind: "arrow", from: "b5", to: "c6", by: "you" }] });
});
