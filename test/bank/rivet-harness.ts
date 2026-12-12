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
 * Pick a free TCP port strictly below macOS's ephemeral port range (49152-65535)
 * so parallel test HTTP servers (which use listen(0)) cannot race the same port
 * and trigger RivetKit's `incompatible_engine` probe on an unrelated `/health` handler.
 */
export async function freePort(): Promise<number> {
  for (let i = 0; i < 80; i++) {
    const port = 20_000 + Math.floor(Math.random() * 28_000);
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
  throw new Error("Could not find a free TCP port in 20000-47999");
}

function cleanRivetEnv(base: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(base)) {
    if (v === undefined) continue;
    if (
      k === "RIVET_ENDPOINT" ||
      k === "RIVET_ENGINE" ||
      k === "RIVET_RUN_ENGINE_PORT" ||
      k === "RIVET_RUN_ENGINE_HOST" ||
      k === "RIVET_ENGINE_BINARY" ||
      k === "RIVET_ENGINE_BINARY_PATH"
    ) {
      continue;
    }
    out[k] = v;
  }
  return out;
}

function enginePidsForStorage(storage: string): number[] {
  try {
    const stdout = execFileSync("ps", ["-axww", "-o", "pid=,command="], {
      encoding: "utf8",
      maxBuffer: 4 * 1024 * 1024,
    });
    return stdout.split("\n").flatMap((line) => {
      const match = /^\s*(\d+)\s+\S*\brivet-engine(?:\s|$)(.*)$/.exec(line);
      return match && match[2]?.includes(`${storage}/`) ? [Number(match[1])] : [];
    });
  } catch {
    return [];
  }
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
  waitForEvent(
    predicate: (event: Record<string, unknown>) => boolean,
    timeoutMs: number,
    description: string,
  ): Promise<Record<string, unknown>>;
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
  const eventListeners = new Set<(event: Record<string, unknown>) => void>();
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
    // Also terminate any detached rivet-engine process tied to this storage dir.
    for (const epid of enginePidsForStorage(storage)) {
      try {
        process.kill(epid, "SIGKILL");
      } catch {
        // already dead
      }
    }
    for (let i = 0; i < 60 && enginePidsForStorage(storage).length > 0; i++) {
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
          ...cleanRivetEnv(process.env),
          RIVETKIT_STORAGE_PATH: storage,
          CHESS_STUDY_DIR: join(storage, "studies"),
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
          if (rec.event) {
            events.push(rec);
            for (const listener of eventListeners) {
              listener(rec);
            }
          }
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
    waitForEvent(
      predicate: (event: Record<string, unknown>) => boolean,
      timeoutMs: number,
      description: string,
    ): Promise<Record<string, unknown>> {
      const existing = events.find(predicate);
      if (existing) return Promise.resolve(existing);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          eventListeners.delete(onEvent);
          reject(
            new Error(
              `Timed out after ${timeoutMs}ms waiting for event: ${description}\nObserved events: ${JSON.stringify(events.slice(-10))}`,
            ),
          );
        }, timeoutMs);
        const onEvent = (ev: Record<string, unknown>) => {
          if (predicate(ev)) {
            clearTimeout(timer);
            eventListeners.delete(onEvent);
            resolve(ev);
          }
        };
        eventListeners.add(onEvent);
      });
    },
  };
}

export async function waitUntil(
  predicate: () => boolean | Promise<boolean>,
  timeoutMs: number,
  description: string,
  diagnose?: () => string | Promise<string>,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await delay(100);
  }
  let detail = "";
  if (diagnose) {
    try {
      detail = `\nLast observed state: ${await diagnose()}`;
    } catch (err) {
      detail = `\nDiagnostics failed: ${err instanceof Error ? err.message : String(err)}`;
    }
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for: ${description}${detail}`);
}
