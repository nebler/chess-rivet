import { Chess } from "chess.js";
import { Effect } from "effect";
import { afterEach, expect, it, vi } from "vitest";
import { chooseMove, humanMove, makeMoveChooser, type BotInput } from "../../src/bot/index.ts";
import { maiaWeights } from "../../src/engines/maia.ts";
import type { EvaluateRequest } from "../../src/engines/service.ts";
import { escapeMove, exposedKingFen, exposedKingHistory, matingMistake } from "./fixtures/mate-in-five.ts";

const initial = new Chess().fen();
const style: BotInput["style"] = {
  version: 1, generation: 1, aggression: 0, minGamesForStyleChange: 3, targetPatterns: [],
};
const input = (fen = initial): BotInput => ({
  fen, history: [], seed: "match-1:0", targetElo: 1500, style, deadlineMs: Date.now() + 8_000,
});

afterEach(() => vi.unstubAllEnvs());

function fixedEvaluation(choices: readonly string[], cp: (uci: string) => number = () => 25) {
  return async ({ searchMove, searchMoves, multiPv = 1 }: EvaluateRequest) => {
    const variations = (searchMove ? [searchMove] : searchMoves ?? choices.slice(0, multiPv))
      .map((uci) => ({ pv: [uci], cp: cp(uci) }));
    return { ...variations[0]!, variations };
  };
}


it("returns the same move and candidates for the same seed", async () => {
  vi.stubEnv("MAIA_WEIGHTS_PATH", "");
  vi.stubEnv("MAIA_WEIGHTS_DIR", "");
  const pick = makeMoveChooser({ evaluate: fixedEvaluation(["d2d4", "e2e4"]) });
  const first = await Effect.runPromise(pick(input()));
  const second = await Effect.runPromise(pick(input()));
  expect(first).toEqual(second);
});

it("draws the human move with the model's own chances, mistakes included", () => {
  const moves = [{ uci: "e2e4", prior: 0.7 }, { uci: "g2g4", prior: 0.2 }, { uci: "f2f3", prior: 0.1 }, { uci: "a2a3", prior: 0 }];
  const drawn = Array.from({ length: 4000 }, (_, i) => humanMove("match:" + i, moves));
  const share = (uci: string) => drawn.filter(move => move === uci).length / drawn.length;
  expect(share("e2e4")).toBeCloseTo(0.7, 1);
  expect(share("g2g4")).toBeCloseTo(0.2, 1);
  expect(share("a2a3")).toBe(0);
  expect(humanMove("match:1", moves)).toBe(humanMove("match:1", moves));
  expect(humanMove("match:1", [])).toBeUndefined();
  // Below the weakest model the same moves are spread wider, without the ones nobody plays.
  const weak = [...moves.slice(0, 3), { uci: "h2h4", prior: 0.005 }];
  const spread = Array.from({ length: 4000 }, (_, i) => humanMove("match:" + i, weak, 350));
  const first = spread.filter(move => move === "e2e4").length / spread.length;
  expect(first).toBeGreaterThan(0.5);
  expect(first).toBeLessThan(0.63);
  expect(spread).not.toContain("h2h4");
});

it("filters a queen sacrifice and prefers a safe missed-threat motif", async () => {
  vi.stubEnv("MAIA_WEIGHTS_PATH", "");
  vi.stubEnv("MAIA_WEIGHTS_DIR", "");
  const fen = "4k3/8/2p5/3r4/8/8/4Q3/4K3 w - - 0 1";
  const evaluate = fixedEvaluation(["e2f1", "e2d3", "e2e4"], (uci) => uci === "e2d3" ? -900 : 20);
  const chooser = makeMoveChooser({ evaluate });
  const position = input(fen);
  position.style = {
    ...style,
    targetPatterns: [{ kind: "missed-threat", patternKey: "missed-threat", weight: 1, gamesSeen: 4, occurrences: 4 }],
  };
  const reply = await Effect.runPromise(chooser(position));
  expect(reply.candidates.map(({ uci }) => uci)).not.toContain("e2d3");
  expect(reply.uci).toBe("e2e4");
  expect(reply.candidates[0]?.exploit).toBeGreaterThan(0);
});

it("uses Stockfish when lc0 is absent", async () => {
  vi.stubEnv("MAIA_WEIGHTS_PATH", "/missing-maia-1500.pb.gz");
  vi.stubEnv("LC0_PATH", "/missing-lc0");
  const reply = await Effect.runPromise(chooseMove(input()));
  expect(reply.source).toBe("stockfish-limited");
  expect(new Chess().move(reply.uci).san).toBe(reply.san);
}, 12_000);

it.skipIf(!maiaWeights(1500))("uses Maia policy (requires MAIA_WEIGHTS_PATH or MAIA_WEIGHTS_DIR)", async () => {
  const reply = await Effect.runPromise(chooseMove(input()));
  expect(reply.source).toBe("maia");
  expect(reply.candidates.some(({ prior }) => prior > 0)).toBe(true);
}, 12_000);

it("fails an expired deadline before starting a search", async () => {
  await expect(Effect.runPromise(chooseMove({ ...input(), deadlineMs: Date.now() - 1 })))
    .rejects.toThrow("Bot deadline expired");
});

