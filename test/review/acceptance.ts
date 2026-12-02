import { Chess } from "chess.js";
import { appendFileSync, readFileSync } from "node:fs";
import type { EngineEvalRequest, PositionEvaluation } from "../../src/domain/types.ts";
import { terminalScore } from "../../src/domain/threats.ts";
import { SupervisedEngineService } from "../../src/engines/service.ts";
import { parseChessComGame, type ChessComRawGame } from "../../src/import/chesscom.ts";
import {
  BACKFILL_CONFIRMATION_PROFILE, buildReviewedGame, DEFAULT_SCAN_PROFILE, extractGamePositions, moveToUci,
} from "../../src/review/index.ts";

const [fixturePath, cachePath, scanNodesArg, tier] = process.argv.slice(2);
if (!fixturePath) {
  throw new Error("Usage: pnpm exec tsx test/review/acceptance.ts <fixture.json> [eval-cache.jsonl] [scan-nodes] [backfill]");
}
const fixture = JSON.parse(readFileSync(fixturePath, "utf8")) as { account: string; games: ChessComRawGame[] };
const scanNodes = scanNodesArg ? Number(scanNodesArg) : DEFAULT_SCAN_PROFILE.nodes;
if (!Number.isSafeInteger(scanNodes) || scanNodes <= 0) throw new Error("Expected a positive scan node budget");

if (tier !== undefined && tier !== "backfill") throw new Error("Expected the optional backfill tier");

const startedAt = performance.now();
const engine = new SupervisedEngineService({ defaultTimeoutMs: 90_000 });
const cache = new Map<string, PositionEvaluation>();
if (cachePath) {
  try {
    for (const line of readFileSync(cachePath, "utf8").trim().split("\n").filter(Boolean)) {
      const [key, evaluation] = JSON.parse(line) as [string, PositionEvaluation];
      cache.set(key, evaluation);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

async function evaluate(request: Omit<EngineEvalRequest, "requestKey">): Promise<PositionEvaluation> {
  const requestKey = JSON.stringify([engine.defaultProfileFingerprint, request]);
  const cached = cache.get(requestKey);
  if (cached) return cached;
  const result = await engine.evaluate({ ...request, requestKey });
  cache.set(requestKey, result);
  if (cachePath) appendFileSync(cachePath, JSON.stringify([requestKey, result]) + "\n");
  return result;
}

function count(values: ReadonlyArray<string>): Record<string, number> {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return Object.fromEntries([...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])));
}

async function review(raw: ChessComRawGame) {
  const imported = parseChessComGame(fixture.account, raw);
  if (!imported) throw new Error(`Fixture game is missing standard chess PGN: ${raw.url}`);
  const game = { ...imported, importedAt: 0, reviewPhase: null, momentCount: 0 };
  const positions = extractGamePositions(game.pgn);
  const board = new Chess(positions.fens[0]!);
  const evaluations: PositionEvaluation[] = [];
  for (let first = 0; first < positions.fens.length; first += engine.backgroundConcurrency) {
    const batch = positions.fens.slice(first, first + engine.backgroundConcurrency);
    evaluations.push(...await Promise.all(batch.map((fen, offset) => {
      const terminal = terminalScore(board);
      const move = positions.moves[first + offset];
      if (move) board.move(move);
      return terminal ?? evaluate({ fen, lane: "background", searchNodes: scanNodes });
    })));
  }
  const report = await buildReviewedGame({
    game, positions, evaluations, profileId: engine.defaultProfile.id,
    confirmationConcurrency: engine.backgroundConcurrency,
    ...(tier === "backfill" && { confirmationProfile: BACKFILL_CONFIRMATION_PROFILE }),
    search: (position, nodes, searchMove) => {
      const moves = position.history({ verbose: true });
      return evaluate({
        fen: moves[0]?.before ?? position.fen(), history: moves.map(moveToUci),
        ...(searchMove !== undefined && { searchMove }), searchNodes: nodes, lane: "background",
      });
    },
  });
  return { gameId: game.gameId, ...report };
}

const reports: Awaited<ReturnType<typeof review>>[] = [];
const games = fixture.games.entries();
let completed = 0;
try {
  const workers = Math.max(1, Math.min(2, engine.backgroundConcurrency));
  const results = await Promise.allSettled(Array.from({ length: workers }, async () => {
    for (const [index, raw] of games) {
      const report = await review(raw);
      reports[index] = report;
      console.error(`Reviewed ${++completed}/${fixture.games.length} ${report.gameId}`);
    }
  }));
  const failure = results.find((result) => result.status === "rejected");
  if (failure?.status === "rejected") throw failure.reason;
} finally {
  await engine.close();
}

const moments = reports.flatMap(({ moments }) => moments);
const insights = reports.flatMap(({ insights }) => insights);
const annotated = moments.filter(({ motif, evidence }) => motif?.length && evidence.explanation?.length);
const missedTactics = moments.filter(({ kind }) => kind === "missed-tactic");
console.log(JSON.stringify({
  games: reports.length,
  scanNodes,
  confirmationTier: tier ?? "recent",
  seconds: (performance.now() - startedAt) / 1000,
  moments: moments.length,
  momentsByKind: count(moments.map(({ kind }) => kind)),
  momentsByMotif: count(moments.flatMap(({ motif }) => motif?.length ? [...motif] : ["(none)"])),
  motifAndExplanation: annotated.length,
  motifAndExplanationPercent: moments.length ? 100 * annotated.length / moments.length : 0,
  missedTacticPercent: moments.length ? 100 * missedTactics.length / moments.length : 0,
  insights: insights.length,
  insightsByKind: count(insights.map(({ kind }) => kind)),
  insightsPerGame: reports.length ? insights.length / reports.length : 0,
  gamesWithInsights: reports.filter(({ insights }) => insights.length).length,
  examples: moments.map(({ gameId, ply, kind, motif, playedSan, evidence }) => ({
    gameId, ply, kind, motif, playedSan, explanation: evidence.explanation,
    bestLine: evidence.bestLine.map(({ san }) => san),
    punishLine: evidence.punishLine.map(({ san }) => san),
  })),
}, null, 2));
