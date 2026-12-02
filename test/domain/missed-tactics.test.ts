import { Chess } from "chess.js";
import { describe, expect, it } from "vitest";
import { attributeMove, classifyReviewedGame } from "../../src/domain/classify.ts";
import type { PositionEvaluation } from "../../src/domain/types.ts";
import { playLine } from "../../src/domain/threats.ts";
import { lineTactics } from "../../src/domain/motifs.ts";

const evalLine = (cp: number, ...pv: string[]): PositionEvaluation => ({ cp, mate: false, pv });
const forkFen = "rnb1kb1r/ppp1pppp/8/4P3/5Bn1/8/PPP2PPP/RN1K1BNR b kq - 2 6";
const fork = evalLine(592, "g4f2", "d1e1", "f2h1", "b1c3", "c7c6");
const chosen = evalLine(238, "b8c6", "d1e1", "g4e5", "f1e2", "c8f5");

describe("missed tactics", () => {
  it("explains the Black knight fork missed in Chess.com game 188530019818", async () => {
    const board = new Chess(forkFen);
    const played = board.move("Nc6");
    board.move("Nh3");
    board.move("Ngxe5");
    const searchedRoots: string[] = [];
    const [moment] = await classifyReviewedGame({
      moves: board.history({ verbose: true }),
      evaluations: [fork, evalLine(0, ...chosen.pv.slice(1)), evalLine(200), evalLine(200)],
      playerColor: "black", result: "win", termination: "checkmated", maxMoments: 1,
      search: async (position, _nodes, searchMove) => {
        if (!searchMove) searchedRoots.push(position.fen());
        if (position.fen() !== played.before) return evalLine(0, ...(searchMove ? [searchMove] : []));
        return searchMove === played.lan ? chosen : fork;
      },
    });
    expect(searchedRoots).toEqual([played.before]);
    expect(moment).toMatchObject({
      kind: "missed-tactic", side: "attack", tacticalLesson: true,
      patternKey: "missed-tactic:fork",
      explanation: ["You played Nc6.", "You had Nxf2+, which forks the king and rook."],
    });
    expect(moment?.bestLine.map(({ san }) => san).slice(0, 3)).toEqual(["Nxf2+", "Ke1", "Nxh1"]);
  });

  it("does not call an alternative short forced mate a missed tactic", async () => {
    const board = new Chess("7k/5Q2/6K1/8/8/8/8/8 w - - 0 1");
    const played = board.move("Qe8#");
    const moments = await classifyReviewedGame({
      moves: [played], evaluations: [
        { cp: 9999, mate: true, mateIn: 1, pv: ["f7f8"] },
        { cp: -10000, mate: true, mateIn: 0, pv: [] },
      ],
      playerColor: "white", result: "win", termination: "checkmated",
      search: async () => { throw new Error("Equivalent mates require no confirmation"); },
    });
    expect(moments).toEqual([]);
  });

  it("does not label the attack when a legal principal variation lacks the alleged mate", () => {
    const board = new Chess("7k/8/8/8/8/8/1R6/K7 w - - 0 1");
    const { steps } = playLine(board, ["b2c2", "h8g7", "c2d2", "g7f6", "d2e2"], 5);
    expect(steps).toHaveLength(5);
    expect(lineTactics(board, steps, 3).has("mateIn3")).toBe(false);
  });
});

it("caps the ordinary shortlist and confirms equally ranked candidates in parallel", async () => {
  const { moves } = playLine(new Chess(), ["e2e4", "e7e5", "g1f3", "b8c6", "f1b5"]);
  const rootCalls: string[] = [];
  let active = 0;
  let peak = 0;
  const moments = await classifyReviewedGame({
    moves, evaluations: [150, 200, 150, 200, 150, 200].map((cp) => evalLine(cp)),
    playerColor: "white", result: "win", termination: "fixture",
    confirmationProfile: { nodes: 100, recheckNodes: 200, maxCandidates: 2 },
    confirmationConcurrency: 2,
    search: async (board, nodes, searchMove) => {
      expect(nodes).toBe(100);
      if (searchMove) return evalLine(searchMove === "e2e4" || searchMove === "g1f3" ? -200 : 0, searchMove);
      rootCalls.push(board.fen());
      active++;
      peak = Math.max(peak, active);
      const played = moves.find((move) => move.before === board.fen())!;
      await Promise.resolve();
      active--;
      return evalLine(150, board.moves({ verbose: true }).find((move) => move.lan !== played.lan)!.lan);
    },
  });
  expect(peak).toBe(2);
  expect(rootCalls).toEqual([moves[0]!.before, moves[2]!.before]);
  expect(moments.map(({ ply }) => ply)).toEqual([0, 2]);
});

