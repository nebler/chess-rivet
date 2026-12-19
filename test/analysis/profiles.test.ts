import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Chess } from "chess.js";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

// Keep this test's saved results out of the owner's analysis cache.
await vi.hoisted(async () => {
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  process.env.CHESS_RIVET_ANALYSIS_CACHE = mkdtempSync(join(tmpdir(), "chess-rivet-profiles-"));
});

import { migrateBankSchema } from "../../src/actors/bank/schema.ts";
import { BankStore } from "../../src/actors/bank/store.ts";
import { practicePositions } from "../../src/actors/bank/practice.ts";
import type { GameSummary } from "../../src/domain/game-sheet.ts";
import type { GameRecord, ImportedGame } from "../../src/domain/types.ts";
import { analysisEngine } from "../../src/server/analysis/engine.ts";
import type { MomentReplay, ScanState } from "../../src/server/analysis/moment.ts";
import type { ReviewIndex, ReviewState } from "../../src/server/analysis/review-types.ts";
import { createBankHttpHandler } from "../../src/server/http.ts";
import { open } from "../drill/sqlite.ts";

/**
 * The real bank store on an in-memory database, read the way the actor reads it: the game list
 * and the review both describe the configured analysis profile. One move, 1.Nh3, which one
 * profile scores as a blunder and another as fine.
 */
const sql = open(":memory:");
const store = new BankStore(sql);
const now = Date.now();
const board = new Chess();
const played = board.move("Nh3");
const sample: ImportedGame = {
  gameId: "rematch:example", provider: "rematch", externalId: "example", pgnHash: "fixture", pgn: board.pgn(),
  playedAt: now / 1000, color: "white", result: "loss", termination: "resigned", rated: false, timeControl: "-",
  timeClass: null, myRating: 800, opponentRating: 800, opponent: "Test", opening: "", url: "",
};

/** Review one game under one profile: a two-position scan, no lessons. `cp` is the score after 1.Nh3, for Black. */
async function check(game: ImportedGame, profileId: string, cp: number, pv = ["e2e4"]) {
  await store.importGame(game, profileId, now);
  await store.enqueueReview(game.gameId, profileId);
  const claim = await store.claimReviewSlice({ gameId: game.gameId, profileId, profileFingerprint: "recorded", now, leaseMs: 1000 });
  const data = { ...claim!.review, totalSteps: 2, leaseUntil: 0 };
  await store.checkpointReviewSlice({ ...data, nextCursor: 2, evaluations: [
    { stepKey: "ply:0", fen: played.before, eval: { cp: 0, mate: false, pv }, evaluatedAt: now },
    { stepKey: "ply:1", fen: played.after, eval: { cp, mate: false, pv: ["e7e5"] }, evaluatedAt: now }] } as never);
  if (!await store.commitReviewMoments({ ...data, moments: [], now } as never)) throw new Error("commit");
  return data;
}

let profileId = "first";
const bank = {
  listGames: async (opts?: { limit?: number; offset?: number }) => ({ games: await store.listGames({ ...opts, profileId }) }),
  getReview: async ({ gameId }: { gameId: string }) => {
    const game = await store.getGame(gameId, profileId);
    if (!game) return null;
    const review = await store.getReviewForGame(gameId, profileId);
    const scan = review ? Object.fromEntries(await store.getEvaluations(gameId, game.pgnHash, profileId, "scan")) : undefined;
    return { game, review, moments: [], insights: [], evaluationCount: 2, timeline: [], ...(scan && { scan,
      practiceMoments: practicePositions({ ...game, scan, profileId, moments: [], revision: game.pgnHash + ":" + profileId }), fixedPlies: [] }) };
  },
};

