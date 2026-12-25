import { createClient } from "rivetkit/client";
import type { ChessRegistry } from "../../src/registry.ts";
import { Chess } from "chess.js";
import { createChessRegistry } from "../../src/registry.ts";
import { startHttpServer } from "../../src/server/http.ts";

let retryAttempts = 0;
let lostAcknowledgement = false;
const registry = createChessRegistry({
  startEngine: true,
  startServices: false,
  engineHost: "127.0.0.1",
  enginePort: Number(process.env.TEST_ENGINE_PORT),
  noWelcome: true,
  bank: {
    nemesisAuthToken: "test-internal",
    engine: { evaluate: async () => ({ cp: 0, mate: false, pv: [] }) },
  },
  match: {
    importRematch: async (game, send) => {
      const id = game.externalId;
      process.send?.({ event: "importAttempt", id, at: Date.now(), pgnHash: game.pgnHash, nemesisCommit: game.nemesisCommit });
      if (id === "import-retry" && process.env.TEST_IMPORT_RECOVERED !== "1") {
        throw new Error("Private bank error");
      }
      await send(id === "import-invalid" ? { ...game, gameId: "invalid" } : game);
      if (id === "import-lost-ack" && !lostAcknowledgement) {
        lostAcknowledgement = true;
        throw new Error("Response lost after bank commit");
      }
      process.send?.({ event: "imported", id, at: Date.now() });
    },
    choose: async ({ fen, seed }) => {
      process.send?.({ event: "choosing", seed, at: Date.now() });
      if (seed === "retry:0" && ++retryAttempts <= 2) throw new Error("Temporary engine failure");
      if (seed.startsWith("resign-thinking")) await new Promise((resolve) => setTimeout(resolve, 4_000));
      if (seed === "recovery:1" && process.env.TEST_PAUSE_REPLY === "1") await new Promise<void>(() => {});
      if (seed.startsWith("repetition:")) {
        return { uci: Number(seed.split(":")[1]) % 4 === 1 ? "g8f6" : "f6g8" };
      }
      const chess = new Chess(fen);
      return { uci: chess.moves({ verbose: true })[0]!.lan, planId: "fork", reason: "Test fork plan" };
    },
  },
});

await registry.startAndWait();
const http = await startHttpServer(createClient<ChessRegistry>({ endpoint: `http://127.0.0.1:${process.env.TEST_ENGINE_PORT}` }), { port: 0, ownerToken: "test-owner-token" });
process.send?.({ event: "http", url: http.url });
process.send?.({ ready: true });
