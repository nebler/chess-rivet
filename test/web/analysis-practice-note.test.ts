import { afterEach, expect, it, vi } from "vitest";
import { forgetAnalysisPractice, recentAnalysisPractice, rememberAnalysisPractice } from "../../src/web/analysisPractice.ts";

const game = { gameId: "game 1", pgnHash: "revision", opponent: "Marin" };
const moment = {
  ply: 0, moveNumber: 14, fenBefore: "4k3/3q4/8/8/4N3/8/7p/4K3 b - - 0 14",
  best: { uci: "h2h1q", from: "h2", to: "h1", san: "h1=Q+", win: 90, band: "held" as const },
};

afterEach(() => vi.unstubAllGlobals());

it("keeps only the latest legal analysis attempt for the current player until account switch", () => {
  const values = new Map<string, string>();
  vi.stubGlobal("sessionStorage", {
    setItem: (key: string, value: string) => values.set(key, value),
    getItem: (key: string) => values.get(key) ?? null,
    removeItem: (key: string) => values.delete(key),
  });
  const createElement = vi.fn();
  vi.stubGlobal("document", { createElement });
  const tryMove = (uci: string) => rememberAnalysisPractice("alex", game, moment, { uci, hinted: true });
  tryMove("h2h1n");
  tryMove("h2h1q");
  tryMove("h2h4");
  expect(values.size).toBe(1);
  expect(JSON.parse([...values.values()][0]!)).toMatchObject({
    san: "h1=Q+", matched: true, hinted: true, number: 14, game: "game 1", hash: "revision",
  });
  expect(recentAnalysisPractice("another player")).toBeNull();
  expect(createElement).not.toHaveBeenCalled();
  forgetAnalysisPractice();
  expect(values.size).toBe(0);
});

it("keeps the board usable when session storage is disabled", () => {
  vi.stubGlobal("sessionStorage", undefined);
  rememberAnalysisPractice("alex", game, moment, { uci: "h2h1q", hinted: false });
  expect(recentAnalysisPractice("alex")).toBeNull();
  forgetAnalysisPractice();
});
