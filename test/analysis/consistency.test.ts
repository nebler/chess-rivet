import { readdirSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { Chess } from "chess.js";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

// Keep this test's saved results out of the owner's analysis cache.
await vi.hoisted(async () => {
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  process.env.CHESS_RIVET_ANALYSIS_CACHE = mkdtempSync(join(tmpdir(), "chess-rivet-consistency-"));
});

import type { GameSummary } from "../../src/domain/game-sheet.ts";
import type { GameRecord, MomentRecord, PositionEvaluation, ReviewPhase } from "../../src/domain/types.ts";
import { analysisEngine } from "../../src/server/analysis/engine.ts";
import { playLine } from "../../src/server/analysis/moment-story.ts";
import type { ScanState } from "../../src/server/analysis/moment.ts";
import type { ReviewIndex, ReviewState } from "../../src/server/analysis/review-types.ts";
import { createBankHttpHandler } from "../../src/server/http.ts";
import { scoresHash } from "../../src/server/analysis/game-cache.ts";

/**
 * One game, one story: for a fixture game with a finished bank review, every
 * route a page reads must report the same plies, win chances, counts and
 * leading move, and must follow the bank when it reviews the game again.
 *
 * The owner is Black and walks into Scholar's mate. The scan alone marks
 * 2...Nc6 as a mistake. The bank confirmed 3...Nf6 as its one lesson, with a
 * deeper score (48%) than the scan's (37%) for the position before it.
 */
const board = new Chess();
for (const san of ["e4", "e5", "Bc4", "Nc6", "Qh5", "Nf6", "Qxf7#"]) board.move(san);
const history = board.history({ verbose: true });
const fens = [history[0]!.before, ...history.map(m => m.after)];

const game: GameRecord = {
  gameId: "fixture:1", provider: "chesscom", externalId: "1", pgnHash: "hash", pgn: board.pgn(),
  playedAt: 1, color: "black", result: "loss", termination: "checkmate", rated: true, timeControl: "180",
  timeClass: "blitz", myRating: 480, opponentRating: 500, opponent: "them", opening: "", url: "",
  importedAt: 1, reviewPhase: "completed", momentCount: 1,
};

const evaluations: PositionEvaluation[] = [
  { cp: 0, mate: false, pv: ["e2e4"] },
  { cp: 0, mate: false, pv: ["e7e5"] },
  { cp: 0, mate: false, pv: ["f1c4"] },
  { cp: 0, mate: false, pv: ["g8f6"] },            // 2...Nc6 was not the engine's move
  { cp: 150, mate: false, pv: ["d1h5"] },          // and it cost Black 13 points
  { cp: -150, mate: false, pv: ["g7g6"] },         // the scan's view; the lesson below replaces it
  { cp: 9999, mate: true, mateIn: 1, pv: ["h5f7"] },
  { cp: -10_000, mate: true, mateIn: 0, pv: [] },
];
const scanOf = (values: PositionEvaluation[]) => Object.fromEntries(fens.map((fen, i) =>
  ["ply:" + i, { stepKey: "ply:" + i, fen, evaluatedAt: 1, eval: values[i]! }]));
const firstScan = scanOf(evaluations);
/** A second look at the game that no longer faults 2...Nc6 (4 points instead of 13). */
const secondScan = scanOf(evaluations.map((e, i) => i === 4 ? { ...e, cp: 40 } : e));

const lesson: MomentRecord = {
  momentId: "fixture:1:ply:5", revisionId: "hash:p1", gameId: game.gameId, pgnHash: "hash", profileId: "p1",
  ply: 5, moveNumber: 3, kind: "blunder", tags: ["blunder", "allowed-mate"], patternKey: "blunder:mateIn1",
  beforeWin: 47.6, afterWin: 0, drop: 47.6, fen: fens[5]!, playedUci: "g8f6", playedSan: "Nf6",
  bestUci: "g7g6", bestSan: "g6",
  evidence: {
    bestLine: playLine(fens[5]!, ["g7g6", "h5f3"]), punishLine: playLine(fens[6]!, ["h5f7"]),
    explanation: [], tacticalLesson: true, cpBefore: -26, cpAfter: -9999, mateBefore: null, mateAfter: -1,
    classifierVersion: "test",
  },
};

/** The bank, as the test moves it along: its phase, its fence and the scan it has committed. */
const bankState = {
  phase: "completed" as ReviewPhase | null, fence: 1, scan: firstScan as Record<string, unknown>,
  /** When set, the next review read takes its answer now and delivers it only when this resolves. */
  hold: null as Promise<void> | null,
  reads: 0,
};
const ready = () => bankState.phase === "completed" || bankState.phase === "nemesis_pending";
const bank = {
  async listGames() {
    return { games: [{ ...game, reviewPhase: bankState.phase, reviewRevision: bankState.phase ? `p1:f:${bankState.fence}` : null }] };
  },
  async getReview(input: { gameId: string; includeScan?: boolean }) {
    if (input.gameId !== game.gameId) return null;
    bankState.reads++;
    const { phase, fence, scan } = bankState;
    const done = ready();
    const answer = {
      game: { ...game, reviewPhase: phase },
      review: phase ? { profileId: "p1", profileFingerprint: "f", fence, pgnHash: "hash", phase } : null,
      moments: done ? [lesson] : [], insights: [], evaluationCount: done ? fens.length : 3, timeline: [],
      ...(done && input.includeScan && { scan }),
    };
    const hold = bankState.hold;
    bankState.hold = null;
    if (hold) await hold;
    return answer;
  },
};

let server: ReturnType<typeof createServer>;
let base = "";
let player = "test";
async function get<T>(path: string): Promise<T> {
  const response = await fetch(`${base}${player}/${path}`, { headers: { authorization: "Bearer fixture" } });
  expect(response.status, path).toBe(200);
  return await response.json() as T;
}
async function settled<T>(path: string, running: (body: T) => boolean): Promise<T> {
  for (let i = 0; i < 200; i++) {
    const body = await get<T>(path);
    if (!running(body)) return body;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error("still running: " + path);
}

beforeAll(async () => {
  const handler = createBankHttpHandler({ mistakeBank: { getOrCreate: () => bank } } as never,
    { ownerToken: "fixture", enableNemesisGit: false });
  server = createServer((req, res) => void handler(req, res));
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/players/`;
});
afterAll(async () => {
  await new Promise(resolve => server.close(resolve));
  vi.restoreAllMocks();
});
beforeEach(() => {
  vi.restoreAllMocks();
  player = "test";
  Object.assign(bankState, { phase: "completed", scan: firstScan, hold: null });
});

const id = encodeURIComponent(game.gameId);
const legalAt = (fen: string) => new Chess(fen).moves({ verbose: true }).map(m => m.lan);

/**
 * Nothing may search a position of the game again. Review may only ask whether a
 * best move was the only move: a search of every legal move except the one played.
 */
function onlyAlternatives() {
  return vi.spyOn(analysisEngine, "analyse").mockImplementation(async (fen, options) => {
    const played = history.find(m => m.before === fen);
    expect(played, "a position outside the game was searched").toBeDefined();
    expect([...options?.searchMoves ?? []].sort(), "a position of the game was searched again")
      .toEqual(legalAt(fen).filter(uci => uci !== played!.lan).sort());
    expect(options?.searchMoves).not.toContain(played!.lan);
    return [{ move: options!.searchMoves![0]!, pv: [options!.searchMoves![0]!], cp: 0, mate: null }];
  });
}

const nc6 = { ply: 3, moveNumber: 2, san: "Nc6", before: 50, after: 37, grade: "mistake" } as const;
const nf6 = { ply: 5, moveNumber: 3, san: "Nf6", before: 48, after: 0, grade: "blunder" } as const;
/** A revision names the bank's review (PGN, profile, fingerprint, fence) and ends in a hash of its scores. */
const revisionAt = (fence: number, scanned: "first" | "second") =>
  `hash:p1:f:${fence}:${scoresHash((scanned === "first" ? firstScan : secondScan) as never, [lesson])}`;
const summaryAt = (fence: number, scanned: "first" | "second"): GameSummary => ({
  revision: revisionAt(fence, scanned), mistakes: scanned === "first" ? 2 : 1, blunders: 1,
  moves: scanned === "first" ? [nc6, nf6] : [nf6],
  // One lesson, chosen for practice. It is a counted move, so it is a turning point, and the largest loss here.
  turningPoints: [5], lessons: [5], lessonMoves: [nf6], practice: [5], primary: 5,
  ranked: scanned === "first" ? [5, 3] : [5], biggest: 5,
});

type Bank = { summary: GameSummary | null; bank: string; moments: MomentRecord[]; scan?: unknown };
type Decided = { status: string; result?: { summary: GameSummary; curve: number[]; turning: number[];
  decisive: { ply: number; winBefore: number; winAfter: number } } };
type Streak = { summary: GameSummary; decisive: { ply: number; before: number; after: number } };

/** Read all six routes once they have settled and return their summaries by route. */
async function everyRoute() {
  const report = await get<Bank>("review?gameId=" + id);                       // Games and the game report
  const sameReport = await get<Bank>(`games/${id}/review`);
  const review = await settled<ReviewState>("analysis/review/game?id=" + id, r => r.state === "running");
  const moment = await settled<ScanState>("analysis/moment/scan?game=" + id, r => r.state === "running");
  const decided = await settled<Decided>("analysis/decided/game?gameId=" + id, r => r.status === "running");
  const streak = await get<Streak>("analysis/streak/game?id=" + id);
  if (review.state !== "done" || moment.state !== "done" || !decided.result) throw new Error("a route did not finish");
  return { report, sameReport, review: review.result, moment, decided: decided.result, streak,
    summaries: { report: report.summary, sameReport: sameReport.summary, review: review.result.summary,
      moment: moment.summary, decided: decided.result.summary, streak: streak.summary } };
}

it("reports the same plies, win chances, counts and leading move on every route", async () => {
  const engine = onlyAlternatives();
  const { report, review, moment, decided, streak, summaries } = await everyRoute();

  // The stated facts.
  const expected = summaryAt(1, "first");
  for (const [route, summary] of Object.entries(summaries)) expect(summary, route).toEqual(expected);
  expect(report.scan, "the scan stays on the server").toBeUndefined();
  expect(report.bank).toBe("ready");

  // Games and the report show the bank's moments. They are the summary's lessons, to the point.
  expect(report.moments.map(m => [m.ply, Math.round(m.beforeWin), Math.round(m.afterWin)])).toEqual([[5, 48, 0]]);

  // Review: every owner move has the win chances Analysis shows, and its counts are the summary's.
  const mine = review.moves.filter(m => m.color === "black");
  expect(mine.map(m => ({ ply: m.ply, before: 100 - m.whiteBefore, after: 100 - m.whiteAfter, drop: m.loss })))
    .toEqual(moment.moves.map(({ ply, before, after, drop }) => ({ ply, before, after, drop })));
  const counts = review.black.counts;
  expect(counts.mistake + counts.blunder + counts["missed-win"]).toBe(expected.mistakes);
  expect(counts.blunder).toBe(expected.blunders);
  expect(mine.filter(m => ["mistake", "blunder", "missed-win"].includes(m.grade)).map(m => m.ply)).toEqual(expected.moves.map(m => m.ply));
  expect(moment.moves.filter(m => m.confirmed).map(m => m.ply)).toEqual(expected.practice);
  expect(review.moves.filter(m => m.lesson).map(m => m.ply)).toEqual(expected.practice);
  // A turning point is always one of the counted moves.
  for (const ply of expected.turningPoints) expect(expected.moves.map(m => m.ply)).toContain(ply);

  // One ranking. "Biggest" is the largest loss; the move every page opens on is the primary lesson.
  expect(review.keyMoments).toEqual(expected.ranked.slice(0, 3));
  for (const ply of review.keyMoments) expect(["mistake", "blunder", "missed-win"]).toContain(review.moves[ply]!.grade);
  expect(moment.decisivePly).toBe(expected.primary);
  expect(streak.decisive.ply).toBe(expected.primary);
  expect(decided.decisive.ply).toBe(expected.primary! + 1);
  // Every marked move shows the reply, and a finished review is not called a preview.
  expect(mine.filter(m => m.grade !== "best" && m.grade !== "good" && m.grade !== "book" && m.grade !== "forced").every(m => m.reply || m.fenAfter === fens.at(-1))).toBe(true);
  expect(review.moves[3]!.reply).toMatchObject({ uci: "d1h5" });
  expect(moment).toMatchObject({ source: "review", bank: "ready" });

  // The three Analysis views: one decisive move, one curve.
  expect(streak.decisive).toMatchObject({ ply: 5, before: 48, after: 0 });
  expect(decided.decisive).toMatchObject({ ply: 6, winBefore: 48, winAfter: 0 });
  expect(decided.turning).toEqual([6]);
  expect(decided.curve).toEqual([100 - review.moves[0]!.whiteBefore, ...review.moves.map(m => 100 - m.whiteAfter)]);
  for (const move of expected.moves) {
    const replay = await get<{ before: number; after: number; played: { san: string }; source: string; confirmed: boolean }>(
      `analysis/moment/at?game=${id}&ply=${move.ply}&replay=1`);
    expect(replay).toMatchObject({ before: move.before, after: move.after, played: { san: move.san } });
    // The bank's review is the source of both moves. Only the lesson was looked at again.
    expect(replay).toMatchObject({ source: "review", confirmed: move.ply === 5 });
  }
  expect(engine.mock.calls.length).toBeGreaterThan(0);

  // The Review history counts the same set as the game itself.
  const index = await settled<ReviewIndex>("analysis/review/games", i => i.reviewed < i.total);
  expect(index).toMatchObject({ reviewed: 1, total: 1 });
  expect(index.games[0]).toMatchObject({ mistakes: expected.mistakes, blunders: expected.blunders });
});

it("follows the bank to a new revision on the same player, and drops a late answer for the old one", async () => {
  onlyAlternatives();
  const open = (retry = false) => get<ReviewState>(`analysis/review/game?id=${id}${retry ? "&retry=1" : ""}`);
  const revisionOf = (state: ReviewState) => state.state === "done" ? state.result.summary.revision : state.state;
  expect(revisionOf(await settled<ReviewState>("analysis/review/game?id=" + id, r => r.state === "running"))).toBe(revisionAt(1, "first"));

  // The bank starts over. The saved review is for a revision that no longer stands.
  Object.assign(bankState, { phase: "scanning", fence: 2 });
  expect(await open()).toEqual({ state: "running", done: 0, total: 0, bank: "pending" });
  expect(await open(true)).toEqual({ state: "running", done: 0, total: 0, bank: "pending" });
  expect(await get<ReviewIndex>("analysis/review/games")).toMatchObject({ reviewed: 0, total: 1, games: [{ mistakes: null, blunders: null }] });
  expect(await get<Bank>("review?gameId=" + id)).toMatchObject({ summary: null, bank: "pending" });

  // It finishes with a different verdict. Every route moves to it, with no retry.
  Object.assign(bankState, { phase: "completed", scan: secondScan });
  const second = await everyRoute();
  for (const [route, summary] of Object.entries(second.summaries)) expect(summary, route).toEqual(summaryAt(2, "second"));
  expect(second.review.keyMoments).toEqual([5]);
  expect(await settled<ReviewIndex>("analysis/review/games", i => i.reviewed < i.total))
    .toMatchObject({ reviewed: 1, games: [{ mistakes: 1, blunders: 1 }] });

  // A slow read begins at fence 3 and is still in flight when the bank reaches fence 4.
  Object.assign(bankState, { fence: 3, scan: firstScan });
  let release!: () => void;
  bankState.hold = new Promise<void>(resolve => { release = resolve; });
  const before = bankState.reads;
  const slow = open();
  await vi.waitFor(() => expect(bankState.reads).toBe(before + 1));
  Object.assign(bankState, { fence: 4, scan: secondScan });
  expect(revisionOf(await settled<ReviewState>("analysis/review/game?id=" + id, r => r.state === "running"))).toBe(revisionAt(4, "second"));
  release();
  await slow;
  await new Promise(resolve => setTimeout(resolve, 20));
  // The late fence-3 answer changed nothing, here or in what was saved.
  const after = await open();
  expect(revisionOf(after)).toBe(revisionAt(4, "second"));
  expect(after.state === "done" && after.result.summary).toEqual(summaryAt(4, "second"));
  for (const [route, summary] of Object.entries((await everyRoute()).summaries)) expect(summary, route).toEqual(summaryAt(4, "second"));

  // A failed review is an error. When the bank recovers, the error goes without "Try again".
  Object.assign(bankState, { phase: "failed", fence: 5 });
  expect(await open()).toMatchObject({ state: "error", bank: "failed" });
  Object.assign(bankState, { phase: "completed", fence: 6, scan: firstScan });
  expect(revisionOf(await settled<ReviewState>("analysis/review/game?id=" + id, r => r.state === "running"))).toBe(revisionAt(6, "first"));
});

it("drops every saved result when the scores change without a new revision", async () => {
  player = "rescored";
  onlyAlternatives();
  Object.assign(bankState, { fence: 20, scan: firstScan });
  const first = await everyRoute();
  for (const [route, summary] of Object.entries(first.summaries)) expect(summary, route).toEqual(summaryAt(20, "first"));
  expect(first.summaries.review!.mistakes).toBe(2);
  const index = () => settled<ReviewIndex>("analysis/review/games", i => i.reviewed < i.total);
  expect((await index()).games[0]).toMatchObject({ mistakes: 2, blunders: 1 });
  const replay = () => get<{ before: number; after: number; revision: string; pgnHash: string }>(`analysis/moment/at?game=${id}&ply=3&replay=1`);
  expect(await replay()).toMatchObject({ before: 50, after: 37, revision: revisionAt(20, "first"), pgnHash: "hash" });

  // The same review, the same fence, the same list entry. Only the scores differ: 2...Nc6 now costs 4 points, not 13.
  Object.assign(bankState, { scan: secondScan });
  expect(revisionAt(20, "second")).not.toBe(revisionAt(20, "first"));
  const second = await everyRoute();
  // No retry and no restart: the stories and the Review saved for the old scores are not read again.
  for (const [route, summary] of Object.entries(second.summaries)) expect(summary, route).toEqual(summaryAt(20, "second"));
  expect(second.review.moves[3]!.grade).not.toBe("mistake");
  expect(second.moment.moves.find(m => m.ply === 3)).toMatchObject({ before: 50, after: 46 });
  expect(await replay()).toMatchObject({ before: 50, after: 46, revision: revisionAt(20, "second") });
  expect((await index()).games[0]).toMatchObject({ mistakes: 1, blunders: 1 });

  // And back: the first scores are a first-class version again, not a stale file.
  Object.assign(bankState, { scan: firstScan });
  for (const [route, summary] of Object.entries((await everyRoute()).summaries)) expect(summary, route).toEqual(summaryAt(20, "first"));
});

it("tells apart a review that is pending, missing, failed or incomplete, and never saves a preview as the review", async () => {
  player = "partial";
  // Review searches nothing; the Analysis preview may search the game's positions.
  const engine = vi.spyOn(analysisEngine, "analyse").mockImplementation(async (fen, options) => {
    const move = options?.searchMoves?.[0] ?? legalAt(fen)[0]!;
    return [{ move, pv: [move], cp: 0, mate: null }];
  });
  const open = () => get<ReviewState>("analysis/review/game?id=" + id);

  Object.assign(bankState, { phase: null });
  expect(await open()).toEqual({ state: "running", done: 0, total: 0, bank: "missing" });
  expect((await get<Bank>("review?gameId=" + id)).bank).toBe("missing");
  Object.assign(bankState, { phase: "queued", fence: 7 });
  expect(await open()).toEqual({ state: "running", done: 0, total: 0, bank: "pending" });
  expect(engine, "Review searched on its own").not.toHaveBeenCalled();

  // Marked finished, but one position was never saved.
  const { ["ply:3"]: _missing, ...partial } = firstScan;
  Object.assign(bankState, { phase: "completed", scan: partial });
  expect(await open()).toMatchObject({ state: "error", bank: "invalid" });
  expect(await get<Bank>("review?gameId=" + id)).toMatchObject({ summary: null, bank: "invalid" });
  expect(await get<ReviewIndex>("analysis/review/games")).toMatchObject({ reviewed: 0, total: 1 });
  const preview = await settled<ScanState>("analysis/moment/scan?game=" + id, r => r.state === "running");
  expect(preview).toMatchObject({ state: "done", summary: null, source: "preview", bank: "invalid" });
  const replay = await get<{ source: string }>(`analysis/moment/at?game=${id}&ply=5&replay=1`);
  expect(replay.source).toBe("preview");

  // The scan is repaired under the same fence. Nothing has to be retried or restarted.
  Object.assign(bankState, { scan: firstScan });
  const repaired = await everyRoute();
  for (const [route, summary] of Object.entries(repaired.summaries)) expect(summary, route).toEqual(summaryAt(7, "first"));
  expect(repaired.moment).toMatchObject({ source: "review", bank: "ready" });
});

it("keeps the Review when the only-move search fails", async () => {
  player = "outage";
  const directory = join(process.env.CHESS_RIVET_ANALYSIS_CACHE!, "review");
  const files = () => { try { return readdirSync(directory); } catch { return []; } };
  // Earlier tests left the only-move answers for this game. An outage on a game seen for the first time has none.
  for (const file of files()) if (file.startsWith("only-")) rmSync(join(directory, file));
  const saved = () => files().length;
  const before = saved();
  const engine = vi.spyOn(analysisEngine, "analyse").mockRejectedValue(new Error("engine unavailable"));
  const review = await settled<ReviewState>("analysis/review/game?id=" + id, r => r.state === "running");
  if (review.state !== "done") throw new Error("Review failed with the engine: " + JSON.stringify(review));
  expect(review.result.summary).toEqual(summaryAt(bankState.fence, "first"));
  // The tag is unknown, so the move stays "best" (or a book move), never "forced".
  expect(review.result.moves.filter(m => m.grade === "forced")).toEqual([]);
  expect(review.result.moves[0]!.grade).toMatch(/best|book/);
  // One failure is an outage: no further searches for this game, and nothing half-known is saved.
  expect(engine).toHaveBeenCalledTimes(1);
  expect(saved()).toBe(before);
  expect(await get<ReviewIndex>("analysis/review/games"), "shown, so it counts as reviewed and nothing is waiting").toMatchObject({ reviewed: 1, waiting: 0 });

  // An engine that answers with nothing is the same outage: one call, nothing saved.
  const empty = vi.spyOn(analysisEngine, "analyse").mockResolvedValue([]);
  const retried = await get<ReviewState>("analysis/review/game?retry=1&id=" + id);
  expect(retried.state).toBe("done");
  await vi.waitFor(() => expect(empty).toHaveBeenCalledTimes(1));
  await new Promise(resolve => setTimeout(resolve, 50));
  expect(empty).toHaveBeenCalledTimes(1);
  expect(saved()).toBe(before);

  // The engine is back. "Try again" fills in the unknown tags, with the review on screen throughout, and saves it.
  const back = onlyAlternatives();
  expect((await get<ReviewState>("analysis/review/game?retry=1&id=" + id)).state, "never back to a progress bar").toBe("done");
  await vi.waitFor(() => expect(saved()).toBeGreaterThan(before));
  expect(back.mock.calls.length).toBeGreaterThan(1);
  // Complete now: opening it again asks nothing.
  const asked = back.mock.calls.length;
  expect((await get<ReviewState>("analysis/review/game?id=" + id)).state).toBe("done");
  expect((await get<ReviewState>("analysis/review/game?retry=1&id=" + id)).state).toBe("done");
  await new Promise(resolve => setTimeout(resolve, 50));
  expect(back.mock.calls.length).toBe(asked);
});

it("asks for unknown tags again when the game is simply opened, without Try again", async () => {
  player = "outage-reopen";
  const directory = join(process.env.CHESS_RIVET_ANALYSIS_CACHE!, "review");
  const files = () => { try { return readdirSync(directory); } catch { return []; } };
  for (const file of files()) if (file.startsWith("only-")) rmSync(join(directory, file));
  const before = files().length;
  vi.spyOn(analysisEngine, "analyse").mockRejectedValue(new Error("engine unavailable"));
  const review = await settled<ReviewState>("analysis/review/game?id=" + id, r => r.state === "running");
  expect(review.state).toBe("done");
  expect(files().length).toBe(before);
  const back = onlyAlternatives();
  expect((await get<ReviewState>("analysis/review/game?id=" + id)).state).toBe("done");
  await vi.waitFor(() => expect(files().length).toBeGreaterThan(before));
  expect(back).toHaveBeenCalled();
});

it("reads the game again only when the bank's own revision differs from the saved one", async () => {
  player = "revision-only";
  onlyAlternatives();
  Object.assign(bankState, { fence: 30, scan: firstScan });
  const open = () => settled<ReviewState>("analysis/review/game?id=" + id, r => r.state === "running");
  await open();
  const revisions = vi.fn(async () => revisionAt(30, bankState.scan === firstScan ? "first" : "second"));
  Object.assign(bank, { getReviewRevision: revisions });
  try {
    const reads = bankState.reads;
    expect(await open()).toMatchObject({ state: "done", result: { summary: summaryAt(30, "first") } });
    expect(revisions).toHaveBeenCalledTimes(1);
    expect(bankState.reads, "the same revision needs no second look at the game").toBe(reads);
    // Rescored under the same fence: the hash differs, so the review is built again.
    Object.assign(bankState, { scan: secondScan });
    expect(await open()).toMatchObject({ state: "done", result: { summary: summaryAt(30, "second") } });
    expect(bankState.reads).toBeGreaterThan(reads);
  } finally {
    delete (bank as { getReviewRevision?: unknown }).getReviewRevision;
  }
});

it("does not ask the only-move question again for a new bank revision", async () => {
  player = "memo";
  // Start without the answers earlier tests saved for this game.
  const directory = join(process.env.CHESS_RIVET_ANALYSIS_CACHE!, "review");
  for (const file of readdirSync(directory)) if (file.startsWith("only-")) rmSync(join(directory, file));
  const first = onlyAlternatives();
  await settled<ReviewState>("analysis/review/game?id=" + id, r => r.state === "running");
  const asked = first.mock.calls.length;
  expect(asked).toBeGreaterThan(0);
  // The bank checks the game again with the same scores. The tags are the same; nothing is searched.
  bankState.fence++;
  const again = vi.spyOn(analysisEngine, "analyse").mockRejectedValue(new Error("searched again"));
  const review = await settled<ReviewState>("analysis/review/game?id=" + id, r => r.state === "running");
  expect(review.state === "done" && review.result.summary.revision).toBe(revisionAt(bankState.fence, "first"));
  expect(again).not.toHaveBeenCalled();
});
