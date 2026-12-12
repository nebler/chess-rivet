import { positionKey, preparePuzzle } from "./catalog.ts";
import type { CatalogPuzzle } from "./match.ts";

export interface BlitzPuzzle {
  fen: string;
  solution: string;
  source: "lichess" | "starter";
}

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

export function blitzRound(catalog: readonly CatalogPuzzle[]): BlitzPuzzle[] {
  const puzzles: BlitzPuzzle[] = [];
  const seen = new Set<string>();
  function add(puzzle: BlitzPuzzle) {
    const key = positionKey(puzzle.fen);
    if (!seen.has(key)) puzzles.push(puzzle);
    seen.add(key);
  }
  const pool = catalog.filter(p => p.rating <= 1450 && p.moves.length <= 4);
  for (let tries = 0; pool.length && puzzles.length < ROUND_SIZE && tries < 60; tries++) {
    try {
      const { fen, line } = preparePuzzle(draw(pool));
      add({ fen, solution: line[0]!.uci, source: "lichess" });
    } catch { /* Skip malformed rows in a local catalog. */ }
  }
  const reserve = [...starters];
  while (puzzles.length < ROUND_SIZE) {
    const [fen, solution] = draw(reserve);
    add({ fen, solution, source: "starter" });
  }
  return puzzles;
}
