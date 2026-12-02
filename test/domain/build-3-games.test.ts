import { Chess } from "chess.js";
import { expect, it } from "vitest";
import { classifyReviewedGame } from "../../src/domain/classify.ts";
import { lineTactics } from "../../src/domain/motifs.ts";
import { playLine } from "../../src/domain/threats.ts";
import type { PositionEvaluation } from "../../src/domain/types.ts";
import { discoveries, repeatedLesson } from "./fixtures/build-3-games.ts";

const score = (cp: number, ...pv: string[]): PositionEvaluation => ({ cp, mate: Math.abs(cp) >= 9000, pv });
const uci = (fen: string, moves: readonly string[]) => {
  const board = new Chess(fen);
  return moves.map((san) => board.move(san).lan);
};

it.each(discoveries)("explains the recapture in game $game ply $ply", ({ fen, branch, line, played, explanation }) => {
  const board = new Chess(fen);
  if (branch === "punishment") board.move(played);
  const { steps } = playLine(board, uci(board.fen(), line));
  expect(steps.map(({ san }) => san)).toEqual(line);
  const tactics = lineTactics(board, steps);
  expect(tactics.has("discoveredAttack")).toBe(false);
  expect(tactics.get("recapture")).toBe(explanation);
});

it("recognizes a discovered attack when the original target stays on the square", () => {
  const board = new Chess("k7/4q3/8/8/8/8/4B3/K3R3 w - - 0 1");
  const line = uci(board.fen(), ["Ba6", "Kb8", "Rxe7"]);
  expect(lineTactics(board, playLine(board, line).steps).get("discoveredAttack"))
    .toBe("Ba6 uncovers an attack on the queen on e7, which can fall to Rxe7.");
});

it("names the captured pawn's square when the reply is en passant", () => {
  const board = new Chess("k7/8/8/8/4p3/8/3P4/K2R4 w - - 0 1");
  const line = uci(board.fen(), ["d4", "exd3", "Rxd3"]);
  expect(lineTactics(board, playLine(board, line).steps).get("recapture"))
    .toBe("d4 opens the line for a recapture. If Black takes the pawn on d4 with exd3, Rxd3 recaptures the pawn.");
});

it("uses the second lesson slot for a different position in game 147457957422", async () => {
  const board = new Chess();
  for (const san of repeatedLesson.split(/\s+/)) board.move(san);
  const moves = board.history({ verbose: true });
  const repeated = [69, 73];
  const distinct = 1;
  expect(repeated.map((ply) => moves[ply]!.san)).toEqual(["Kh6", "Kh8"]);
  const bestLine = uci(moves[69]!.before, ["Kg8", "Qe8+", "Kg7", "Qe7+"]);
  const evaluations = Array.from({ length: moves.length + 1 }, () => score(0));
  for (const ply of repeated) {
    evaluations[ply] = score(150, ...bestLine);
    evaluations[ply + 1] = score(9999, "e7f8");
  }
  evaluations[distinct] = score(150, "d7d5");
  evaluations[distinct + 1] = score(200);
  const moments = await classifyReviewedGame({
    moves, evaluations, playerColor: "black", result: "loss", termination: "fixture",
    search: async (before, _nodes, forced) => {
      const ply = before.history().length;
      if (!forced) return evaluations[ply]!;
      if (forced !== moves[ply]?.lan) return score(0, forced);
      return score(-evaluations[ply + 1]!.cp, forced, ...evaluations[ply + 1]!.pv);
    },
  });
  expect(moments.map(({ ply }) => ply)).toEqual([distinct, 69]);
  expect(moments[1]!.explanation).toEqual(["You played Kh6. Your opponent has Qf8#, which gives checkmate.", "Try Kg8."]);
});

it("retains a second lesson when its history adds an immediate repetition draw", async () => {
  const board = new Chess();
  for (const san of ["Nf3", "Nf6", "Ng1", "Ng8", "Nf3", "Nf6", "Ng1", "e6"]) board.move(san);
  const moves = board.history({ verbose: true });
  const evaluations = Array.from({ length: moves.length + 1 }, (_, ply) =>
    ply === 3 || ply === 7 ? score(150, "d7d5") : ply === 4 || ply === 8 ? score(200) : score(0));
  const moments = await classifyReviewedGame({
    moves, evaluations, playerColor: "black", result: "loss", termination: "fixture",
    search: async (_before, _nodes, forced) => forced ? score(-200, forced) : score(150, "d7d5"),
  });
  expect(moments.map(({ ply }) => ply)).toEqual([3, 7]);
});