it("uses the safe fork for a fork profile and rejects an alternative that allows mate", async () => {
  vi.stubEnv("MAIA_WEIGHTS_PATH", "");
  vi.stubEnv("MAIA_WEIGHTS_DIR", "");
  const fen = "4k3/3q4/8/8/4N3/8/8/4K3 w - - 0 1";
  const evaluate = fixedEvaluation(["e4g3", "e4f6", "e4d6"], (uci) => uci === "e4d6" ? -9998 : 20);
  const chooser = makeMoveChooser({ evaluate });
  const position = input(fen);
  expect((await Effect.runPromise(chooser(position))).uci).toBe("e4g3");
  const reply = await Effect.runPromise(chooser({ ...position, style: {
    ...style,
    targetPatterns: [{ kind: "missed-threat", patternKey: "fork", exploit: "fork", weight: 1, gamesSeen: 2, occurrences: 2 }],
  } }));
  expect(reply).toMatchObject({ san: "Nf6+", planId: "fork", reason: "Fork your king or pieces" });
  expect(reply.candidates).toHaveLength(2);
  expect(reply.candidates[0]?.exploit).toBe(1);
});

it("uses actual moves to follow a weak opening as the correct color", async () => {
  vi.stubEnv("MAIA_WEIGHTS_PATH", "");
  vi.stubEnv("MAIA_WEIGHTS_DIR", "");
  const evaluate = vi.fn(fixedEvaluation(["d2d4", "e2e4"]));
  const chooser = makeMoveChooser({ evaluate });
  const opening = {
    name: "Open Game", color: "black" as const, moves: ["e2e4", "e7e5", "g1f3", "b8c6"],
    weight: 1, gamesSeen: 2, behavior: "Replay the early moves from your Open Game games as black",
  };
  const position = input();
  const reply = await Effect.runPromise(chooser({ ...position, style: { ...style, openingTargets: [opening] } }));
  expect(reply).toMatchObject({ san: "e4", planId: "opening", reason: opening.behavior });
  expect(evaluate.mock.calls.every(([request]) => request.searchMove === undefined)).toBe(true);
  const otherSide = await Effect.runPromise(chooser({
    ...position, style: { ...style, openingTargets: [{ ...opening, color: "white" }] },
  }));
  expect(otherSide).toMatchObject({ san: "d4" });
});

it("ranks a new loose-piece threat above a quiet move for a generic blunder profile", async () => {
  vi.stubEnv("MAIA_WEIGHTS_PATH", "");
  vi.stubEnv("MAIA_WEIGHTS_DIR", "");
  const board = new Chess();
  const history = ["e4", "c5", "Nf3", "Nc6", "Bc4"].map((san) => board.move(san).lan);
  const position = { ...input(board.fen()), history };
  const evaluate = fixedEvaluation(["e7e5", "g8f6"]);
  const chooser = makeMoveChooser({ evaluate });
  expect((await Effect.runPromise(chooser(position))).san).toBe("e5");
  const reply = await Effect.runPromise(chooser({ ...position, style: {
    ...style,
    targetPatterns: [{ kind: "blunder", patternKey: "win-drop:blunder", weight: 1, gamesSeen: 2, occurrences: 2 }],
  } }));
  expect(reply).toMatchObject({ san: "Nf6", reason: "Give checks and create loose-piece threats" });
});

it("keeps the verified Stockfish move when a preferred candidate has no exact score", async () => {
  vi.stubEnv("MAIA_WEIGHTS_PATH", "");
  vi.stubEnv("MAIA_WEIGHTS_DIR", "");
  const proposals = fixedEvaluation(["d2d4", "e2e4"]);
  const chooser = makeMoveChooser({
    evaluate: (request) => request.searchMoves
      ? Promise.resolve({ pv: [], cp: 25, variations: [] })
      : proposals(request),
  });
  const reply = await Effect.runPromise(chooser({
    ...input(),
    style: { ...style, openingTargets: [{
      name: "Open Game", color: "black", moves: ["e2e4"], weight: 1, gamesSeen: 2, behavior: "Play e4",
    }] },
  }));
  expect(reply).toMatchObject({ san: "d4", candidates: [{ uci: "d2d4" }] });
});

it.each([-9995, undefined])("keeps c6 when the deeper Kd6 probe returns %s", async (deepScore) => {
  vi.stubEnv("MAIA_WEIGHTS_PATH", "");
  vi.stubEnv("MAIA_WEIGHTS_DIR", "");
  const board = new Chess();
  const history = exposedKingHistory.split(/\s+/).map((san) => board.move(san).lan);
  expect(board.fen()).toBe(exposedKingFen);
  expect(history).toHaveLength(53);
  const evaluate = vi.fn(async (request: EvaluateRequest) => {
    if (request.searchMove) {
      if (request.searchMove === matingMistake && deepScore === undefined) throw new Error("Search timed out");
      return { pv: [request.searchMove], cp: request.searchMove === escapeMove ? -1132 : deepScore! };
    }
    if (request.searchMoves) return { pv: [matingMistake], cp: -1114 };
    if (request.multiPv) return { pv: [matingMistake], cp: -1114 };
    return { pv: [escapeMove], cp: -1091 };
  });
  const reply = await Effect.runPromise(makeMoveChooser({ evaluate })({ ...input(board.fen()), history, targetElo: 1125 }));
  expect(reply).toMatchObject({ uci: escapeMove, san: "c6", candidates: [{ uci: escapeMove }] });
  const checks = evaluate.mock.calls.map(([request]) => request).filter(({ searchMove }) => searchMove);
  expect(checks.map(({ searchMove }) => searchMove)).toEqual([escapeMove, matingMistake]);
  expect(checks[0]!.searchNodes).toBe(checks[1]!.searchNodes);
  expect(checks[0]!.searchNodes).toBeGreaterThan(24_000);
});
