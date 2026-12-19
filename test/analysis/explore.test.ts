import { Chess } from "chess.js";
import { afterEach, expect, it, vi } from "vitest";
import { analysisEngine } from "../../src/server/analysis/engine.ts";
import type { AnalysisRequest } from "../../src/server/analysis/index.ts";
import { route } from "../../src/server/analysis/review.ts";
import { positionSearch } from "../../src/web/review/search.ts";
import { travel } from "../../src/web/analysis/shared/step.ts";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function explore(fen: unknown) {
  const sendJson = vi.fn();
  expect(await route({ method: "POST", sub: "review/explore", body: async () => ({ fen }), sendJson } as unknown as AnalysisRequest)).toBe(true);
  return sendJson.mock.calls[0];
}

it("rejects malformed, oversized and impossible positions before starting the engine", async () => {
  const engine = vi.spyOn(analysisEngine, "analyse").mockResolvedValue([]);
  for (const fen of [null, 123, "8".repeat(150), "8/8/8/8/8/8/8/8 w - - 0 1",
    "8/8/8/8/8/5k2/4K3/8 w - - 0 1", "k7/8/8/8/8/8/8/R3K3 w - - 0 1",
    "k7/8/8/8/8/8/8/4K3 w K - 0 1", "k7/8/8/8/8/8/8/4K3 w - e6 0 1",
    "k7/8/8/8/8/8/8/4K3", new Chess().fen() + "\ngo depth 2"]) {
    expect(await explore(fen)).toMatchObject([400, { error: expect.any(String) }]);
  }
  expect(engine).not.toHaveBeenCalled();
});

it("shares an interactive search by FEN and returns short legal SAN lines from White’s perspective", async () => {
  const board = new Chess();
  board.move("e4");
  const engine = vi.spyOn(analysisEngine, "analyse").mockResolvedValue([
    { move: "c7c5", cp: -32, mate: null, pv: ["c7c5", "g1f3", "d7d6", "d2d4", "c5d4", "f3d4"] },
    { move: "e7e5", cp: -41, mate: null, pv: ["e7e5", "f1c4"] },
  ]);
  const [a, b] = await Promise.all([explore(board.fen()), explore(board.fen())]);
  expect(a).toMatchObject([200, { eval: "+0.3", lines: [
    { uci: "c7c5", san: "c5", cp: 32, pv: ["c5", "Nf3", "d6", "d4", "cxd4"] },
    { uci: "e7e5", cp: 41, pv: ["e5", "Bc4"] },
  ] }]);
  expect(b).toEqual(a);
  expect(await explore(board.fen())).toEqual(a);
  expect(engine).toHaveBeenCalledTimes(1);
  expect(engine).toHaveBeenCalledWith(board.fen(), { nodes: 55_000, multiPv: 3 });
});

it("retries a failed search, scores mate and skips searches for terminal positions", async () => {
  const board = new Chess();
  for (const move of ["f3", "e5", "g4"]) board.move(move);
  const engine = vi.spyOn(analysisEngine, "analyse").mockResolvedValueOnce([])
    .mockResolvedValue([{ move: "d8h4", cp: 9999, mate: 1, pv: ["d8h4"] }]);
  expect(await explore(board.fen())).toMatchObject([503, {}]);
  expect(await explore(board.fen())).toMatchObject([200, { eval: "-M1", lines: [{ mate: -1, san: "Qh4#" }] }]);
  board.move("Qh4#");
  expect(await explore(board.fen())).toMatchObject([200, { eval: "-M0", white: 0, lines: [] }]);
  expect(await explore("k7/8/8/8/8/8/8/4K3 w - - 0 1")).toMatchObject([200, { eval: "0.0", white: 50, lines: [] }]);
  expect(engine).toHaveBeenCalledTimes(2);
});

it("debounces rapid moves, ignores stale replies even after parsing starts and cancels on exit", async () => {
  vi.useFakeTimers();
  const slow = Promise.withResolvers<unknown>();
  const fetch = vi.fn().mockResolvedValueOnce({ ok: true, json: () => slow.promise })
    .mockResolvedValueOnce({ ok: true, json: () => ({ eval: "+0.4" }) });
  vi.stubGlobal("fetch", fetch);
  const search = positionSearch({ player: "test", token: "" });
  const render = vi.fn();
  search.analyse("skipped", render);
  search.analyse("slow", render);
  await vi.advanceTimersByTimeAsync(150);
  search.analyse("fast", render);
  await vi.advanceTimersByTimeAsync(150);
  slow.resolve({ eval: "-M2" });
  search.analyse("exiting", render);
  search.cancel();
  await vi.advanceTimersByTimeAsync(150);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(render.mock.calls).toEqual([[{ eval: "+0.4" }]]);
});

it.each([
  ["r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1", "O-O", ["e1g1", "h1f1"], undefined],
  ["r3k2r/8/8/8/8/8/8/R3K2R b KQkq - 0 1", "O-O-O", ["e8c8", "a8d8"], undefined],
  ["k7/8/8/3pP3/8/8/8/4K3 w - d6 0 2", "exd6", ["e5d6"], "d5"],
  ["k6r/6P1/8/8/8/8/8/4K3 w - - 0 1", "gxh8=N", ["g7h8"], "h8"],
] as const)("reverses the exact piece moves and captures for %s %s", (fen, san, slides, capture) => {
  const move = new Chess(fen).move(san);
  const forward = travel(move, false);
  const reverse = travel(move, true);
  expect(forward.fen).toBe(move.after);
  expect(reverse.fen).toBe(fen);
  expect(forward.slides.map(s => s.from + s.to)).toEqual(slides);
  expect(reverse.slides.map(s => s.to + s.from)).toEqual(slides);
  expect(forward.capture?.at).toBe(capture);
  expect(reverse.capture).toEqual(forward.capture);
  expect(forward.promoteTo).toBe(move.promotion);
  expect(reverse.promoteTo).toBe(move.promotion ? "p" : undefined);
});
