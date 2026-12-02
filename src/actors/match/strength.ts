import { Chess } from "chess.js";
import type { ImportedGame } from "../../domain/types.ts";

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
  const rated = games.filter((game) => game.provider === "chesscom" && game.rated &&
    Number.isFinite(game.myRating) && game.myRating > 0);
  const rating = rated.find((game) => game.timeClass === "rapid")?.myRating ?? rated[0]?.myRating ?? 1_000;
  const recent = games.filter(playedRematch).slice(0, 8);
  const balance = recent.reduce((sum, { result }) => sum + (result === "win" ? 1 : result === "loss" ? -1 : 0), 0);
  const adjustment = recent.length < 2 ? 0 : Math.max(-75, Math.min(75, 15 * balance));
  return { ownerRating: rating, targetElo: Math.max(100, rating + 125 + adjustment) };
}
