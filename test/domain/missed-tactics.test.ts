import { Chess } from "chess.js";
import { describe, expect, it } from "vitest";
import { classifyReviewedGame } from "../../src/domain/classify.ts";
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
    const [moment] = await classifyReviewedGame({
      moves: [played], evaluations: [fork, evalLine(-217, ...chosen.pv.slice(1))],
      playerColor: "black", result: "win", termination: "checkmated",
      search: async (position, _nodes, searchMove) => {
        if (position.fen() !== played.before) return evalLine(0, ...(searchMove ? [searchMove] : []));
        return searchMove === played.lan ? chosen : fork;
      },
    });
    expect(moment).toMatchObject({
      kind: "missed-tactic", side: "attack", tacticalLesson: true,
      patternKey: "missed-tactic:fork",
      explanation: ["You played Nc6.", "Nxf2+ forks the king and rook."],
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
