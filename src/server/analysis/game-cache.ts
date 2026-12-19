import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { statSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { CONVERSION_WIN } from "../../domain/classify-conversion.ts";
import { buildGameSheet, type GameSheet } from "../../domain/game-sheet.ts";
import { MOVE_TOLERANCE } from "../../domain/threats.ts";
import { resolvePinnedBinaryPath } from "../../engines/profile.ts";
import type { AnalysisGame } from "./streak-game.ts";
import type { AnalysisRequest } from "./index.ts";
import { analyseGame, STREAK_VERSION, type GameAnalysis } from "./streak-game.ts";

/** Tests and second servers point this elsewhere so they never write into the owner's cache. */
const override = process.env.CHESS_RIVET_ANALYSIS_CACHE;
const directory = override ? pathToFileURL(override.endsWith("/") ? override : override + "/")
  : new URL("../../../.data/analysis-cache/", import.meta.url);
export const cacheDirectory = directory;


function engineIdentity() {
  try {
    const path = resolvePinnedBinaryPath(process.env.STOCKFISH_PATH);
    const { mtimeMs, size } = statSync(path);
    return [path, mtimeMs, size];
  } catch { return null; }
}
const engine = engineIdentity();
/** The pinned Stockfish binary, so cached verdicts reset when the engine changes. */
export const engineStamp = engine;
/** The numbers practice eligibility is decided with (src/puzzles/eligibility.ts). */
const ELIGIBILITY = [MOVE_TOLERANCE, CONVERSION_WIN];
type GameKey = Pick<AnalysisGame, "gameId" | "pgnHash" | "color" | "bank">;

/** Only a game with a complete bank review has a revision. Everything else is a preview and is never saved. */
export function cacheKey(game: GameKey) {
  // The saved story carries practice ids, so a change to who may practise what is a new key too.
  return createHash("sha256").update(JSON.stringify([STREAK_VERSION, ELIGIBILITY, game.gameId, game.pgnHash, game.color, engine,
    game.bank?.revision ?? "preview"])).digest("hex");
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
    // A preview stays in memory: saved under a key, it would outlive the review that replaces it.
    promise: (game.bank ? readCached<GameAnalysis>(key) : Promise.resolve(null)).then(async (cached) => {
      const fresh = cached ?? await analyseGame(game, (done, total) => {
        job.done = done;
        job.total = total;
      }, () => job.background);
      const result = cached ?? (game.bank ? await storeCached(key, fresh) : fresh);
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

export type BankReader = Pick<AnalysisRequest, "client" | "playerId">;

/**
 * Where the bank's review of a game stands.
 * - ready: finished, and its scan covers every position of this PGN
 * - pending: queued or running
 * - missing: the bank has no review of this game at all
 * - failed: the bank gave up on it
 * - invalid: marked finished, but the saved scan does not cover the game
 */
export type BankState = "ready" | "pending" | "missing" | "failed" | "invalid";

export async function loadAnalysisGame(request: BankReader, gameId: string): Promise<AnalysisGame | null> {
  const review = await request.client.mistakeBank.getOrCreate([request.playerId]).getReview({ gameId, includeScan: true });
  if (!review?.game?.pgn) return null;
  return withBankReview(review);
}

type BankReview = NonNullable<Awaited<ReturnType<ReturnType<AnalysisRequest["client"]["mistakeBank"]["getOrCreate"]>["getReview"]>>>;

/**
 * The bank review a result was built from: the PGN, the profile and its fingerprint, and the fence.
 * This is the part the game list can report. It names a review, not the scores inside it.
 */
export function reviewRevision(pgnHash: string, record: Pick<NonNullable<BankReview["review"]>, "profileId" | "profileFingerprint" | "fence">) {
  return [pgnHash, record.profileId, record.profileFingerprint, record.fence].join(":");
}

/**
 * A hash of everything the sheet reads: every scanned position's score and line, and every lesson.
 * A review can be rescored without a new fence (a repaired scan, a restored database). The scores
 * then differ while `reviewRevision` does not, so the hash is the last part of every revision and
 * with it of every cache key: a result saved for the old scores is never read for the new ones.
 */
export function scoresHash(scan: BankReview["scan"], moments: BankReview["moments"]) {
  const positions = Object.entries(scan ?? {}).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([key, { fen, eval: e }]) => [key, fen, e.cp, e.mate, e.mateIn ?? null, e.pv]);
  const lessons = [...moments].sort((a, b) => a.ply - b.ply || (a.momentId < b.momentId ? -1 : 1))
    .map(m => [m.ply, m.fen, m.playedUci, m.kind, m.beforeWin, m.afterWin, m.bestUci, m.evidence]);
  return createHash("sha256").update(JSON.stringify([positions, lessons])).digest("hex").slice(0, 16);
}

/** The revision without its scores hash: what `reviewRevision` returned, and what the game list reports. */
export function listedPart(revision: string) {
  return revision.slice(0, revision.lastIndexOf(":"));
}

/**
 * Attach the bank's finished review of exactly this PGN. Every route reads the game through here.
 * The scan is checked for completeness first, so a game only carries a revision (and with it a
 * cache key) when its sheet can be built. Anything else says why in `bankState`.
 */
export function withBankReview({ game, scan, moments, review: record }: Pick<BankReview, "game" | "scan" | "moments" | "review">): AnalysisGame {
  if (!record) return { ...game, bankState: "missing" };
  if (record.phase === "failed") return { ...game, bankState: "failed" };
  if (record.pgnHash !== game.pgnHash || (record.phase !== "completed" && record.phase !== "nemesis_pending")) return { ...game, bankState: "pending" };
  const lessons = moments.filter(m => m.pgnHash === game.pgnHash);
  const bank = { revision: reviewRevision(game.pgnHash, record) + ":" + scoresHash(scan, lessons), scan: scan ?? {}, moments: lessons };
  const ready: AnalysisGame = { ...game, bank, bankState: "ready" };
  return build(ready) ? ready : { ...game, bankState: "invalid" };
}

function build(game: AnalysisGame): GameSheet | null {
  if (!game.bank) return null;
  // Remembered per bank read, not per revision: every read is checked again, so a scan that
  // loses a position or is repaired under the same fence is seen on the next request.
  const known = sheets.get(game.bank);
  if (known !== undefined) return known;
  let sheet: GameSheet | null = null;
  // A PGN the rules reject is an incomplete review, not a crash.
  try { sheet = buildGameSheet({ pgn: game.pgn, color: game.color, ...game.bank }); } catch { /* invalid */ }
  sheets.set(game.bank, sheet);
  return sheet;
}

/** The one reading of a game. Null until the bank has finished reviewing this exact PGN. */
export function sheetOf(game: AnalysisGame): GameSheet | null {
  return build(game);
}
const sheets = new WeakMap<object, GameSheet | null>();
