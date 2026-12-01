// Child-process Rivet runner for Step 1 bank tests (survives/restarts via RIVETKIT_STORAGE_PATH).
import { createChessComImporter } from "../../src/import/chesscom.ts";
import { createChessRegistry } from "../../src/registry.ts";

const port = Number(process.env.TEST_ENGINE_PORT);
const mockBaseUrl = process.env.TEST_CHESSCOM_BASE_URL;
const defaultPollIntervalMs = Number(process.env.TEST_POLL_INTERVAL_MS ?? 5 * 60_000);
const overdueWakeGraceMs = Number(process.env.TEST_OVERDUE_GRACE_MS ?? 250);
const recoveryWakeDelayMs = Number(process.env.TEST_RECOVERY_WAKE_DELAY_MS ?? 400);
const sleepTimeoutMs = Number(process.env.TEST_SLEEP_TIMEOUT_MS ?? 30_000);
const crashAfterCommitOp = process.env.TEST_CRASH_AFTER_COMMIT_OP ?? "";
const crashAfterCommitPlayer = process.env.TEST_CRASH_AFTER_COMMIT_PLAYER ?? "";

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
    recoveryWakeDelayMs,
    sleepTimeoutMs,
    onWake: (info) => {
      process.send?.({ event: "onWake", ...info, at: Date.now() });
    },
    onSleep: (info) => {
      process.send?.({ event: "onSleep", ...info, at: Date.now() });
    },
    onAfterPoll: (info) => {
      process.send?.({ event: "afterPoll", ...info, at: Date.now() });
    },
    onAfterSqliteCommitBeforeSchedule: async (info) => {
      process.send?.({ event: "afterSqliteCommitBeforeSchedule", ...info, at: Date.now() });
      if (
        crashAfterCommitOp &&
        info.operation === crashAfterCommitOp &&
        (!crashAfterCommitPlayer || info.playerId === crashAfterCommitPlayer)
      ) {
        // Explicit barrier: pause until parent test sends SIGKILL.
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
