import { execFile, spawn } from "node:child_process";
import { closeSync, openSync, readFileSync, statfsSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

const LOOK_MS = 1_000;
/** A short outage is a sleep. Something that keeps failing (a full disk) is tried less and less often. */
const MAX_WAIT_MS = 60_000;
const STEADY_MS = 60_000;
/** A page may wait this long for its answer. The engine needs 4 seconds, on a very busy computer over 20. */
const PATIENCE_MS = 45_000;

/** RivetKit always sets this limit, and the engine refuses to start with less free space than that. */
export const ENGINE_LOG_BYTES = 4 * 1024 ** 3;

export function freeBytes(path: string) {
  try {
    const { bavail, bsize } = statfsSync(path);
    return bavail * bsize;
  } catch {
    return Infinity; // Not there yet. The engine reports what is wrong.
  }
}

interface Command { readonly file: string; readonly args: readonly string[]; readonly env: Record<string, string> }

function isAlive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function lastError(log: string) {
  try {
    return readFileSync(log, "utf8").split("\n").findLast(line => /level=error|^Error|panicked/.test(line))?.slice(0, 500) ?? log;
  } catch {
    return log;
  }
}

/** How RivetKit started its engine: the program, its config file and the settings it passed as variables. */
export function engineCommand(ps: string): Command | null {
  const [command = "", ...variables] = ps.trim().split(/ (?=[A-Za-z_]\w*=)/);
  const match = /^(.*\brivet-engine) --config (.+)$/.exec(command);
  if (!match) return null;
  const own = variables.filter(v => /^(_?RIVET|SSL_CERT_FILE=)/.test(v)).map(v => [v.slice(0, v.indexOf("=")), v.slice(v.indexOf("=") + 1)]);
  return { file: match[1]!, args: ["--config", match[2]!], env: Object.fromEntries(own) };
}

/** The engine that listens on this port. One left over from a killed server is nobody's child. */
export async function engineOnPort(port: number): Promise<number | undefined> {
  const run = promisify(execFile);
  try {
    const { stdout } = await run("lsof", ["-nP", "-t", `-iTCP:${port}`, "-sTCP:LISTEN"], { timeout: 5_000 });
    const pid = Number(stdout.trim().split("\n")[0]);
    const { stdout: ps } = await run("ps", ["-ww", "-o", "command=", "-p", String(pid)]);
    return engineCommand(ps) ? pid : undefined;
  } catch {
    return undefined; // Nothing listens there.
  }
}

/**
 * The engine holds a 27 second lease that runs on while the computer sleeps. After any longer sleep it
 * exits on purpose and expects to be started again, but RivetKit only logs that. Without this, every
 * page fails after a night's sleep until someone restarts the server by hand.
 */
export async function keepEngine(firstPid: number, port: number, healthy: () => Promise<boolean>) {
  const look = () => promisify(execFile)("ps", ["eww", "-o", "command=", "-p", String(firstPid)], { maxBuffer: 4 * 1024 * 1024 });
  // A very busy computer can refuse to start a program ("No buffer space available").
  const { stdout } = await look().catch(() => delay(1_000).then(look));
  const command = engineCommand(stdout);
  if (!command) throw new Error("The Rivet engine's command line has an unknown form");
  let pid = firstPid;
  let stopped = false;
  let restarting: Promise<boolean> | undefined;
  let startedAt = 0; // The first restart needs no pause.
  let failures = 0;
  let logFile = "";

  function start(): number {
    // RivetKit keeps its engine logs in the same place.
    logFile = join(dirname(command!.args[1]!), `../logs/rivet-engine/engine-${Math.floor(Date.now() / 1000)}-again.log`);
    const log = openSync(logFile, "a");
    const free = freeBytes(dirname(logFile));
    // Its log holds well under 1 GB here, so a fuller disk is no reason to stay down.
    const limit = free < 1.1 * ENGINE_LOG_BYTES && { RIVET__STORAGE__LOG_SHARD__MAX_DISK_BYTES: String(Math.floor(free / 2)) };
    try {
      const child = spawn(command!.file, command!.args, { env: { ...process.env, ...command!.env, ...limit }, stdio: ["ignore", log, log] });
      child.on("error", () => {});
      return child.pid ?? 0;
    } finally {
      closeSync(log);
    }
  }

  async function restart() {
    while (!stopped) {
      failures = Date.now() - startedAt > STEADY_MS ? 0 : failures + 1;
      if (failures) await delay(Math.min(MAX_WAIT_MS, 500 * 2 ** failures));
      if (await healthy()) {
        // Another engine already serves this port. A second one on the same files must never start.
        pid = await engineOnPort(port) ?? pid;
        return true;
      }
      if (stopped) return false;
      console.warn(JSON.stringify({ event: "chess-rivet.engine-restarted", previousPid: pid, failures }));
      startedAt = Date.now();
      pid = start();
      while (!stopped && pid && isAlive(pid)) {
        if (await healthy()) return true;
        await delay(50);
      }
      if (!stopped) console.error(`chess-rivet: the Rivet engine did not start: ${lastError(logFile)}`);
    }
    return false;
  }

  function check() {
    if (stopped || restarting || isAlive(pid)) return restarting;
    return restarting = restart().catch(error => {
      console.error("chess-rivet could not restart its Rivet engine:", error);
      return false;
    }).finally(() => { restarting = undefined; });
  }
  const timer = setInterval(check, LOOK_MS);
  return {
    /** True at once while the engine runs, otherwise when it is back. False when it doesn't come back soon. */
    async ready() {
      const back = check();
      if (!back) return true;
      if (failures > 2) return false;
      const patience = new AbortController();
      try {
        return await Promise.race([back, delay(PATIENCE_MS, false, { signal: patience.signal })]);
      } finally {
        patience.abort();
      }
    },
    stop() {
      stopped = true;
      clearInterval(timer);
    },
  };
}
