import { Chess } from "chess.js";
import { expect, it } from "vitest";
import { playLine } from "../../src/domain/threats.ts";
import { exposure, nextStep, outcome, punishment } from "../../src/web/puzzles/line.ts";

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
  expect(outcome(moves.slice(0, 2)).title).toBe("You win the knight · +3");
  expect(outcome(moves.slice(0, 2)).text).toMatch(/Watch your pawn on a2/);
});

it("does not stop an even trade while a knight still hangs", async () => {
  const { moves, steps } = line("rnbqkb1r/ppp2ppp/3p1n2/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 1", "d4 Nc6 dxe5 dxe5 Qxd8+ Kxd8 Nf3");
  expect(moves).toHaveLength(7);
  expect(outcome(moves.slice(0, 6)).title).toBe("Even exchange");
  const hanging = line("rnbqkb1r/ppp2ppp/5n2/3pp3/3PP3/8/PPP2PPP/RNBQKBNR b KQkq - 0 1", "exd4 e5 Bb4+ c3 dxc3 bxc3");
  expect(exposure(new Chess(hanging.moves[1]!.after), "b").target?.to).toBe("f6");
  expect(outcome(hanging.moves.slice(0, 2)).title).toMatch(/so far/);
  expect(outcome(hanging.moves.slice(0, 2)).text).toMatch(/Watch your knight on f6/);
  expect(steps.length).toBe(7);
});

it("credits a saved piece even when it cost a pawn", () => {
  // The knight on f6 is attacked by e5. It leaves and Black drops the pawn on d5.
  const { moves } = line("4k3/8/5n2/3pP3/8/2N5/8/4K3 b - - 0 1", "Ng4 Nxd5 Nxe5");
  expect(outcome(moves).title).toBe("You save the knight");
  expect(outcome(moves.slice(0, 2)).title).toMatch(/so far|save the knight/);
});

it("explains a best move that still ends a pawn down", () => {
  const { moves } = line("4k3/8/8/6p1/8/8/3Q4/4K3 b - - 0 1", "Kf7 Qxg5 Ke8 Kd2");
  expect(outcome(moves)).toMatchObject({ title: "Your best move · -1", text: "It cost you a pawn. Stockfish found nothing clearly better." });
});

it("plays a punishment to the capture that costs the most", () => {
  // Kh1 lets the knight fork king and queen.
  const fen = "6k1/8/8/8/6n1/8/3Q4/6K1 w - - 0 1";
  const made = new Chess(fen).move("Kh1");
  const { steps } = line(made.after, "Nf2+ Kg2 Kg7 Qd4+");
  expect(punishment(made, steps)).toEqual({ moves: [expect.objectContaining({ san: "Nf2+" })], cost: "" });
  const loses = new Chess("6k1/8/8/8/6n1/8/1Q6/4K3 w - - 0 1").move("Qd4");
  const after = line(loses.after, "Ne3 Kf2 Nc2 Qd8+ Kg7");
  expect(punishment(loses, after.steps).cost).toBe("");
  const fork = new Chess("6k1/8/8/3n4/8/8/8/1Q2K3 w - - 0 1").move("Qb7");
  const forked = line(fork.after, "Nc7 Kd2 Kh7 Qxc7+");
  expect(punishment(fork, forked.steps).moves).toHaveLength(1);
  const real = new Chess("6k1/5ppp/8/8/3n4/8/8/Q3K3 w - - 0 1").move("Kd2");
  const taken = line(real.after, "Nb3+ Kc3 Nxa1");
  const result = punishment(real, taken.steps);
  expect(result.moves.map(m => m.san)).toEqual(["Nb3+", "Kc3", "Nxa1"]);
  expect(result.cost).toBe("You lose a queen.");
});

it("shows mate as the punishment", () => {
  const made = new Chess("6k1/5ppp/8/8/8/8/5PPP/r1R3K1 b - - 0 1").move("Ra8");
  const { steps } = line(made.after, "Rd1 Kf8 Rd3");
  expect(punishment(made, steps).cost).toBe("");
  const mated = new Chess("r5k1/5ppp/8/8/8/8/5PPP/4R1K1 b - - 0 1").move("Ra2");
  expect(punishment(mated, line(mated.after, "Re8#").steps)).toMatchObject({ cost: "That is checkmate." });
});
