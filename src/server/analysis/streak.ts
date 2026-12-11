import type { GameRecord } from "../../domain/types.ts";
import type { AnalysisRequest, AnalysisRoute } from "./index.ts";
import type { AnalysisGame, GameAnalysis, StreakGameResult } from "./streak-game.ts";
import { cacheKey, gameJob, loadAnalysisGame, readCached } from "./game-cache.ts";

/**
 * Server routes for the streak view, under /api/players/:id/analysis/streak/...
 *   GET streak/set          the losses in the current streak, plus any results already cached; starts analysing the rest.
 *   GET streak/game?id=...  one loss's result (waits for it; the set's background queue is usually ahead).
 */

/** Analyse a set one game at a time, in order, so the first rows land first. */
const queues = new Map<string, Promise<unknown>>();
function warm(playerId: string, games: readonly AnalysisGame[]) {
  if (queues.has(playerId) || !games.length) return;
  const job = (async () => {
    for (const game of games) {
      try { await gameJob(game, true, true).promise; } catch { /* the per-game route reports it */ }
    }
  })();
  queues.set(playerId, job);
  void job.finally(() => queues.delete(playerId));
}

export interface StreakSelection {
  readonly rule: "peak" | "last";
  readonly peak: { readonly rating: number; readonly playedAt: number; readonly timeClass: string } | null;
  readonly latestRating: number | null;
  readonly gamesSincePeak: number;
}

export interface StreakLoss {
  readonly gameId: string;
  readonly opponent: string;
  readonly opponentRating: number;
  readonly myRating: number;
  readonly color: GameRecord["color"];
  readonly playedAt: number;
  readonly timeClass: GameRecord["timeClass"];
  readonly termination: string;
  readonly url: string;
}

const MAX_LOSSES = 12;
const PEAK_WINDOW_SECONDS = 30 * 24 * 3600;

/** The losses since the owner's recent rating peak (in their main time control), or else their last 10 losses. */
export function selectStreak(games: readonly GameRecord[]): { selection: StreakSelection; losses: GameRecord[] } {
  const sorted = games.filter(g => g.provider === "chesscom" && g.rated).sort((a, b) => b.playedAt - a.playedAt);
  const newest = sorted[0];
  const counts = new Map<string, number>();
  for (const g of sorted.slice(0, 30)) if (g.timeClass) counts.set(g.timeClass, (counts.get(g.timeClass) ?? 0) + 1);
  const mainClass = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  const window = sorted.filter((g) => g.timeClass === mainClass && g.myRating > 0 && newest && g.playedAt >= newest.playedAt - PEAK_WINDOW_SECONDS);
  let peak: GameRecord | null = null;
  for (const g of window) if (!peak || g.myRating > peak.myRating) peak = g; // newest first, so ties keep the most recent
  const latest = window[0] ?? null;
  if (peak && latest && peak.myRating > latest.myRating) {
    const since = window.filter((g) => g.playedAt > peak!.playedAt);
    const losses = since.filter((g) => g.result === "loss").slice(0, MAX_LOSSES);
    if (losses.length >= 4) {
      return {
        selection: {
          rule: "peak",
          peak: { rating: peak.myRating, playedAt: peak.playedAt, timeClass: peak.timeClass ?? "" },
          latestRating: latest.myRating,
          gamesSincePeak: since.length,
        },
        losses,
      };
    }
  }
  const losses = sorted.filter((g) => g.result === "loss").slice(0, 10);
  return { selection: { rule: "last", peak: null, latestRating: latest?.myRating ?? null, gamesSincePeak: 0 }, losses };
}

function lossRef(g: GameRecord): StreakLoss {
  return {
    gameId: g.gameId, opponent: g.opponent, opponentRating: g.opponentRating, myRating: g.myRating, color: g.color,
    playedAt: g.playedAt, timeClass: g.timeClass, termination: g.termination, url: g.url,
  };
}

async function loadGames(request: AnalysisRequest) {
  const { games } = await request.client.mistakeBank.getOrCreate([request.playerId]).listGames({ limit: 300 });
  return games as GameRecord[];
}

export const route: AnalysisRoute = async (request) => {
  const { sub, method, url, sendJson } = request;
  if (method !== "GET") return false;

  if (sub === "streak/set") {
    try {
      const games = await loadGames(request);
      const { selection, losses } = selectStreak(games);
      const results: Record<string, StreakGameResult> = {};
      const pending: AnalysisGame[] = [];
      for (const loss of losses) {
        // The individual game route can retry a missing review without hiding the other boards.
        const game = await loadAnalysisGame(request, loss.gameId).catch(() => null);
        if (!game) continue;
        const cached = await readCached<GameAnalysis>(cacheKey(game));
        if (cached) results[game.gameId] = cached.streak;
        else pending.push(game);
      }
      warm(request.playerId, pending);
      sendJson(200, { selection, losses: losses.map(lossRef), results });
    } catch (error) {
      sendJson(500, { error: error instanceof Error ? error.message : "streak set failed" });
    }
    return true;
  }

  if (sub === "streak/game") {
    const id = url.searchParams.get("id") ?? "";
    try {
      const game = await loadAnalysisGame(request, id);
      if (!game) { sendJson(404, { error: "game not found" }); return true; }
      sendJson(200, (await gameJob(game, url.searchParams.has("retry")).promise).streak);
    } catch (error) {
      sendJson(500, { error: error instanceof Error ? error.message : "streak analysis failed" });
    }
    return true;
  }
  return false;
};
