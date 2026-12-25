import { Chess } from "chess.js";
import type { ImportedGame } from "../../domain/types.ts";
import { OPENING_PLIES } from "./opening.ts";

type GameSelection = "rated-rapid" | "rated" | "rematch";
export type ListStrengthGames = (input: {
  selection: GameSelection;
  limit: number;
  offset?: number;
}) => Promise<{ games: ImportedGame[] }>;

const REMATCH_WINDOW = 10;
/**
 * How far below the rating it starts, so that about half of the points are won: at the same strength it
 * wins more, because its safe moves are picked for your weak spots.
 * Measured with human models as the player: at 1400, 200 below gave 50% (42 games) and 500 below 64% (39);
 * at 1900, 200 below gave 46% (39), 350 below 48% (45), 500 below 54% (38), 400 above 22% (23).
 */
const HEAD_START = [[450, 200], [1400, 200], [1900, 350]] as const;
export const WEAKEST = 100;
const STRONGEST = 2_500;
/** Close enough to the end to say so. Nemesis at 2500 won 9 of 11 and 9½ of 10 against Stockfish set to 2000 and 2300. */
const NEARLY_STRONGEST = 2_400;
/** How far a rating can be off the strength shown here. Blitz says little about a game without a clock. */
const RATING_SPREAD = 350;
/** Nobody knows how strong a player without a rating is: the first results here count for more. */
const UNRATED_SPREAD = 500;
/** Seconds after which a rapid rating is history for somebody who went on playing something else. */
const STALE = 365 * 86_400;
/** Ten times the odds for this many points. Between two human models the score changes about half as fast as between two rated players. */
const ODDS_SCALE = 800;
/** What an older practice game still counts beside the one after it. */
const FADE = 0.8;

export function headStart(rating: number): number {
  const at = HEAD_START.findIndex(([known]) => rating <= known);
  if (at === 0) return HEAD_START[0][1];
  const [low, high] = at < 0 ? [HEAD_START.at(-1)!, HEAD_START.at(-1)!] : [HEAD_START[at - 1]!, HEAD_START[at]!];
  return high === low ? low[1] : low[1] + (high[1] - low[1]) * (rating - low[0]) / (high[0] - low[0]);
}

function ratedChessCom(game: ImportedGame): boolean {
  return game.provider === "chesscom" && game.rated && Number.isFinite(game.myRating) && game.myRating > 0;
}

function playedRematch(game: ImportedGame): boolean {
  if (game.provider !== "rematch") return false;
  const board = new Chess();
  try {
    board.loadPgn(game.pgn);
    // The moves of a chosen opening were set up for the player.
    return board.history().length >= 4 + (Number(board.getHeaders()[OPENING_PLIES]) || 0);
  } catch {
    return false;
  }
}

export function matchStrength(games: readonly ImportedGame[]) {
  const rated = games.filter(ratedChessCom);
  const newest = Math.max(...rated.map(({ playedAt }) => playedAt));
  // Rapid says most about a game without a clock, daily games are played with an analysis board. Of blitz and bullet
  // it is the one played more lately, or every bullet game in between would bring another opponent.
  const quick = (["blitz", "bullet"] as const).map((kind) => rated.filter(({ timeClass }) => timeClass === kind))
    .reduce((most, next) => next.length > most.length ? next : most);
  const known = rated.find((game) => game.timeClass === "rapid" && newest - game.playedAt < STALE) ?? quick[0] ?? rated[0];
  const rating = known?.myRating ?? 1_000;
  const start = Math.max(WEAKEST, rating - headStart(rating));
  const recent = games.filter(playedRematch).slice(0, REMATCH_WINDOW);
  // Every game played here says more about this kind of game than the rating does.
  const doubt = (known ? RATING_SPREAD : UNRATED_SPREAD) ** 2 * (1 + recent.length / 6);
  // The strength at which these results are what to expect. The rating says where to look first; a few wins
  // or losses in a row move it a long way, the same results against a stronger Nemesis move it further.
  const pull = (strength: number) => (start - strength) / doubt + Math.LN10 / ODDS_SCALE *
    recent.reduce((sum, { result, opponentRating }, age) => {
      const against = opponentRating > 0 ? opponentRating : start;
      return sum + FADE ** age * ((result === "win" ? 1 : result === "loss" ? 0 : 0.5) - 1 / (1 + 10 ** ((against - strength) / ODDS_SCALE)));
    }, 0);
  let low = WEAKEST, high = STRONGEST;
  while (high - low > 0.5) {
    const middle = (low + high) / 2;
    if (pull(middle) > 0) low = middle;
    else high = middle;
  }
  return { ownerRating: rating, targetElo: Math.round(recent.length ? low : start) };
}

/** Nemesis is at one end of what it can play. */
export function strengthLimit(targetElo: number): "strongest" | "easiest" | undefined {
  return targetElo <= WEAKEST ? "easiest" : targetElo >= NEARLY_STRONGEST ? "strongest" : undefined;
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
    Promise.all([recent("rated-rapid", 1, ratedChessCom), recent("rated", 10, ratedChessCom)]).then((found) => found.flat()),
    recent("rematch", REMATCH_WINDOW, playedRematch),
  ]);
  return matchStrength([...rated, ...rematches]);
}
