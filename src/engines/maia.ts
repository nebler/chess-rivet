import { type ChildProcessByStdio, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { trackEngineProcess } from "./processes.ts";

export function maiaWeights(elo: number): string | undefined {
  if (process.env.MAIA_WEIGHTS_PATH) return process.env.MAIA_WEIGHTS_PATH;
  const dir = process.env.MAIA_WEIGHTS_DIR;
  if (!dir) return undefined;
  const ratings = Array.from({ length: 9 }, (_, i) => 1100 + i * 100);
  ratings.sort((a, b) => Math.abs(a - elo) - Math.abs(b - elo));
  return ratings.map((rating) => join(dir, `maia-${rating}.pb.gz`)).find(existsSync);
}

/**
 * Processes that stay open. A new one costs about 0.1 s for each move and a processor for that long, an open one
 * answers in 2 ms. Any of them can load any model.
 */
const MAX_PROCESSES = 2;
/** Give the memory (about 30 MB each) back when nobody has played for a while. */
const IDLE_MS = 5 * 60_000;

interface Net {
  readonly proc: ChildProcessByStdio<Writable, Readable, null>;
  weights: string;
  busy: boolean;
  line: (line: string) => void;
  gone: () => void;
}

const nets = new Set<Net>();
const waiting: (() => void)[] = [];
let idle: ReturnType<typeof setTimeout> | undefined;

function drop(net: Net) {
  nets.delete(net);
  net.proc.kill("SIGKILL");
}

function start(weights: string): Net {
  const proc = spawn(process.env.LC0_PATH || "lc0", [
    `--weights=${weights}`,
    `--backend=${process.env.MAIA_BACKEND || "blas"}`,
    "--threads=1",
    "--nncache=2000",
  ], { stdio: ["pipe", "pipe", "ignore"] });
  trackEngineProcess(proc);
  const net: Net = { proc, weights, busy: true, line: () => {}, gone: () => {} };
  // An open process is no reason to keep a script or the server running.
  proc.unref();
  for (const stream of [proc.stdin, proc.stdout]) (stream as { unref?: () => void }).unref?.();
  createInterface({ input: proc.stdout }).on("line", (line) => net.line(line));
  const gone = () => { nets.delete(net); net.gone(); };
  proc.once("error", gone);
  proc.once("close", gone);
  proc.stdin.on("error", gone);
  // lc0 flattens the policy by default; 1 keeps the model's own chances of each move.
  proc.stdin.write("uci\nsetoption name VerboseMoveStats value true\nsetoption name PolicyTemperature value 1\n");
  nets.add(net);
  return net;
}

/** An open process with this model, else a new one, else one that has to change its model. */
function take(weights: string): Net | undefined {
  const free = [...nets].filter(({ busy }) => !busy);
  const net = free.find((entry) => entry.weights === weights) ?? (nets.size < MAX_PROCESSES ? start(weights) : free[0]);
  if (net) net.busy = true;
  return net;
}

export async function maiaPolicy(
  position: string,
  elo: number,
  budgetMs: number,
  signal: AbortSignal,
): Promise<Map<string, number>> {
  const weights = maiaWeights(elo);
  if (!weights || signal.aborted || budgetMs <= 0) return new Map();

  return new Promise((resolve) => {
    const policy = new Map<string, number>();
    let net: Net | undefined;
    const finish = (result: Map<string, number>, reusable = false) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      const queued = waiting.indexOf(begin);
      if (queued >= 0) waiting.splice(queued, 1);
      if (net) {
        net.line = net.gone = () => {};
        // Interrupted in the middle of an answer, it would give the rest of it to the next question.
        if (reusable) net.busy = false;
        else drop(net);
        clearTimeout(idle);
        idle = setTimeout(() => { for (const open of [...nets]) if (!open.busy) drop(open); }, IDLE_MS);
        idle.unref();
      }
      resolve(result);
      waiting.shift()?.();
    };
    const abort = () => finish(new Map());
    const begin = () => {
      net = take(weights);
      if (!net) return void waiting.push(begin);
      net.gone = abort;
      net.line = (line) => {
        const match = /^info string ([a-h][1-8][a-h][1-8][qrbn]?)\s+.*\(P:\s*([\d.]+)%\)/.exec(line);
        if (match) policy.set(match[1]!, Number(match[2]) / 100);
        if (line.startsWith("bestmove ")) finish(policy, true);
      };
      if (net.weights !== weights) net.proc.stdin.write(`setoption name WeightsFile value ${weights}\n`);
      net.weights = weights;
      net.proc.stdin.write(`ucinewgame\nposition ${position}\ngo nodes 1\n`);
    };
    const timer = setTimeout(abort, budgetMs);
    signal.addEventListener("abort", abort, { once: true });
    begin();
  });
}
