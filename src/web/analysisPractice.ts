import { Chess } from "chess.js";
import type { GameRecord } from "../domain/types.ts";
import type { MomentReplay } from "../server/analysis/moment.ts";

// One breadcrumb for this tab. Analysis tries never enter the graded puzzle history.
const key = "chess-rivet:last-analysis:v1";

export function rememberAnalysisPractice(
  player: string,
  game: Pick<GameRecord, "gameId" | "opponent" | "pgnHash">,
  moment: Pick<MomentReplay, "ply" | "moveNumber" | "fenBefore" | "best">,
  attempt: { uci: string; hinted: boolean },
) {
  try {
    const move = new Chess(moment.fenBefore).move(attempt.uci);
    sessionStorage.setItem(key, JSON.stringify({
      player, game: game.gameId, hash: game.pgnHash, opponent: game.opponent,
      ply: moment.ply, number: moment.moveNumber, san: move.san,
      hinted: attempt.hinted, matched: move.lan === moment.best?.uci,
    }));
  } catch { /* Optional context must never interrupt the board. */ }
}

export function forgetAnalysisPractice() {
  try { sessionStorage.removeItem(key); } catch { /* Storage is optional. */ }
}

export function recentAnalysisPractice(player: string): HTMLElement | null {
  try {
    const last = JSON.parse(sessionStorage.getItem(key) ?? "null");
    if (last?.player !== player || !Number.isInteger(last.ply) || last.ply < 0 ||
        !Number.isInteger(last.number) || last.number < 1 || typeof last.opponent !== "string" ||
        typeof last.san !== "string" || typeof last.game !== "string" || typeof last.hash !== "string") return null;
    const note = document.createElement("aside");
    note.className = "recent-analysis";
    const link = document.createElement("a");
    const query = new URLSearchParams({ view: "moment", game: last.game, ply: String(last.ply), hash: last.hash });
    link.href = "/analysis?" + query;
    const name = last.opponent.length > 22 ? last.opponent.slice(0, 21) + "…" : last.opponent;
    link.textContent = "Review move " + last.number + (name ? " vs " + name : "");
    if (name !== last.opponent) link.title = last.opponent;
    const info = document.createElement("span");
    const result = last.matched ? last.san + " matched the engine" : "You tried " + last.san;
    info.textContent = result + (last.hinted ? " · Hint used" : "") + " · Unscored analysis this session";
    note.append(link, info);
    return note;
  } catch { return null; }
}
