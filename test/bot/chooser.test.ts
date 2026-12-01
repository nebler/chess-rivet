import { Chess } from "chess.js";
import { Effect } from "effect";
import { afterEach, expect, it, vi } from "vitest";
import { chooseMove, makeMoveChooser, type BotInput } from "../../src/bot/index.ts";
import { maiaWeights } from "../../src/engines/maia.ts";
import type { EvaluateRequest } from "../../src/engines/service.ts";

const initial = new Chess().fen();
const style: BotInput["style"] = {
  version: 1, generation: 1, aggression: 0, minGamesForStyleChange: 3, targetPatterns: [],
};
const input = (fen = initial): BotInput => ({
  fen, history: [], seed: "match-1:0", targetElo: 1500, style, deadlineMs: Date.now() + 8_000,
});

afterEach(() => vi.unstubAllEnvs());

it("returns the same move and candidates for the same seed", async () => {
  vi.stubEnv("MAIA_WEIGHTS_PATH", "");
  vi.stubEnv("MAIA_WEIGHTS_DIR", "");
  const first = await Effect.runPromise(chooseMove(input()));
  const second = await Effect.runPromise(chooseMove(input()));
  expect(first).toEqual(second);
});

it("filters a queen sacrifice and prefers a safe missed-threat motif", async () => {
  vi.stubEnv("MAIA_WEIGHTS_PATH", "");
  vi.stubEnv("MAIA_WEIGHTS_DIR", "");
  const fen = "4k3/8/2p5/3r4/8/8/4Q3/4K3 w - - 0 1";
  const evaluate = async ({ profile, searchMove }: EvaluateRequest) => {
    const uci = searchMove ?? ["e2f1", "e2d3", "e2e4"][(profile?.multiPv ?? 1) - 1] ?? "e2f1";
    return { pv: [uci], cp: uci === "e2d3" ? -900 : 20 };
  };
  const chooser = makeMoveChooser({ evaluate });
  const position = input(fen);
  position.style = {
    ...style,
    targetPatterns: [{ kind: "missed-threat", patternKey: "missed-threat", weight: 1, gamesSeen: 4, occurrences: 4 }],
  };
  const reply = await Effect.runPromise(chooser(position));
  expect(reply.candidates.map(({ uci }) => uci)).not.toContain("e2d3");
  expect(reply.uci).toBe("e2e4");
  expect(reply.candidates[0]?.exploit).toBe(1);
});

it("uses Stockfish when lc0 is absent", async () => {
  vi.stubEnv("MAIA_WEIGHTS_PATH", "/missing-maia-1500.pb.gz");
  vi.stubEnv("LC0_PATH", "/missing-lc0");
  const reply = await Effect.runPromise(chooseMove(input()));
  expect(reply.source).toBe("stockfish-limited");
  expect(new Chess().move(reply.uci).san).toBe(reply.san);
});

it.skipIf(!maiaWeights(1500))("uses Maia policy (requires MAIA_WEIGHTS_PATH or MAIA_WEIGHTS_DIR)", async () => {
  const reply = await Effect.runPromise(chooseMove(input()));
  expect(reply.source).toBe("maia");
  expect(reply.candidates.some(({ prior }) => prior > 0)).toBe(true);
});

it("fails an expired deadline before starting a search", async () => {
  await expect(Effect.runPromise(chooseMove({ ...input(), deadlineMs: Date.now() - 1 })))
    .rejects.toThrow("Bot deadline expired");
});
