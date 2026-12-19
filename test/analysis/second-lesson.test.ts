import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Chess } from "chess.js";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

// Keep this test's saved results out of the owner's analysis cache.
await vi.hoisted(async () => {
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  process.env.CHESS_RIVET_ANALYSIS_CACHE = mkdtempSync(join(tmpdir(), "chess-rivet-second-lesson-"));
});

import type { GameRecord, MomentRecord, PositionEvaluation } from "../../src/domain/types.ts";
import { isTrainableMoment } from "../../src/puzzles/eligibility.ts";
import { analysisEngine } from "../../src/server/analysis/engine.ts";
import { playLine } from "../../src/server/analysis/moment-story.ts";
import type { MomentReplay, ScanState } from "../../src/server/analysis/moment.ts";
import type { ReviewState } from "../../src/server/analysis/review-types.ts";
import { createBankHttpHandler } from "../../src/server/http.ts";

/**
 * Two lessons in one game, neither a counted mistake. White has mate in one twice and both
 * times plays a move that mates a move later. The first lesson leads every page; the second
 * must be explained from the same fact when its replay is opened, not told it "kept your chances".
 */
const board = new Chess("7k/8/5K2/8/8/8/8/6Q1 w - - 0 1");
for (const san of ["Qg2", "Kh7", "Qg3", "Kh8", "Qg7#"]) board.move(san);
const history = board.history({ verbose: true });
const fens = [history[0]!.before, ...history.map(m => m.after)];
const mate = (n: number, best?: string): PositionEvaluation => ({ cp: n > 0 ? 10_000 - n : -10_000 - n, mate: true, mateIn: n, pv: best ? [best] : [] });
const evaluations = [mate(1, "g1g7"), mate(-1, "h8h7"), mate(1, "g2g7"), mate(-1, "h7h8"), mate(1, "g3g7"), mate(0)];
const scan = Object.fromEntries(fens.map((fen, i) => ["ply:" + i, { stepKey: "ply:" + i, fen, evaluatedAt: 1, eval: evaluations[i]! }]));

const game: GameRecord = {
  gameId: "fixture:two", provider: "chesscom", externalId: "two", pgnHash: "hash", pgn: board.pgn(),
  playedAt: 1, color: "white", result: "win", termination: "checkmate", rated: true, timeControl: "180",
  timeClass: "blitz", myRating: 480, opponentRating: 500, opponent: "them", opening: "", url: "",
  importedAt: 1, reviewPhase: "completed", momentCount: 2,
};
function lesson(ply: number, best: string, reply: string[]): MomentRecord {
  const move = history[ply]!;
  const bestLine = playLine(fens[ply]!, [best]);
  return {
    momentId: `fixture:two:ply:${ply}`, revisionId: "hash:p1", gameId: game.gameId, pgnHash: "hash", profileId: "p1",
    ply, moveNumber: Number(move.before.split(" ")[5]), kind: "missed-tactic", tags: [], patternKey: "missed-mate",
    beforeWin: 100, afterWin: 100, drop: 0, fen: fens[ply]!, playedUci: move.lan, playedSan: move.san,
    bestUci: bestLine[0]!.uci, bestSan: bestLine[0]!.san,
    evidence: { bestLine, punishLine: playLine(fens[ply + 1]!, reply), explanation: [], tacticalLesson: true,
      // The bank counts the played move: mate in two from before it.
      cpBefore: 9999, cpAfter: 9998, mateBefore: 1, mateAfter: 2, classifierVersion: "test" },
  };
}
const lessons = [lesson(0, "g1g7", ["h8h7", "g2g7"]), lesson(2, "g2g7", ["h7h8", "g3g7"])];
const bank = {
  async listGames() { return { games: [{ ...game, reviewRevision: "p1:f:1" }] }; },
  async getReview(input: { gameId: string; includeScan?: boolean }) {
    if (input.gameId !== game.gameId) return null;
    return { game, review: { profileId: "p1", profileFingerprint: "f", fence: 1, pgnHash: "hash", phase: "completed" },
      moments: lessons, practiceMoments: lessons, fixedPlies: [], insights: [], evaluationCount: fens.length, timeline: [],
      ...(input.includeScan && { scan }) };
  },
};

let server: ReturnType<typeof createServer>;
let base = "";
async function get<T>(path: string): Promise<T> {
  const response = await fetch(base + path, { headers: { authorization: "Bearer fixture" } });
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
  const handler = createBankHttpHandler({ mistakeBank: { getOrCreate: () => bank } } as never, { ownerToken: "fixture", enableNemesisGit: false });
  server = createServer((req, res) => void handler(req, res));
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/players/test/`;
  vi.spyOn(analysisEngine, "analyse").mockImplementation(async (fen, options) => {
    const move = options?.searchMoves?.[0] ?? new Chess(fen).moves({ verbose: true })[0]!.lan;
    return [{ move, pv: [move], cp: 0, mate: null }];
  });
});
afterAll(async () => {
  await new Promise(resolve => server.close(resolve));
  vi.restoreAllMocks();
});

it("explains the second lesson of a game from the same fact as the first, in Review and in Analysis", async () => {
  const id = encodeURIComponent(game.gameId);
  const review = await settled<ReviewState>("analysis/review/game?id=" + id, r => r.state === "running");
  if (review.state !== "done") throw new Error(JSON.stringify(review));
  const scanned = await settled<ScanState>("analysis/moment/scan?game=" + id, r => r.state === "running");
  if (scanned.state !== "done") throw new Error(JSON.stringify(scanned));

  // Both lessons are graded on their own numbers: nothing lost, nothing counted, and neither is a drill.
  // Uncounted, they are positions to practise and not turning points, so no move leads the game.
  expect(review.result.summary).toMatchObject({ mistakes: 0, practice: [0, 2], turningPoints: [], lessons: [], primary: null, biggest: null });
  expect(lessons.map(isTrainableMoment), "the played move passes the drill's own test").toEqual([false, false]);
  expect(scanned).toMatchObject({ decisivePly: null, openPly: null, source: "review" });

  const [first, , second] = review.result.moves;
  for (const move of [first!, second!]) expect(move).toMatchObject({ grade: "good", loss: 0, lesson: true, best: { san: "Qg7#" } });
  // Review: one sentence per lesson, from the mate counts.
  expect(first!.note).toBe("Still wins. Qg7# mates sooner: mate in 1 instead of 2.");
  expect(second!.note).toBe("Still wins. Qg7# mates sooner: mate in 1 instead of 2.");
  // Every lesson shows the reply too, whatever its grade.
  expect([first!.reply?.san, second!.reply?.san]).toEqual(["Kh7", "Kh8"]);

  // Analysis: both lessons are told the same way when their replay is opened.
  const replay = (ply: number) => get<MomentReplay>(`analysis/moment/at?game=${id}&ply=${ply}&replay=1`);
  const [lead, other] = [await replay(0), await replay(2)];
  expect(lead.finding).toMatchObject({
    headline: "On move 1, Qg2 still wins, but Qg7# mates sooner.", because: "Qg7# is mate in 1. After Qg2 it takes 2 moves." });
  expect(other.finding).toMatchObject({
    headline: "On move 2, Qg3 still wins, but Qg7# mates sooner.", because: "Qg7# is mate in 1. After Qg3 it takes 2 moves." });
  for (const one of [lead, other]) {
    expect(one.finding.headline).not.toContain("kept your chances");
    expect(one).toMatchObject({ source: "review", confirmed: true, before: 100, after: 100, best: { san: "Qg7#" } });
  }
});
