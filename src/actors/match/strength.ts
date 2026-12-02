import { Chess } from "chess.js";
import type { ImportedGame } from "../../domain/types.ts";

type GameSelection = "rated-rapid" | "rated" | "rematch";
export type ListStrengthGames = (input: {
  selection: GameSelection;
  limit: number;
  offset?: number;
}) => Promise<{ games: ImportedGame[] }>;

const REMATCH_WINDOW = 8;

function ratedChessCom(game: ImportedGame): boolean {
  return game.provider === "chesscom" && game.rated && Number.isFinite(game.myRating) && game.myRating > 0;
}

function playedRematch(game: ImportedGame): boolean {
  if (game.provider !== "rematch") return false;
  const board = new Chess();
  try {
    board.loadPgn(game.pgn);
    return board.history().length >= 4;
  } catch {
    return false;
  }
}

export function matchStrength(games: readonly ImportedGame[]) {
  const rated = games.filter(ratedChessCom);
  const rating = rated.find((game) => game.timeClass === "rapid")?.myRating ?? rated[0]?.myRating ?? 1_000;
  const recent = games.filter(playedRematch).slice(0, REMATCH_WINDOW);
  const balance = recent.reduce((sum, { result }) => sum + (result === "win" ? 1 : result === "loss" ? -1 : 0), 0);
  const adjustment = recent.length < 2 ? 0 : Math.max(-75, Math.min(75, 15 * balance));
  return { ownerRating: rating, targetElo: Math.max(100, rating + 125 + adjustment) };
}

export async function loadMatchStrength(listGames: ListStrengthGames) {
  async function recent(selection: GameSelection, count: number, valid: (game: ImportedGame) => boolean) {
    const matches: ImportedGame[] = [];
    for (let offset = 0, limit = count; matches.length < count; offset += limit, limit = 32) {
      const { games } = await listGames({ selection, limit, offset });
      matches.push(...games.filter(valid));
      if (games.length < limit) break;
    }
    return matches.slice(0, count);
  }
  const [rated, rematches] = await Promise.all([
    recent("rated-rapid", 1, ratedChessCom).then((games) => games.length ? games : recent("rated", 1, ratedChessCom)),
    recent("rematch", REMATCH_WINDOW, playedRematch),
  ]);
  return matchStrength([...rated, ...rematches]);
}