let server: ReturnType<typeof createServer>;
let base = "";
const get = async <T>(path: string): Promise<T> => {
  const response = await fetch(base + path, { headers: { authorization: "Bearer fixture" } });
  expect(response.status, path).toBe(200);
  return await response.json() as T;
};
async function settled<T>(path: string, running: (body: T) => boolean): Promise<T> {
  for (let i = 0; i < 300; i++) {
    const body = await get<T>(path);
    if (!running(body)) return body;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error("still running: " + path);
}
type Bank = { game: GameRecord; summary: GameSummary | null; bank: string; practiceMoments?: { ply: number }[] };
type Streak = { summary: GameSummary | null; decisive: unknown; openPly?: number | null };
type Decided = { status: string; result?: { summary: GameSummary | null; decisive: unknown; openPly?: number | null; causes: string[] } };
let engine: { readonly mock: { readonly calls: readonly unknown[] } };

beforeAll(async () => {
  await migrateBankSchema(sql);
  const handler = createBankHttpHandler({ mistakeBank: { getOrCreate: () => bank } } as never, { ownerToken: "fixture", enableNemesisGit: false });
  server = createServer((req, res) => void handler(req, res));
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/players/test/`;
  engine = vi.spyOn(analysisEngine, "analyse").mockImplementation(async (fen, options) => {
    const move = options?.searchMoves?.[0] ?? new Chess(fen).moves({ verbose: true })[0]!.lan;
    return [{ move, pv: [move], cp: 0, mate: null }];
  });
});
afterAll(async () => {
  await new Promise(resolve => server.close(resolve));
  await sql.close?.();
  vi.restoreAllMocks();
});

const id = encodeURIComponent(sample.gameId);
/** What every page says about the game right now, with no "Try again". */
async function pages(game = id) {
  const report = await get<Bank>("review?gameId=" + game);
  const review = await settled<ReviewState>("analysis/review/game?id=" + game, r => r.state === "running" && !r.bank);
  const index = await get<ReviewIndex>("analysis/review/games");
  const row = index.games.find(g => g.gameId === decodeURIComponent(game))!;
  return { report, review, index, row, listed: report.game.reviewRevision };
}

it("opens a game with a mistake but no confirmed lesson on that mistake, in every view, as unconfirmed (ply 0 included)", async () => {
  const first = await check(sample, "first", 500);
  await store.commitNemesisResult({ ...first, commitHash: "abc", now } as never);
  const { report, review, row } = await pages();
  expect(report.summary).toMatchObject({ mistakes: 1, blunders: 1, turningPoints: [], primary: null, biggest: 0, ranked: [0] });
  expect(report.practiceMoments!.map(m => m.ply), "the mistake is still a position to practise").toEqual([0]);
  expect(review.state === "done" && review.result.summary).toEqual(report.summary);
  expect(row).toMatchObject({ mistakes: 1, blunders: 1 });

  // Analysis: nothing is decisive, nothing is graded, and the page still opens on the move.
  const scan = await settled<ScanState>("analysis/moment/scan?game=" + id, r => r.state === "running");
  expect(scan).toMatchObject({ state: "done", decisivePly: null, openPly: 0, source: "review", bank: "ready", summary: report.summary });
  const decided = await settled<Decided>("analysis/decided/game?gameId=" + id, r => r.status === "running");
  expect(decided.result).toMatchObject({ decisive: null, openPly: 0, causes: [], summary: report.summary });
  expect(await get<Streak>("analysis/streak/game?id=" + id)).toMatchObject({ decisive: null, openPly: 0, summary: report.summary });
  const replay = await get<MomentReplay>(`analysis/moment/at?game=${id}&ply=0&replay=1`);
  expect(replay).toMatchObject({ ply: 0, source: "review", confirmed: false, before: 50, played: { san: "Nh3" }, best: { san: "e4" } });
  expect(replay.after).toBeLessThan(25);
});

it("shows the configured profile's review everywhere, and never another profile's saved one", async () => {
  expect((await pages()).listed).toMatch(/^first:recorded:/);
  const searches = engine.mock.calls.length;

  // A second profile checks the same game and finds nothing wrong. It is now the configured one.
  profileId = "second";
  await check(sample, "second", 0);
  const second = await pages();
  expect(second.listed).toMatch(/^second:recorded:/);
  expect(second.report.game.reviewPhase).toBe("nemesis_pending");
  expect(second.report.summary).toMatchObject({ mistakes: 0, biggest: null });
  // The revision is the listed one plus a hash of the scores it was read from.
  expect(second.report.summary!.revision.startsWith("fixture:" + second.listed + ":")).toBe(true);
  // Review and its history follow at once: no retry, and not the first profile's one mistake.
  expect(second.review.state === "done" && second.review.result.summary).toEqual(second.report.summary);
  expect(second.row).toMatchObject({ mistakes: 0, blunders: 0 });
  expect(await get<Streak>("analysis/streak/game?id=" + id)).toMatchObject({ summary: second.report.summary, openPly: null });

  // Back to the first profile: its review is found on disk under its own revision. Nothing is searched again.
  profileId = "first";
  const asked = engine.mock.calls.length;
  const again = await pages();
  expect(again.listed).toMatch(/^first:recorded:/);
  expect(again.review.state === "done" && again.review.result.summary).toMatchObject({ mistakes: 1, biggest: 0 });
  expect(again.row).toMatchObject({ mistakes: 1, blunders: 1 });
  expect(engine.mock.calls.length, "read from the saved file").toBe(asked);
  expect(asked).toBeGreaterThanOrEqual(searches);

  // A profile that never checked the game has no review: nothing is listed, shown or counted for it.
  profileId = "third";
  const none = await pages();
  expect(none.report).toMatchObject({ summary: null, bank: "missing" });
  expect(none.report.game).toMatchObject({ reviewPhase: null, reviewRevision: null, momentCount: 0 });
  expect(none.review).toEqual({ state: "running", done: 0, total: 0, bank: "missing" });
  expect(none.row).toMatchObject({ mistakes: null, blunders: null });
  // Nothing will change by itself, so the history page stops polling.
  expect(none.index).toMatchObject({ reviewed: 0, total: 1, waiting: 0 });
  profileId = "first";
});

it.each([["empty", [] as string[]], ["illegal", ["e2e6"]]])("treats an %s saved line as an incomplete review and recovers when it is repaired", async (label, pv) => {
  profileId = "second";
  const game = { ...sample, gameId: "rematch:" + label, externalId: label };
  const q = encodeURIComponent(game.gameId);
  await check(game, profileId, 500, pv);
  const broken = await pages(q);
  // Every route says the same thing: no summary, no count, and why.
  expect(broken.report).toMatchObject({ summary: null, bank: "invalid" });
  expect(broken.review).toMatchObject({ state: "error", bank: "invalid" });
  expect(broken.row).toMatchObject({ mistakes: null });
  expect(await get<Streak>("analysis/streak/game?id=" + q)).toMatchObject({ summary: null });
  const scan = await settled<ScanState>("analysis/moment/scan?game=" + q, r => r.state === "running");
  expect(scan).toMatchObject({ state: "done", source: "preview", bank: "invalid", summary: null });

  // The line is corrected under the same fence. Opening the game again is enough.
  await sql.execute("UPDATE evaluations SET pv = ? WHERE game_id = ? AND step_key = 'ply:0'", JSON.stringify(["e2e4"]), game.gameId);
  const repaired = await pages(q);
  expect(repaired.report).toMatchObject({ bank: "ready", summary: { mistakes: 1, biggest: 0 } });
  expect(repaired.review.state === "done" && repaired.review.result.summary).toEqual(repaired.report.summary);
  expect(repaired.row).toMatchObject({ mistakes: 1, blunders: 1 });
  const fixed = await settled<ScanState>("analysis/moment/scan?game=" + q, r => r.state === "running");
  expect(fixed).toMatchObject({ state: "done", source: "review", bank: "ready", openPly: 0 });
  profileId = "first";
});
