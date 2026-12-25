import type { GameContext } from "./types.ts";
import type { GameOutcome, LineStep } from "../domain/types.ts";
import { Chess } from "chess.js";
import { moveUci } from "../drill/judge.ts";
import { hardest, positionKey, preparePuzzle } from "./catalog.ts";
import type { CatalogPuzzle } from "./match.ts";
import { blitzRatings, startOf } from "./skill.ts";

interface Position {
  fen: string;
  solution: string;
  line?: readonly LineStep[];
  leadIn?: GameContext["leadIn"];
}

export interface BlitzCandidate extends Position {
  outcome: GameOutcome;
  gameId: string;
  pgnHash: string;
  ply: number;
  momentId: string;
  opponent: string;
  moveNumber: number;
  played: string;
  timeControl?: string;
  timeClass?: string;
  pressure: boolean;
}

interface RecurringTheme {
  theme: string;
  games: number;
  group: "blitz" | "rapid";
}

export interface BlitzProfile {
  own: BlitzCandidate[];
  recurring: RecurringTheme[];
}

export type BlitzPuzzle =
  | (BlitzCandidate & { source: "own" })
  | (Position & { source: "lichess"; puzzleId: string; rating: number; match?: RecurringTheme })
  | (Position & { source: "starter" });

export const ROUND_SIZE = 10;

// Short mating positions keep the mode playable without the optional catalog.
const starters = [
  ["6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1", "a1a8"],
  ["2r3k1/8/8/8/8/8/5PPP/6K1 b - - 0 1", "c8c1"],
  ["7k/5K2/8/8/8/8/8/6R1 w - - 0 1", "g1h1"],
  ["8/8/8/8/8/2k5/2q5/K7 b - - 0 1", "c2b2"],
  ["6rk/6pp/8/4N3/8/8/8/6K1 w - - 0 1", "e5f7"],
  ["6k1/8/8/8/4n3/8/6PP/6RK b - - 0 1", "e4f2"],
  ["7k/7p/5K2/8/8/8/8/6Q1 w - - 0 1", "g1g7"],
  ["4k3/1b6/8/6q1/8/8/5PPP/5RK1 b - - 0 1", "g5g2"],
  ["r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4", "h5f7"],
  ["rnbqkbnr/pppp1ppp/8/4p3/6P1/5P2/PPPPP2P/RNBQKBNR b KQkq - 0 2", "d8h4"],
  ["2kr4/ppp5/8/6B1/8/8/6PP/3R2K1 w - - 0 1", "d1d8"],
  ["8/8/8/8/6q1/5k2/8/7K b - - 0 1", "g4g2"],
] as const;

function draw<T>(pool: T[]): T {
  const i = Math.floor(Math.random() * pool.length);
  const item = pool[i]!;
  pool[i] = pool.at(-1)!;
  pool.pop();
  return item;
}

/** Ten boards for a player of this skill (skill.ts). The Lichess puzzles among them get harder from one to the next:
 * nobody drowns at the start, and a good player still meets something hard in every round. */
export function blitzRound(
  catalog: readonly CatalogPuzzle[],
  profile: BlitzProfile = { own: [], recurring: [] },
  points = startOf(null),
): BlitzPuzzle[] {
  const puzzles: BlitzPuzzle[] = [];
  const seen = new Set<string>();
  function add(puzzle: BlitzPuzzle) {
    const key = positionKey(puzzle.fen);
    if (seen.has(key)) return false;
    puzzles.push(puzzle);
    seen.add(key);
    return true;
  }

  for (const pressure of [true, false]) {
    const pool = profile.own.filter(p => p.pressure === pressure);
    while (pool.length && puzzles.length < 4) {
      const candidate = draw(pool);
      try {
        const board = new Chess(candidate.fen);
        if (board.isGameOver()) continue;
        moveUci(board, candidate.solution);
        add({ ...candidate, source: "own" });
      } catch { /* Skip unusable historical positions. */ }
    }
  }

  const short = catalog.filter(p => p.moves.length <= 4);
  const tried = new Set<string>();
  function pick(pool: CatalogPuzzle[], match?: RecurringTheme) {
    for (let tries = 0; pool.length && tries < 60; tries++) {
      const row = draw(pool);
      if (tried.has(row.id)) continue;
      try {
        const { fen, line, trigger } = preparePuzzle(row);
        // A malformed duplicate must not suppress a playable row with the same id.
        tried.add(row.id);
        if (add({ fen, line, leadIn: { start: row.fen, moves: [trigger] }, solution: line[0]!.uci, source: "lichess", puzzleId: row.id, rating: row.rating,
          ...(match && { match }) })) return true;
      } catch { /* A bad catalog entry shouldn't break a round. */ }
    }
    return false;
  }

  const top = hardest(catalog), [first, last] = blitzRatings(points).map((rating, i) => Math.min(rating, i ? top : top - 400)) as [number, number], open = ROUND_SIZE - puzzles.length;
  // Cycle through the strongest themes, and use Rapid only when Blitz has none, as for a new Blitz player.
  // Two boards or more stay free for something else.
  const themes = (["blitz", "rapid"] as const).map(group => profile.recurring.filter(m => m.group === group)).find(list => list.length) ?? [];
  const themed = themes.length ? Math.min(4, open) : 0;
  for (let slot = 0; slot < open; slot++) {
    const rating = first + (last - first) * slot / Math.max(1, open - 1);
    const near = (gap: number) => short.filter(p => Math.abs(p.rating - rating) <= gap);
    // Spread over the round, or every hard board would be one of the same themes.
    const turn = Math.floor(slot * themed / open), match = Math.floor((slot + 1) * themed / open) > turn ? themes[turn % themes.length] : undefined;
    if (match && pick(near(150).filter(p => p.themes.includes(match.theme)), match)) continue;
    if (!pick(near(60)) && !pick(near(200)) && !pick([...short])) break;
  }
  const reserve = [...starters];
  while (puzzles.length < ROUND_SIZE) {
    const [fen, solution] = draw(reserve);
    add({ fen, solution, source: "starter" });
  }
  // Harder and harder, with the player's own boards anywhere in between: where a board comes from stays hidden until it is answered.
  const rising: BlitzPuzzle[] = puzzles.filter(p => p.source !== "own").sort((a, b) => (a.source === "lichess" ? a.rating : 0) - (b.source === "lichess" ? b.rating : 0));
  for (const own of puzzles.filter(p => p.source === "own")) rising.splice(Math.floor(Math.random() * (rising.length + 1)), 0, own);
  return rising;
}
