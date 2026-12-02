import { setup } from "rivetkit";
import { createNemesisActor } from "../../src/actors/nemesis/index.ts";
import { runEmbeddedTestRegistry } from "./runner-lifecycle.ts";

const port = Number(process.env.NEMESIS_TEST_PORT);
if (!Number.isInteger(port) || port <= 0) {
  throw new Error(`Invalid NEMESIS_TEST_PORT: ${process.env.NEMESIS_TEST_PORT}`);
}

const ownerToken = process.env.NEMESIS_TEST_OWNER_TOKEN || undefined;
const internalToken = process.env.NEMESIS_TEST_INTERNAL_TOKEN || undefined;
const failAfterCommitGameId = process.env.NEMESIS_TEST_FAIL_AFTER_COMMIT_GAME_ID || undefined;
let failedOnce = false;

const registry = setup({
  use: {
    nemesis: createNemesisActor({
      ...(ownerToken ? { ownerToken } : {}),
      ...(internalToken ? { internalToken } : {}),
      ...(failAfterCommitGameId
        ? {
            onAfterGroveCommit: (info) => {
              if (!failedOnce && info.gameId === failAfterCommitGameId) {
                failedOnce = true;
                throw new Error("Simulated crash after grove commit before applied insert");
              }
            },
          }
        : {}),
      sleepTimeout: 1000,
    }),
  },
  startEngine: true,
  startServices: false,
  engineHost: "127.0.0.1",
  enginePort: port,
  noWelcome: true,
  shutdown: { disableSignalHandlers: true, gracePeriodMs: 2_000 },
});

await runEmbeddedTestRegistry(registry);
