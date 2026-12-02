import { Chess } from "chess.js";
import { describe, expect, it } from "vitest";
import { classifyReviewedGame } from "../../src/domain/classify.ts";
import { SCAN_NODES, terminalScore, type ReviewSearch } from "../../src/domain/threats.ts";
import { SupervisedEngineService } from "../../src/engines/service.ts";

describe("pinned Stockfish review rules", () => {
  it.each([
    {
      fen: "7k/p7/8/8/8/8/r3Q3/4K3 w - - 0 1",
      move: "e1f1", result: "win", kind: "missed-threat",
      motif: "hangingPiece", reply: "a2e2",
    },
    {
      fen: "k7/8/2K5/2Q5/8/8/8/8 w - - 0 1",
      move: "c5b6", result: "draw", kind: "thrown-win",
      motif: "queenEndgame", reply: undefined,
    },
  ] as const)("confirms $kind on $move", async ({ fen, move, result, kind, motif, reply }) => {
    const engine = new SupervisedEngineService();
    const search: ReviewSearch = (position, nodes, searchMove) => {
      const history = position.history({ verbose: true });
      return engine.evaluate({
        fen: history[0]?.before ?? position.fen(), history: history.map((step) => step.lan),
        searchNodes: nodes, searchMove,
      });
    };
    try {
      const before = new Chess(fen);
      const after = new Chess(fen);
      const played = after.move(move);
      const evaluations = [
        await search(before, SCAN_NODES),
        terminalScore(after) ?? await search(after, SCAN_NODES),
      ];
      const [moment] = await classifyReviewedGame({
        moves: [played], evaluations, playerColor: "white", result, termination: "fixture", search,
      });
      expect(moment?.kind).toBe(kind);
      expect(moment?.motif).toContain(motif);
      expect(moment?.punishLine[0]?.uci).toBe(reply);
    } finally {
      await engine.close();
    }
  }, 15_000);
});
