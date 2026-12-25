import { Chess } from "chess.js";
import { familyId, openingBook } from "../domain/opening-book.ts";
import type { OpeningFamily } from "../domain/opening.ts";
import { MOMENT_MOTIFS, type Color } from "../domain/types.ts";
import { positionKey, preparePuzzle } from "./catalog.ts";
import { RISE, type CatalogEntry } from "./daily.ts";
import { LENGTHS, type CatalogPuzzle } from "./match.ts";
import { openingOf, type puzzlesByOpening } from "./openings.ts";
import { dailyRating, type Skill } from "./skill.ts";

const SET = 8;

/** The next boards from one opening: easier to harder around the usual rating, from the side that plays it where there is
 * a choice. `seen` counts from the board that was missed or seen longest ago, for when everything has been solved once. */
export function openingSet(pool: readonly CatalogPuzzle[], color: Color, { points, level }: Skill, seed: string, seen: ReadonlyMap<string, number>): CatalogEntry[] {
  const unseen = pool.filter(puzzle => !seen.has(puzzle.id));
  let left = unseen.length ? unseen : [...pool].sort((a, b) => seen.get(a.id)! - seen.get(b.id)!).slice(0, SET);
  const [least, most] = LENGTHS[level], boards = new Set<string>(), set: CatalogEntry[] = [];
  const count = Math.min(SET, left.length), steps = Math.max(1, count - 1);
  const variety = (id: string) => [...seed + id].reduce((sum, char) => Math.imul(sum ^ char.charCodeAt(0), 16_777_619), 0) >>> 0;
  while (set.length < count && left.length) {
    const wanted = dailyRating(points) + RISE * (2 * set.length / steps - 1), lines = new Set(set.map(entry => entry.opening));
    const cost = (puzzle: CatalogPuzzle) => Math.floor(Math.abs(puzzle.rating - wanted) / 75)
      // The first move of a puzzle is the opponent's.
      + (puzzle.fen.split(" ")[1] === color[0] ? 2 : 0)
      + Math.max(least - puzzle.moves.length, puzzle.moves.length - most, 0) / 2
      + (lines.has(openingOf(puzzle.openings)!.name) ? 0.5 : 0);
    const puzzle = left.reduce((best, next) => cost(next) - cost(best) < 0 || cost(next) === cost(best) && variety(next.id) > variety(best.id) ? next : best);
    left = left.filter(next => next !== puzzle);
    try {
      const prepared = preparePuzzle(puzzle), key = positionKey(prepared.fen);
      if (boards.has(key)) continue;
      boards.add(key);
      set.push({ ...prepared, source: "lichess", puzzleId: puzzle.id, rating: puzzle.rating, level, opening: openingOf(puzzle.openings)!.name,
        defense: puzzle.themes.includes("defensiveMove"), theme: MOMENT_MOTIFS.find(theme => theme !== "defensiveMove" && puzzle.themes.includes(theme)) ?? "advantage" });
    } catch { /* A malformed row does not block the rest. */ }
  }
  return set.sort((a, b) => a.rating! - b.rating!);
}

/** Enough puzzles for a round or more. */
const ENOUGH = 10;
/** For an opening with hardly any puzzles: the one it grows out of that does have them, which is what the game was called just before. */
export function openingBefore(family: Pick<OpeningFamily, "id" | "moves">, puzzles: ReturnType<typeof puzzlesByOpening>, own = 0) {
  if (own >= ENOUGH) return undefined;
  const { families, byPosition } = openingBook(), board = new Chess();
  const names = family.moves.map(move => { board.move(move); return byPosition.get(board.fen().split(" ", 4).join(" "))?.family; });
  for (const name of names.reverse()) {
    const before = name && families.get(familyId(name));
    if (before && before.id !== family.id && (puzzles.get(before.id)?.length ?? 0) >= ENOUGH) return { id: before.id, name: before.name };
  }
  return undefined;
}
