import { Chess } from "chess.js";
import { expect, it } from "vitest";
import { markPaths } from "../../src/web/marks/marks.ts";
import { mistakeStory } from "../../src/web/marks/story.ts";

const mistake = (fenBefore: string, san: string, replyLine: string[], bestLine: string[]) => {
  const best = new Chess(fenBefore).move(bestLine[0]!);
  return { fenBefore, san, replyLine, bestLine, best: { san: best.san, uci: best.lan, from: best.from, to: best.to } };
};
const told = (m: ReturnType<typeof mistake>) => mistakeStory(m)?.map(beat => beat.say);

it("shows the loose piece, the punishment, then the move that guards it", () => {
  const beats = mistakeStory(mistake("r1b1kbnr/pppp1ppp/2n5/4P3/5B1q/8/PPP1PPPP/RN1QKBNR w KQkq - 3 4", "Nf3",
    ["Qxf4", "e3", "Qb4+", "Nbd2"], ["e3", "Qe7", "Nf3"]))!;
  expect(beats.map(beat => beat.say)).toEqual(["Nf3 leaves your bishop under attack.", "Qxf4 takes your bishop.", "Better was e3: it guards your bishop."]);
  expect(beats[0]!.marks).toEqual([{ kind: "arrow", from: "h4", to: "f4", by: "them" }, { kind: "tilt", at: "f4" }]);
  expect(beats[2]).toMatchObject({ better: true, marks: [{ kind: "arrow", from: "h4", to: "f4" }, { kind: "bar", from: "e3", to: "f4", by: "you" }] });
});

it("draws both targets of a fork before a piece is taken", () => {
  const beats = mistakeStory(mistake("r2qkbnr/ppp1pppp/8/3p1b2/1n1P1B2/4PN2/PPP2PPP/RN1QKB1R w KQkq - 1 5", "c3",
    ["Nc2+", "Kd2", "Nxa1", "Qa4+", "c6", "Bd3"], ["Bb5+", "c6", "Ba4"]))!;
  expect(beats[1]).toMatchObject({ say: "Nc2+ attacks your king and rook at once.", marks: [{ from: "c2", to: "e1" }, { from: "c2", to: "a1" }] });
  expect(beats[3]!.say).toBe("Nxa1 takes your rook.");
});

it("does not make a point of a queen trade", () => {
  expect(told(mistake("rnbqk2r/pppn1pbp/4p1p1/4P1N1/2B5/8/PPP2PPP/RNBQ1RK1 b kq - 1 8", "O-O",
    ["f4", "Nb6"], ["Nxe5", "Qxd8+", "Kxd8", "Bb3"]))).toEqual(["You played O-O.", "You had Nxe5, which takes their pawn."]);
});

it("has nothing to tell when the board shows no reason", () => {
  expect(mistakeStory(mistake("4k3/8/8/8/8/8/4P3/4K3 w - - 0 1", "e3", ["Ke7"], ["e4", "Ke7"]))).toBeNull();
});

it("plays each step from where the last one of its side ended, in every direction", () => {
  const beats = mistakeStory(mistake("r1bq1rk1/ppp3p1/5P2/3p3Q/8/4P1P1/PPp2PP1/2KR3R w - - 4 22", "Rd4", ["Qxf6"], ["f7+", "Rxf7", "Qh8#"]))!;
  expect(beats.at(-1)).toMatchObject({ say: "Qh8# is checkmate.", marks: [{ kind: "arrow", from: "h8", to: "g8", by: "you" }] });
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
