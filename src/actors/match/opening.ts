import { Chess } from "chess.js";
import type { OpeningTarget } from "../../bot/strategy.ts";
import type { OpeningsReply } from "../../domain/opening.ts";
import type { Color, ImportedGame } from "../../domain/types.ts";
import { bookLineOf } from "../../domain/opening-book.ts";
import { positionOf } from "../../progress/opening-names.ts";

/** The moves a game against Nemesis starts with. */
export type ChosenOpening = { moves: string[]; name?: string };

/** Header of the saved game: these half-moves were set up, not played. */
export const OPENING_PLIES = "OpeningPlies";
const LONGEST = 40;

/** Whether whoever is to move can still avoid being mated at once. */
const escapes = (board: Chess) => board.moves({ verbose: true }).some(({ after }) =>
  !new Chess(after).moves().some(san => san.endsWith("#")));

/**
 * Null unless every move is legal from the start and there is a game left to play. An opening that ends in mate
 * starts where the player can still give it, or avoid it.
 */
export function chosenOpening(moves: readonly unknown[], color: Color): ChosenOpening | null {
  if (!moves.length || moves.length > LONGEST) return null;
  const board = new Chess();
  const positions = [positionOf(board.fen())];
  for (const uci of moves) {
    if (typeof uci !== "string") return null;
    try {
      if (board.move(uci).lan !== uci) return null;
    } catch {
      return null;
    }
    positions.push(positionOf(board.fen()));
  }
  const name = bookLineOf(positions)?.name;
  const start = [...moves] as string[];
  if (board.isCheckmate()) {
    const mated = board.turn() === color[0];
    do { board.undo(); start.pop(); } while (start.length && mated && (board.turn() !== color[0] || !escapes(board)));
  }
  if (board.isGameOver() || !start.length) return null;
  return { moves: start, ...(name ? { name } : {}) };
}

/** Where the player went wrong: the moves that lead there, or the game and half-move to read them from. */
export interface OpeningMistake { gameId: string; ply: number; times: number; moves?: string[] }

export function reportedMistakes(report: OpeningsReply | null, color: Color): OpeningMistake[] {
  if (!report || "pending" in report) return [];
  return report.openings.flatMap(({ color: side, leak }) => side === color && leak
    ? [{ gameId: leak.gameId, ply: leak.ply, times: leak.times, ...(leak.moves ? { moves: leak.moves.map(({ uci }) => uci) } : {}) }] : []);
}

const MISTAKES_UNTIL = 30;

export function movesOf(pgn: string | undefined, plies: number): string[] {
  const board = new Chess();
  try { if (pgn) board.loadPgn(pgn); } catch { return []; }
  return board.history({ verbose: true }).slice(0, plies).map(({ lan }) => lan);
}

/**
 * Lines of the player's own games that run through this opening into a position where the player went wrong.
 * Nemesis steers there: it knows this opponent. Results are no reason, a lost game can have had a good opening.
 */
export function preparedLines(
  opening: Pick<ChosenOpening, "moves">, color: Color, mistakes: readonly OpeningMistake[],
  games: readonly Pick<ImportedGame, "gameId" | "pgn" | "color">[],
): OpeningTarget[] {
  const lines = new Map<string, { moves: string[]; games: Set<string>; times: number }>();
  for (const { gameId, ply, times, moves: known } of mistakes) {
    if (ply <= opening.moves.length || ply > MISTAKES_UNTIL) continue;
    const moves = known?.slice(0, ply) ?? movesOf(games.find(game => game.gameId === gameId && game.color === color)?.pgn, ply);
    if (moves.length < ply || opening.moves.some((uci, at) => moves[at] !== uci)) continue;
    const key = moves.join(" "), line = lines.get(key) ?? { moves, games: new Set(), times: 0 };
    line.games.add(gameId);
    line.times = Math.max(line.times + 1, times);
    lines.set(key, line);
  }
  return [...lines.values()].sort((a, b) => b.times - a.times || b.moves.length - a.moves.length).slice(0, 6)
    .map(({ moves, times }) => ({
      name: "opening", color, moves, gamesSeen: times, prepared: true,
      weight: Math.round(1000 * times / (times + 1)) / 1000,
      behavior: "Heads for a position where you went wrong before",
    }));
}

/** How many of the games start with a line that is known to give this player trouble. The others start as anybody's would. */
export const ON_PURPOSE = 0.5;

/**
 * One of these lines, so that a game is not steered by three plans at once, and never one that the latest games
 * against Nemesis (`last`, their moves) went through already.
 */
export function openingForToday(
  lines: readonly OpeningTarget[], color: Color, last: readonly (readonly string[])[], random: () => number = Math.random,
): OpeningTarget[] {
  const fresh = lines.filter(line => line.color === color && !last.some(game => line.moves.every((uci, at) => game[at] === uci)));
  if (!fresh.length) return [];
  let left = random() * fresh.reduce((sum, { weight }) => sum + weight, 0);
  return [fresh.find(({ weight }) => (left -= weight) < 0) ?? fresh.at(-1)!];
}
