import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Direct children of a pid (Linux: /proc; macOS: ps). */
function childPids(parent: number): number[] {
  if (existsSync("/proc/self/stat")) {
    const out: number[] = [];
    for (const d of readdirSync("/proc")) {
      if (!/^\d+$/.test(d)) continue;
      try {
        const st = readFileSync(`/proc/${d}/stat`, "utf8");
        const ppid = Number(st.slice(st.lastIndexOf(")") + 2).split(" ")[1]);
        if (ppid === parent) out.push(Number(d));
      } catch {
        // process exited
      }
    }
    return out;
  }
  try {
    return execFileSync("ps", ["-axo", "pid=,ppid="], { encoding: "utf8" })
      .trim()
      .split("\n")
      .map((line) => line.trim().split(/\s+/).map(Number))
      .filter((pair) => pair[1] === parent && typeof pair[0] === "number")
      .map((pair) => pair[0]!);
  } catch {
    return [];
  }
}

/**
 * Pick a free TCP port below 60000 (Rivet's embedded engine needs port headroom).
 */
export async function freePort(): Promise<number> {
  for (let i = 0; i < 60; i++) {
    const port = 20_000 + Math.floor(Math.random() * 38_000);
    const server = createServer();
    const ok = await new Promise<boolean>((resolve) => {
      server.once("error", () => resolve(false));
      server.listen(port, "127.0.0.1", () => resolve(true));
    });
    if (ok) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      return port;
    }
  }
  throw new Error("Could not find a free TCP port below 60000");
}

export interface LocalRivetHarness {
  readonly endpoint: string;
  readonly port: number;
  readonly storage: string;
  readonly events: Array<Record<string, unknown>>;
  start(extraEnv?: Record<string, string>): Promise<void>;
  kill(): Promise<void>;
  restart(extraEnv?: Record<string, string>): Promise<void>;
  close(): Promise<void>;
}

/**
 * Spawn a RivetKit runner + embedded local engine in a child process so tests can
 * SIGKILL it and restart against the exact same RIVETKIT_STORAGE_PATH.
 */
export async function createLocalRivetHarness(
  runnerScriptPath: string,
  baseEnv: Record<string, string> = {},
): Promise<LocalRivetHarness> {
  const storage = await mkdtemp(join(tmpdir(), "chess-rivet-test-"));
  const port = await freePort();
  const endpoint = `http://127.0.0.1:${port}`;
  const events: Array<Record<string, unknown>> = [];
  let child: ChildProcess | undefined;

  async function kill(): Promise<void> {
    const pid = child?.pid;
    if (!child || pid === undefined) return;
    const current = child;
    const exited =
      current.exitCode === null && current.signalCode === null
        ? once(current, "exit")
        : Promise.resolve();
    const children = childPids(pid);
    try {
      process.kill(-pid, "SIGKILL");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ESRCH") throw err;
    }
    for (const cpid of children) {
      try {
        process.kill(cpid, "SIGKILL");
      } catch {
        // already dead
      }
    }
    await exited;
    for (let i = 0; i < 100 && children.some(alive); i++) {
      await delay(50);
    }
    child = undefined;
  }

  async function start(extraEnv: Record<string, string> = {}): Promise<void> {
    for (let attempt = 0; attempt < 4; attempt++) {
      let output = "";
      child = spawn(process.execPath, ["--import", "tsx", runnerScriptPath], {
        detached: true,
        stdio: ["ignore", "pipe", "pipe", "ipc"],
        env: {
          ...process.env,
          RIVETKIT_STORAGE_PATH: storage,
          RIVET_LOG_LEVEL: process.env.RIVET_LOG_LEVEL ?? "error",
          TEST_ENGINE_PORT: String(port),
          TEST_STORAGE_DIR: storage,
          ...baseEnv,
          ...extraEnv,
        },
      });
      const current = child;
      current.on("message", (msg: unknown) => {
        if (msg && typeof msg === "object") {
          const rec = msg as Record<string, unknown>;
          if (rec.event) events.push(rec);
        }
      });
      const capture = (chunk: Buffer) => {
        output = (output + chunk.toString()).slice(-24_000);
      };
      current.stdout?.on("data", capture);
      current.stderr?.on("data", capture);

      try {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(
            () => finish(new Error(`Runner startup timed out\n${output}`)),
            30_000,
          );
          const onExit = (code: number | null, signal: string | null) =>
            finish(new Error(`Runner exited during startup (${code ?? signal})\n${output}`));
          const onMsg = (msg: unknown) => {
            if (msg && typeof msg === "object" && (msg as { ready?: boolean }).ready) {
              finish();
            }
          };
          const finish = (err?: Error) => {
            clearTimeout(timer);
            current.off("message", onMsg);
            current.off("exit", onExit);
            if (err) reject(err);
            else resolve();
          };
          current.on("message", onMsg);
          current.once("exit", onExit);
        });
        return;
      } catch (err) {
        await kill();
        if (attempt === 3) throw err;
        await delay(300);
      }
    }
  }

  return {
    endpoint,
    port,
    storage,
    events,
    start,
    kill,
    async restart(extraEnv?: Record<string, string>) {
      await kill();
      await start(extraEnv);
    },
    async close() {
      await kill();
      await rm(storage, { recursive: true, force: true });
    },
  };
}

export async function waitUntil(
  predicate: () => boolean | Promise<boolean>,
  timeoutMs: number,
  description: string,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await delay(100);
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for: ${description}`);
}