it("explains a delayed material loss on the legal punishment line", async () => {
  const before = new Chess("1k1r3r/pbpqppbp/1pnp1np1/8/2PP1B2/1P1BPN2/P2N1PPP/R2Q1RK1 w - - 1 11");
  const after = new Chess(before.fen());
  const played = after.move("Rb1");
  const best = playLine(before, ["f4g3", "f6h5", "g3h4"]).moves;
  const punished = playLine(after, ["c6b4", "d3e2", "b4a2", "d1c2"]).moves;
  expect(punished.map(({ san }) => san)).toEqual(["Nb4", "Be2", "Nxa2", "Qc2"]);
  const bestEval = evalLine(160, ...best.map(({ lan }) => lan));
  const punishEval = evalLine(160, ...punished.map(({ lan }) => lan));
  const [moment] = await classifyReviewedGame({
    moves: [played], evaluations: [bestEval, punishEval],
    playerColor: "white", result: "win", termination: "fixture",
    search: async (board, _nodes, move) => board.fen() !== before.fen() ? evalLine(0, move!) :
      move ? evalLine(-160, move, ...punishEval.pv) : bestEval,
  });
  expect(moment).toMatchObject({
    motif: ["hangingPiece"], tacticalLesson: true,
    explanation: ["You played Rb1. Your opponent can start with Nb4. Nxa2 wins the pawn on a2.", "Try Bg3."],
  });
});

it("limits rechecks when multiple candidates are near the same threshold", async () => {
  const { moves } = playLine(new Chess(), ["e2e4", "e7e5", "g1f3", "b8c6", "f1b5"]);
  const rechecked: string[] = [];
  const moments = await classifyReviewedGame({
    moves, evaluations: Array.from({ length: 6 }, () => evalLine(72)),
    playerColor: "white", result: "win", termination: "fixture",
    confirmationProfile: { nodes: 100, recheckNodes: 200, maxRechecks: 1 },
    confirmationConcurrency: 2,
    search: async (board, nodes, searchMove) => {
      if (searchMove) return evalLine(-72, searchMove);
      if (nodes === 200) rechecked.push(board.fen());
      const played = moves.find((move) => move.before === board.fen())!;
      return evalLine(72, board.moves({ verbose: true }).find((move) => move.lan !== played.lan)!.lan);
    },
  });
  expect(rechecked).toEqual([moves[0]!.before]);
  expect(moments.map(({ ply }) => ply)).toEqual([0]);
});

it.each([100, 200])("keeps verified siblings when a %d-node probe is unavailable", async (unavailableAt) => {
  const { moves } = playLine(new Chess(), ["e2e4", "e7e5", "g1f3"]);
  const unavailable = new Error("Unrecoverable search timeout");
  const input: Parameters<typeof classifyReviewedGame>[0] = {
    moves, evaluations: Array.from({ length: 4 }, () => evalLine(72)),
    playerColor: "white", result: "win", termination: "fixture",
    confirmationProfile: { nodes: 100, recheckNodes: 200 },
    confirmationConcurrency: 2,
    search: async (board, nodes, forced) => {
      if (nodes === unavailableAt && board.fen() === moves[0]!.before) throw unavailable;
      return forced ? evalLine(-72, forced) : evalLine(72, "d2d4");
    },
  };
  await expect(classifyReviewedGame(input)).rejects.toBe(unavailable);
  await expect(classifyReviewedGame({ ...input, isUnavailableProbe: () => false })).rejects.toBe(unavailable);
  const moments = await classifyReviewedGame({ ...input, isUnavailableProbe: (error) => error === unavailable });
  expect(moments.map(({ ply }) => ply)).toEqual([2]);
});

it("explains a defender drawn onto the capture square", () => {
  const board = new Chess("rnb2rk1/p4N1p/1pp1pqp1/6N1/2pb1B2/3P4/P1P2PPP/1RQ2RK1 b - - 2 15");
  const { steps } = playLine(board, ["f8f7", "g5f7", "f6f7", "d3c4", "c6c5"], 5);
  expect(lineTactics(board, steps).get("deflection"))
    .toBe("Rxf7 can draw the knight onto f7, where Qxf7 can take it.");
});

describe("attributeMove", () => {
  it("says whose move a tactic is", () => {
    expect(attributeMove("You had", "Rxf7#", "Rxf7# gives checkmate.")).toBe("You had Rxf7#, which gives checkmate.");
    expect(attributeMove("Your opponent has", "Qxf7#", "Qxf7# gives checkmate.")).toBe("Your opponent has Qxf7#, which gives checkmate.");
    expect(attributeMove("Your opponent has", "Nb4", "Nxa2 wins the pawn on a2.")).toBe("Your opponent can start with Nb4. Nxa2 wins the pawn on a2.");
  });
});
