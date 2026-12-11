import type { AnalysisRoute } from "./index.ts";
import { gameJob, loadAnalysisGame } from "./game-cache.ts";

export const route: AnalysisRoute = async (request) => {
  const { sub, method, url, sendJson } = request;
  if (sub !== "decided/game" || method !== "GET") return false;
  const gameId = url.searchParams.get("gameId");
  if (!gameId) { sendJson(400, { error: "gameId is required" }); return true; }
  const game = await loadAnalysisGame(request, gameId);
  if (!game) { sendJson(404, { error: "Game not found" }); return true; }
  const job = gameJob(game, url.searchParams.has("retry"));
  if (job.result) sendJson(200, { status: "done", result: job.result.decided });
  else if (job.error) sendJson(200, { status: "error", error: job.error });
  else sendJson(200, { status: "running", done: job.done, total: job.total });
  return true;
};
