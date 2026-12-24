import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { trackEngineProcess } from "./processes.ts";

export function maiaWeights(elo: number): string | undefined {
  if (process.env.MAIA_WEIGHTS_PATH) return process.env.MAIA_WEIGHTS_PATH;
  const dir = process.env.MAIA_WEIGHTS_DIR;
  if (!dir) return undefined;
  const ratings = Array.from({ length: 9 }, (_, i) => 1100 + i * 100);
  ratings.sort((a, b) => Math.abs(a - elo) - Math.abs(b - elo));
  return ratings.map((rating) => join(dir, `maia-${rating}.pb.gz`)).find(existsSync);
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
    const proc = spawn(process.env.LC0_PATH || "lc0", [
      `--weights=${weights}`,
      `--backend=${process.env.MAIA_BACKEND || "blas"}`,
      "--threads=1",
    ], { stdio: ["pipe", "pipe", "ignore"] });
    trackEngineProcess(proc);
    const output = createInterface({ input: proc.stdout });
    const policy = new Map<string, number>();

    let result: Map<string, number> | undefined;
    function finish(policy: Map<string, number>) {
      if (result) return;
      result = policy;
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      output.close();
      proc.kill("SIGKILL");
    }

    const abort = () => finish(new Map());
    const timer = setTimeout(abort, budgetMs);
    signal.addEventListener("abort", abort, { once: true });
    proc.once("error", abort);
    proc.once("close", () => {
      abort();
      resolve(result!);
    });
    proc.stdin.on("error", abort);
    output.on("line", (line) => {
      // lc0 flattens the policy by default; 1 keeps the model's own chances of each move.
      if (line === "uciok") proc.stdin.write("setoption name VerboseMoveStats value true\nsetoption name PolicyTemperature value 1\nisready\n");
      if (line === "readyok") proc.stdin.write(`position ${position}\ngo nodes 1\n`);
      const match = /^info string ([a-h][1-8][a-h][1-8][qrbn]?)\s+.*\(P:\s*([\d.]+)%\)/.exec(line);
      if (match) policy.set(match[1]!, Number(match[2]) / 100);
      if (line.startsWith("bestmove ")) finish(policy);
    });
    proc.stdin.write("uci\n");
  });
}
