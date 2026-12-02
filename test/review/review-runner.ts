// Child-process Rivet runner for Step 3 resumable review + nemesis crash tests.
import { Chess } from "chess.js";
import { createHash } from "node:crypto";
import type { EngineEvalRequest, EngineService, PositionEvaluation } from "../../src/domain/types.ts";
import { createChessComImporter } from "../../src/import/chesscom.ts";
import { createChessRegistry } from "../../src/registry.ts";

const port = Number(process.env.TEST_ENGINE_PORT);
const mockBaseUrl = process.env.TEST_CHESSCOM_BASE_URL;
const sliceSize = Number(process.env.TEST_SLICE_SIZE ?? 4);
const leaseMs = Number(process.env.TEST_LEASE_MS ?? 800);
const evalDelayMs = Number(process.env.TEST_EVAL_DELAY_MS ?? 10);
const crashAfterNemesisPlayer = process.env.TEST_CRASH_AFTER_NEMESIS_PLAYER ?? "";

/**
 * Deterministic test engine whose centipawn score depends strictly on the FEN
 * (and produces clear mistakes/blunders at specific plies of our test game),
 * guaranteeing identical moments regardless of how many slices or restarts occur.
 */
function createDeterministicTestEngine(): EngineService {
  return {
    async evaluate(req: EngineEvalRequest): Promise<PositionEvaluation> {
      if (evalDelayMs > 0) {
        await new Promise((r) => setTimeout(r, evalDelayMs));
      }
      // Parse halfmove / fullmove from FEN so specific plies yield deterministic drops.
      const board = new Chess(req.fen);
      for (const uci of req.history ?? []) board.move(uci);
      const fen = board.fen();
      const parts = fen.split(" ");
      const side = parts[1];
      const fullmove = Number(parts[5] ?? "1");

      // Create realistic, deterministic evaluations from side-to-move POV:
      // On move 4 (white plays a blunder), position before is +150 for white, after is +350 for black.
      // On move 6 (white plays a mistake), position before is +50 for white, after is +220 for black.
      let whiteCp = 30;
      if (fullmove === 4 && side === "w") whiteCp = 180;
      else if (fullmove === 4 && side === "b") whiteCp = -380;
      else if (fullmove === 5 && side === "w") whiteCp = -350;
      else if (fullmove === 5 && side === "b") whiteCp = -100;
      else if (fullmove === 6 && side === "w") whiteCp = 80;
      else if (fullmove === 6 && side === "b") whiteCp = -220;
      else {
        // Stable small hash perturbation (-20..+20) based purely on FEN
        const h = createHash("sha256").update(fen).digest()[0]!;
        whiteCp = (h % 41) - 20;
      }

      const actual = side === "w" ? (fullmove === 4 ? "d2d3" : fullmove === 6 ? "c2c3" : null) : null;
      const best = board.moves({ verbose: true }).find((move) => move.lan !== actual);
      if (req.searchMove) board.move(req.searchMove);
      const score = req.searchMove === actual ? (fullmove === 4 ? -380 : -220) : whiteCp;
      const cp = side === "w" ? score : -score;
      return {
        cp,
        mate: false,
        mateIn: null,
        pv: req.searchMove ? [req.searchMove] : best ? [best.lan] : [],
        nodes: 100_000,
      };
    },
  };
}

const importer = createChessComImporter({
  ...(mockBaseUrl ? { baseUrl: mockBaseUrl } : {}),
});

const registry = createChessRegistry({
  startEngine: true,
  startServices: false,
  engineHost: "127.0.0.1",
  enginePort: port,
  noWelcome: true,
  nemesis: {
    ownerToken: "test-owner-token",
  },
  bank: {
    importer,
    engine: createDeterministicTestEngine(),
    defaultPollIntervalMs: 10 * 60_000,
    overdueWakeGraceMs: 200,
    sliceSize,
    leaseMs,
    onAfterReviewSlice: (info) => {
      process.send?.({ event: "afterReviewSlice", ...info, at: Date.now() });
    },
    onAfterNemesisApplyBeforeBankRecord: async (info) => {
      process.send?.({
        event: "afterNemesisBeforeBankRecord",
        ...info,
        at: Date.now(),
      });
      if (crashAfterNemesisPlayer && info.playerId === crashAfterNemesisPlayer) {
        // Explicit barrier: pause until the parent test sends SIGKILL.
        await new Promise<void>(() => {});
      }
    },
  },
});

try {
  await registry.startAndWait();
  process.send?.({ ready: true });
} catch (err) {
  console.error(err);
  process.exit(1);
}
