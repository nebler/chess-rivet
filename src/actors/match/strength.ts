import { Chess } from "chess.js";
import type { ImportedGame } from "../../domain/types.ts";

type GameSelection = "rated-rapid" | "rated" | "rematch";
export type ListStrengthGames = (input: {
  selection: GameSelection;
  limit: number;
  offset?: number;
}) => Promise<{ games: ImportedGame[] }>;

const REMATCH_WINDOW = 8;
// Measured for a 450-rated player with a stand-in who errs about as often: set level, he scored 21%;
// 125 below, 36%; 200 below, 67%; 300 below, 79%.
const HEAD_START = 200;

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
  // Its safe moves are picked for your weak spots, so at your own rating it wins most games. Start below
  // it and follow the results, so that about half of the games are won.
  const adjustment = recent.length < 2 ? 0 : 25 * balance;
  return { ownerRating: rating, targetElo: Math.max(100, rating - HEAD_START + adjustment) };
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
