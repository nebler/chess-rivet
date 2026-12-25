import { Chess } from "chess.js";
import { expect, it } from "vitest";
import { playLine } from "../../src/domain/threats.ts";
import { against, exposure, lineBeats, nextStep, outcome } from "../../src/web/puzzles/line.ts";

const owner = { player: "x", token: "x" } as never;
const line = (fen: string, moves: string) => {
  const board = new Chess(fen);
  return playLine(new Chess(fen), moves.split(" ").map(san => board.move(san).lan), 16);
};

it("stops once the win is bigger than what they can take back", async () => {
  // White wins the knight. Black's rook then eyes the pawn on a2, which never undoes it.
  const { moves, steps } = line("r5k1/5ppp/8/3n4/8/8/P4PPP/3R2K1 w - - 0 1", "Rxd5 Kf8 Rd2 Ke7");
  expect(exposure(new Chess(moves[1]!.after), "w")).toMatchObject({ cost: 1, target: { to: "a2" } });
  expect(await nextStep(owner, moves.slice(0, 2), steps.slice(2))).toEqual([]);
  expect(outcome(moves.slice(0, 2)).title).toBe("You win the knight");
  expect(outcome(moves.slice(0, 2)).text).toMatch(/Watch your pawn on a2/);
  // From 1200 on a loose pawn needs no warning.
  expect(outcome(moves.slice(0, 2), 2).text).not.toMatch(/Watch/);
});

it("does not stop an even trade while a knight still hangs", async () => {
  const { moves, steps } = line("rnbqkb1r/ppp2ppp/3p1n2/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 1", "d4 Nc6 dxe5 dxe5 Qxd8+ Kxd8 Nf3");
  expect(moves).toHaveLength(7);
  expect(outcome(moves.slice(0, 6)).title).toBe("Even trade");
  const hanging = line("rnbqkb1r/ppp2ppp/5n2/3pp3/3PP3/8/PPP2PPP/RNBQKBNR b KQkq - 0 1", "exd4 e5 Bb4+ c3 dxc3 bxc3");
  expect(exposure(new Chess(hanging.moves[1]!.after), "b").target?.to).toBe("f6");
  expect(outcome(hanging.moves.slice(0, 2)).title).toMatch(/so far/);
  expect(outcome(hanging.moves.slice(0, 2)).text).toMatch(/Watch your knight on f6/);
  expect(steps.length).toBe(7);
});

it("goes on for a strong player while the line still wins more", async () => {
  // The rook wins the knight, and after a quiet move the bishop too.
  const { moves, steps } = line("4k3/b7/8/3n4/8/8/8/3RK3 w - - 0 1", "Rxd5 Ke7 Ra5 Kd6 Rxa7");
  expect(await nextStep(owner, moves.slice(0, 2), steps.slice(2))).toEqual([]);
  expect((await nextStep(owner, moves.slice(0, 2), steps.slice(2), 2)).map(step => step.san)).toEqual(["Ra5", "Kd6", "Rxa7"]);
});

it("credits a saved piece even when it cost a pawn", () => {
  // The knight on f6 is attacked by e5. It leaves and Black drops the pawn on d5.
  const { moves } = line("4k3/8/5n2/3pP3/8/2N5/8/4K3 b - - 0 1", "Ng4 Nxd5 Nxe5");
  expect(outcome(moves).title).toBe("You save the knight");
  expect(outcome(moves.slice(0, 2)).title).toMatch(/so far|save the knight/);
});

it("explains a best move that still ends a pawn down", () => {
  const { moves } = line("4k3/8/8/6p1/8/8/3Q4/4K3 b - - 0 1", "Kf7 Qxg5 Ke8 Kd2");
  expect(outcome(moves)).toMatchObject({ title: "The best you had", text: "It cost you a pawn. There was nothing better." });
});

it("shows a wrong move as game review does, up to the capture that costs the most", () => {
  const punished = (fen: string, san: string, reply: string) => {
    const made = new Chess(fen).move(san);
    return against(made, line(made.after, reply).steps);
  };
  // Half of a trade, or a fork that wins nothing, is no loss.
  expect(punished("6k1/8/8/8/8/2n5/1Q6/4K3 w - - 0 1", "Qa3", "Ne4 Kd1")).toBeNull();
  const real = punished("6k1/5ppp/8/8/3n4/8/8/Q3K3 w - - 0 1", "Kd2", "Nb3+ Kc3 Nxa1")!;
  expect(real.title).toBe("You lose your queen");
  expect(real.beats.map(beat => beat.move.san)).toEqual(["Kd2", "Nb3+", "Kc3", "Nxa1"]);
  expect(real.beats[1]!.marks.length).toBeGreaterThan(0);
  expect(real.beats.at(-1)!.say).toBe("Their knight takes your queen.");
  expect(punished("r5k1/5ppp/8/8/8/8/5PPP/4R1K1 b - - 0 1", "Ra2", "Re8#")).toMatchObject({ title: "That allows checkmate" });
});

it("tells a win that was found as a win, not as one that was missed", () => {
  const { moves } = line("4r3/1k6/3p4/8/2N5/8/P4PPP/6K1 w - - 0 1", "Nxd6+ Ka6 Nxe8");
  const beats = lineBeats(moves);
  expect(beats.map(beat => beat.move.san)).toEqual(["Nxd6+", "Ka6", "Nxe8"]);
  expect(beats.map(beat => beat.say).join(" ")).not.toMatch(/You had|Better/);
  expect(beats[2]!.say).toBe("Your knight takes their rook.");
});

it.each(["h8e8 b2b4 c6b4 c1g5 e8e6 g4e6", "h8e8 e6f6 d8f6 f3d5", "h8e8 e6e8 d8e8 b1d2", "h8e8 b1d2 e8e6 g4e6 f7e6", "h8e8 c1g5 e8e6 g4e6 f7e6 g5f6"])("doesn't call an even trade a loss: %s", uci => {
  const board = new Chess("r2q3r/ppp2k1p/2n1Rnp1/2bp4/3p2B1/8/PPP2PPP/RNBQ2K1 w - - 0 1");
  const made = board.move("Qf3");
  const line = uci.split(" ").map(step => { const move = board.move(step); return { uci: move.lan, san: move.san }; });
  expect(against(made, line as never)?.title ?? "").not.toMatch(/your (\w+) for an? \1/);
});
