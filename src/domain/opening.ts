import type { Color } from "./types.ts";

/** Win chances are the player's own, 0 to 100. */
export interface OpeningLine {
  /** The family of the book it belongs to (GET /api/openings/:family), or null for a first move without a name. */
  family: string | null;
  /** Stable for the same position and colour, so a link to it keeps working. */
  id: string;
  name: string;
  /** The side the player had. */
  color: Color;
  /** Moves from the start that lead to `fen`, and the position where this opening begins. */
  moves: { san: string; uci: string }[];
  fen: string;
  games: number;
  wins: number;
  draws: number;
  losses: number;
  /** Points per game (win 1, draw ½) and what the ratings of both players say to expect. Null without ratings. */
  score: number;
  expected: number | null;
  /** Average win chance when the opening is over, against the same average over all the player's openings with this colour. */
  leaves: number;
  usual: number;
  /**
   * weak: the opening itself goes wrong more than chance explains. unlucky: the results are bad, the opening is not,
   * so the games are lost later.
   * few: too few games to say, or bad results where a few more games have to tell whether it is the opening.
   */
  verdict: "weak" | "unlucky" | "fine" | "strong" | "few";
  /** Not weak yet, but it cost more than usual so far. Chance can still do that; more games will tell. */
  maybe?: true;
  /** Win chance this opening gives away by itself: a gambit, or a first move like 1.g4. Not counted as a weakness while the player scores. */
  price?: number;
  /** Where it goes wrong most often: one position the player reached, the move played there and a better one. */
  leak: OpeningLeak | null;
  gameIds: string[];
}

export interface OpeningLeak {
  ply: number;
  fen: string;
  /** The moves from the start to `fen`, as in the game `gameId`. */
  moves: { san: string; uci: string }[];
  played: { san: string; uci: string };
  better: { san: string; uci: string };
  /** The engine's lines in SAN: their answer to `played` and what follows, and the line that starts with `better`. */
  replyLine: readonly string[];
  bestLine: readonly string[];
  /** Games that reached this position, how often the move was played there, and the average win chance it cost. */
  reached: number;
  times: number;
  cost: number;
  gameId: string;
  /** The mistake in `gameId`, when it can be practised at /drills?moment=. */
  momentId?: string;
}

export interface OpeningReport {
  selection: string;
  /** Rated games of this kind that were checked, and the ones too short or odd to count. */
  games: number;
  skipped: number;
  /** Worst first: what is worth working on is on top. */
  openings: OpeningLine[];
}
/** GET /api/players/:player/openings?selection=blitz|rapid|bullet */
export type OpeningsReply = OpeningReport | { pending: true; checked: number; total: number };

/** A named opening, whether somebody played it or not. Moves are UCI. */
export interface OpeningFamily {
  /** The name in lower case, with "-" for everything that is not a letter or digit. */
  id: string;
  name: string;
  eco: string[];
  /** The side that chooses it. */
  color: Color;
  /** From the start to where it begins. */
  moves: string[];
  /** White's win chance there, 0 to 100. */
  eval: number | null;
  /** How many named lines it has. */
  lines: number;
}
/** GET /api/openings */
export interface OpeningFamilies { families: OpeningFamily[] }
/** GET /api/openings/:family. `eval` is White's win chance, 0 to 100. */
export interface OpeningFamilyLines {
  family: OpeningFamily;
  lines: { name: string; eco: string; moves: string[]; eval: number | null }[];
}
/** GET /api/openings/at?moves=e2e4.c7c5: one position after any legal moves. All win chances are White's, 0 to 100. */
export interface OpeningPosition {
  /** The last named position on the way here, or null when there was none. */
  name: string | null;
  eco: string | null;
  family: string | null;
  fen: string;
  eval: number | null;
  /** The engine's best move and up to two that are nearly as good, each with the line that follows (SAN). */
  best: { uci: string; san: string; eval: number; line: string[] }[];
  /**
   * What a human-like model expects players of a level to play: a guess, not a statistic. `share` in percent,
   * `eval` White's win chance after the move, so an answer that is common and bad can be told.
   */
  human: { level: number; moves: { uci: string; san: string; share: number; eval: number | null }[] }[];
}

/** A line played from memory: right at once in every move, or not. `stop`: it need not come back any more. */
export interface LineResult { moves: string[]; color: Color; clean?: boolean; stop?: boolean }
/** An opening line that comes back. `at` is when, `due` that it can be played now. */
export interface LearnedLine { moves: string[]; color: Color; name: string; at: number; due: boolean }
export interface LearnedLines { lines: LearnedLine[] }
