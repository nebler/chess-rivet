// Child-process Rivet runner for Step 1 bank tests (survives/restarts via RIVETKIT_STORAGE_PATH).
import { createChessComImporter } from "../../src/import/chesscom.ts";
import { createChessRegistry } from "../../src/registry.ts";

const port = Number(process.env.TEST_ENGINE_PORT);
const mockBaseUrl = process.env.TEST_CHESSCOM_BASE_URL;
const defaultPollIntervalMs = Number(process.env.TEST_POLL_INTERVAL_MS ?? 5 * 60_000);
const overdueWakeGraceMs = Number(process.env.TEST_OVERDUE_GRACE_MS ?? 250);

const importer = createChessComImporter({
  ...(mockBaseUrl ? { baseUrl: mockBaseUrl } : {}),
});

const registry = createChessRegistry({
  startEngine: true,
  startServices: false,
  engineHost: "127.0.0.1",
  enginePort: port,
  noWelcome: true,
  bank: {
    importer,
    defaultPollIntervalMs,
    overdueWakeGraceMs,
    onAfterPoll: (info) => {
      process.send?.({ event: "afterPoll", ...info, at: Date.now() });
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
