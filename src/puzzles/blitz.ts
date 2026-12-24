import type { GameContext } from "./types.ts";
import type { GameOutcome, LineStep } from "../domain/types.ts";
import { Chess } from "chess.js";
import { moveUci } from "../drill/judge.ts";
import { START_LEVEL } from "./blitz-level.ts";
import { positionKey, preparePuzzle } from "./catalog.ts";
import type { CatalogPuzzle } from "./match.ts";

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
  | (Position & { source: "lichess"; rating: number; match?: RecurringTheme })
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

export function blitzRound(
  catalog: readonly CatalogPuzzle[],
  profile: BlitzProfile = { own: [], recurring: [] },
  level = START_LEVEL,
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

  // Reserve two general tactics even when there are plenty of recurring themes.
  const short = catalog.filter(p => p.moves.length <= 4);
  const nearby = short.filter(p => Math.abs(p.rating - level) <= 150);
  const tried = new Set<string>();
  function pick(pool: CatalogPuzzle[], match?: RecurringTheme) {
    for (let tries = 0; pool.length && tries < 60; tries++) {
      const row = draw(pool);
      if (tried.has(row.id)) continue;
      try {
        const { fen, line, trigger } = preparePuzzle(row);
        // A malformed duplicate must not suppress a playable row with the same id.
        tried.add(row.id);
        if (add({ fen, line, leadIn: { start: row.fen, moves: [trigger] }, solution: line[0]!.uci, source: "lichess", rating: row.rating,
          ...(match && { match }) })) return true;
      } catch { /* A bad catalog entry shouldn't break a round. */ }
    }
    return false;
  }

  // Cycle through the strongest available themes. Use Rapid only when
  // Blitz cannot fill the targeted slots, including for a new Blitz player.
  let targeted = 0;
  for (const group of ["blitz", "rapid"] as const) {
    const pools = profile.recurring.filter(m => m.group === group)
      .map(match => ({ match, pool: nearby.filter(p => p.themes.includes(match.theme)) }));
    while (targeted < 4) {
      const before = targeted;
      for (const { match, pool } of pools) {
        if (pick(pool, match)) targeted++;
        if (targeted === 4) break;
      }
      if (targeted === before) break;
    }
    if (targeted === 4) break;
  }
  for (const pool of [nearby, short]) {
    while (puzzles.length < ROUND_SIZE && pick(pool)) { /* Fill any open slots. */ }
  }
  const reserve = [...starters];
  while (puzzles.length < ROUND_SIZE) {
    const [fen, solution] = draw(reserve);
    add({ fen, solution, source: "starter" });
  }
  // Hide the source order until each answer is locked in.
  return Array.from({ length: ROUND_SIZE }, () => draw(puzzles));
}
