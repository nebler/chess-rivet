import { Chess } from "chess.js";
import { Effect } from "effect";
import { afterEach, expect, it, vi } from "vitest";
import { chooseMove, humanModel, humanMove, makeMoveChooser, seesMistake, type BotInput } from "../../src/bot/index.ts";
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
  // Above the strongest model the favourite is played more often, and the mistakes stay possible.
  const strong = Array.from({ length: 4000 }, (_, i) => humanMove("match:" + i, moves, 2_200));
  expect(strong.filter(move => move === "e2e4").length / strong.length).toBeGreaterThan(0.85);
  expect(strong).toContain("g2g4");
  const strongest = Array.from({ length: 4000 }, (_, i) => humanMove("match:" + i, moves, 9_000));
  expect(strongest).toContain("g2g4");
});

it("takes the human model of the same strength and mixes the two nearest", () => {
  const share = (elo: number, model: number) =>
    Array.from({ length: 2000 }, (_, i) => humanModel("match:" + i, elo)).filter(chosen => chosen === model).length / 2000;
  expect(share(200, 1100)).toBe(1);
  expect(share(600, 1100)).toBe(1);
  expect(share(700, 1100)).toBeCloseTo(0.5, 1);
  expect(share(700, 1200)).toBeCloseTo(0.5, 1);
  expect(share(1400, 1500)).toBe(1);
  expect(share(1900, 1900)).toBe(1);
  expect(share(2500, 1900)).toBe(1);
});

it("plays a line prepared against the player instead of its own mistake, unless the line loses", async () => {
  const history = ["d2d4"];
  const board = new Chess();
  board.move("d2d4");
  const line = { name: "Englund Gambit", color: "white" as const, moves: ["d2d4", "e7e5"], weight: 0.5, gamesSeen: 3,
    behavior: "Heads for a position where you went wrong before", prepared: true };
  const human = async () => new Map([["g7g5", 0.99], ["d7d5", 0.01]]);
  const reply = (cost: number) => Effect.runPromise(makeMoveChooser({
    evaluate: fixedEvaluation(["d7d5"], uci => uci === "d7d5" ? -20 : uci === "e7e5" ? -20 - cost : -400),
  }, human)({ ...input(board.fen()), history, style: { ...style, openingTargets: [line] } }));
  expect(await reply(110)).toMatchObject({ san: "e5", planId: "opening", reason: line.behavior });
  expect((await reply(300)).san).not.toBe("e5");
});

it("sees more of its mistakes the further it is above the strongest model, never all of them", () => {
  const share = (elo: number) => Array.from({ length: 2000 }, (_, i) => seesMistake("match:" + i, elo)).filter(Boolean).length / 2000;
  expect(share(1_900)).toBe(0);
  expect(share(2_200)).toBeCloseTo(0.4, 1);
  expect(share(2_500)).toBeCloseTo(0.8, 1);
  expect(share(9_000)).toBeLessThan(0.85);
});

it("plays what the human model draws, and in a chosen opening leaves out what hardly anybody plays there", async () => {
  const human = async () => new Map([["e7e5", 0.5], ["c7c5", 0.3], ["e7e6", 0.17], ["a7a6", 0.03]]);
  const board = new Chess();
  board.move("e2e4");
  const chooser = makeMoveChooser({ evaluate: fixedEvaluation(["d7d5"], () => -20) }, human);
  const replies = async (overrides: Partial<BotInput>) => {
    const count = new Map<string, number>();
    for (let i = 0; i < 300; i++) {
      const { uci } = await Effect.runPromise(chooser({ ...input(board.fen()), history: ["e2e4"], seed: "match:" + i, ...overrides }));
      count.set(uci, (count.get(uci) ?? 0) + 1);
    }
    return (uci: string) => (count.get(uci) ?? 0) / 300;
  };
  const anybody = await replies({});
  expect(anybody("e7e5")).toBeCloseTo(0.5, 1);
  expect(anybody("c7c5")).toBeCloseTo(0.3, 1);
  expect(anybody("a7a6")).toBeGreaterThan(0);
  // Nobody of this strength thinks of the engine's favourite.
  expect(anybody("d7d5")).toBe(0);
  const opening = { moves: ["e2e4"] };
  expect((await replies({ opening }))("a7a6")).toBe(0);
  expect((await replies({ opening, targetElo: 500 }))("a7a6")).toBeGreaterThan(0);
});

it("does not leave the opening for a move at your weak spot that hardly anybody would play", async () => {
  const board = new Chess();
  const history = ["e4", "c5", "Nf3", "Nc6", "Bc4"].map((san) => board.move(san).lan);
  const targetPatterns = [{ kind: "blunder" as const, patternKey: "win-drop:blunder", weight: 1, gamesSeen: 2, occurrences: 2 }];
  const reply = (share: number) => Effect.runPromise(makeMoveChooser({ evaluate: fixedEvaluation(["e7e5"]) },
    async () => new Map([["e7e6", 1 - share], ["g8f6", share]]))({ ...input(board.fen()), history, style: { ...style, targetPatterns } }));
  expect((await reply(0.2)).san).toBe("Nf6");
  expect((await reply(0.02)).san).toBe("e6");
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
