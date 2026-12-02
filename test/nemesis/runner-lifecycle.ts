import { setTimeout as delay } from "node:timers/promises";
import {
  findEmbeddedRivetEnginePids,
  stopEmbeddedRivetEngines,
} from "../../src/server/main.ts";

export async function runEmbeddedTestRegistry(
  registry: { startAndWait(): Promise<unknown>; shutdown(): Promise<unknown> },
  closeResources?: () => Promise<void>,
): Promise<void> {
  const storage = process.env.RIVETKIT_STORAGE_PATH;
  let stopping = false;
  const startup = registry.startAndWait();

  async function stop(exitCode: number) {
    if (stopping) return;
    stopping = true;
    const before = await findEmbeddedRivetEnginePids(process.pid, storage);
    try {
      // Let an in-flight bootstrap finish transferring ownership of the embedded
      // process before asking the registry to shut down.
      await Promise.race([startup.catch(() => {}), delay(4_000)]);
      const cleanup = await Promise.race([
        Promise.allSettled([registry.shutdown(), closeResources?.()]),
        delay(5_000, null),
      ]);
      if (!cleanup) throw new Error("Timed out shutting down the test registry");
      for (const result of cleanup) {
        if (result.status === "rejected") throw result.reason;
      }
    } catch (error) {
      console.error(error);
      exitCode = 1;
    } finally {
      try {
        const after = await findEmbeddedRivetEnginePids(process.pid, storage);
        await stopEmbeddedRivetEngines([...before, ...after]);
      } catch (error) {
        if ((await findEmbeddedRivetEnginePids(process.pid, storage)).length) {
          console.error(error);
          exitCode = 1;
        }
      }
      process.exit(exitCode);
    }
  }

  process.once("disconnect", () => void stop(0));
  process.once("SIGINT", () => void stop(130));
  process.once("SIGTERM", () => void stop(143));

  try {
    await startup;
    if (!stopping && process.connected) process.send?.({ ready: true });
  } catch (error) {
    if (!stopping) {
      console.error(error);
      await stop(1);
    }
  }
}
