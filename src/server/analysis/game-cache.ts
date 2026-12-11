import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { statSync } from "node:fs";
import { resolvePinnedBinaryPath } from "../../engines/profile.ts";
import type { AnalysisGame } from "./streak-game.ts";
import type { AnalysisRequest } from "./index.ts";
import { analyseGame, STREAK_VERSION, type GameAnalysis } from "./streak-game.ts";

const directory = new URL("../../../.data/analysis-cache/", import.meta.url);


function engineIdentity() {
  try {
    const path = resolvePinnedBinaryPath(process.env.STOCKFISH_PATH);
    const { mtimeMs, size } = statSync(path);
    return [path, mtimeMs, size];
  } catch { return null; }
}
const engine = engineIdentity();
type GameKey = Pick<AnalysisGame, "gameId" | "pgnHash" | "color" | "bank">;

export function cacheKey(game: GameKey) {
  return createHash("sha256").update(JSON.stringify([STREAK_VERSION, game.gameId, game.pgnHash, game.color, engine, game.bank?.revision])).digest("hex");
}

export async function readCached<T>(key: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(new URL(`${key}.json`, directory), "utf8")) as T;
  } catch { return null; }
}

export async function storeCached<T>(key: string, value: T): Promise<T> {
  const temp = new URL(`${key}-${randomUUID()}.tmp`, directory);
  try {
    await mkdir(directory, { recursive: true });
    await writeFile(temp, JSON.stringify(value));
    await rename(temp, new URL(`${key}.json`, directory));
  } catch {
    await rm(temp, { force: true }).catch(() => undefined);
  }
  return value;
}

interface Job {
  background: boolean;
  done: number;
  total: number;
  result: GameAnalysis | null;
  error: string | null;
  promise: Promise<GameAnalysis>;
}

const jobs = new Map<string, Job>();

export function gameJob(game: AnalysisGame, retry = false, background = false): Job {
  const key = cacheKey(game);
  const existing = jobs.get(key);
  if (existing && (!existing.error || !retry)) {
    if (!background) existing.background = false;
    return existing;
  }
  const job: Job = {
    background, done: 0, total: 0, result: null, error: null,
    promise: readCached<GameAnalysis>(key).then(async (cached) => {
      const result = cached ?? await storeCached(key, await analyseGame(game, (done, total) => {
        job.done = done;
        job.total = total;
      }, () => job.background));
      job.result = result;
      if (jobs.size > 200) {
        const finished = [...jobs].find(([id, entry]) => id !== key && (entry.result || entry.error));
        if (finished) jobs.delete(finished[0]);
      }
      return result;
    }),
  };
  jobs.set(key, job);
  void job.promise.catch((error: unknown) => {
    job.error = error instanceof Error ? error.message : "Analysis failed.";
  });
  return job;
}

export async function loadAnalysisGame(request: AnalysisRequest, gameId: string): Promise<AnalysisGame | null> {
  const review = await request.client.mistakeBank.getOrCreate([request.playerId]).getReview({ gameId, includeScan: true });
  if (!review?.game?.pgn) return null;
  const { game, scan, moments, review: record } = review;
  if (!scan || !record || !Object.keys(scan).length) return game;
  return { ...game, bank: {
    revision: [game.pgnHash, record.profileId, record.profileFingerprint, record.fence].join(":"),
    scan, moments: moments.filter(m => m.pgnHash === game.pgnHash),
  } };
}
