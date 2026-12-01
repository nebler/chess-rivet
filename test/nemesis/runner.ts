import { setup } from "rivetkit";
import { createNemesisActor } from "../../src/actors/nemesis/index.ts";

const port = Number(process.env.NEMESIS_TEST_PORT);
if (!Number.isInteger(port) || port <= 0) {
  throw new Error(`Invalid NEMESIS_TEST_PORT: ${process.env.NEMESIS_TEST_PORT}`);
}

const ownerToken = process.env.NEMESIS_TEST_OWNER_TOKEN || undefined;

const registry = setup({
  use: {
    nemesis: createNemesisActor({
      ...(ownerToken ? { ownerToken } : {}),
      sleepTimeout: 1000,
    }),
  },
  startEngine: true,
  startServices: false,
  engineHost: "127.0.0.1",
  enginePort: port,
  noWelcome: true,
});

try {
  await registry.startAndWait();
  process.send?.({ ready: true });
} catch (error) {
  console.error(error);
  process.exit(1);
}
