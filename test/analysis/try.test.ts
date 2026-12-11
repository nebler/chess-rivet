import { Chess } from "chess.js";
import { afterEach, expect, it, vi } from "vitest";
import { analysisEngine } from "../../src/server/analysis/engine.ts";
import type { AnalysisRequest } from "../../src/server/analysis/index.ts";
import { route } from "../../src/server/analysis/moment.ts";

afterEach(() => vi.restoreAllMocks());

async function attempt(fen: string, uci: string, owner: string) {
  const sendJson = vi.fn();
  await route({ method: "POST", sub: "moment/try", body: async () => ({ fen, uci, owner }), sendJson } as unknown as AnalysisRequest);
  return sendJson.mock.calls[0];
}

it("doesn't play for the wrong side or treat a missing engine reply as a draw", async () => {
  const engine = vi.spyOn(analysisEngine, "analyse").mockResolvedValue([]);
  const fen = new Chess().fen();
  expect(await attempt(fen, "e2e4", "black")).toMatchObject([400, { error: "illegal move" }]);
  expect(engine).not.toHaveBeenCalled();
  expect(await attempt(fen, "e2e4", "white")).toMatchObject([500, { error: expect.any(String) }]);
});

it("ends free play on either player's mate and scores it from the owner's side", async () => {
  const game = new Chess();
  game.move("f3");
  game.move("e5");
  const engine = vi.spyOn(analysisEngine, "analyse").mockResolvedValue([{ move: "d8h4", pv: ["d8h4"], cp: 9999, mate: 1 }]);
  expect(await attempt(game.fen(), "g2g4", "white")).toMatchObject([200, { win: 0, ended: true, reply: { san: "Qh4#" } }]);
  game.move("g4");
  expect(await attempt(game.fen(), "d8h4", "black")).toMatchObject([200, { win: 100, ended: true, reply: null }]);
  expect(engine).toHaveBeenCalledTimes(1);
});
