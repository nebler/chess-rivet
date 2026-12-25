import { bookFamily, familyId, openingBook } from "../domain/opening-book.ts";
import type { CatalogPuzzle } from "./match.ts";

/** Letters and digits only. The puzzles write "Caro-Kann_Defense" and "Grunfeld_Defense", the book "Caro-Kann Defense" and "Grünfeld Defense". */
const fold = (name: string) => familyId(name).replace(/-/g, "");

/** Names the puzzles still carry and the book has changed since, by what the opening is called there now. */
const RENAMED: Record<string, string> = {
  russiangame: "Petrov's Defense",
  indiandefensebudapestdefense: "Indian Defense: Budapest Gambit",
  queenspawngamemasonattack: "Queen's Pawn Game: Accelerated London System",
  queenspawngamemasonvariation: "Queen's Pawn Game: Accelerated London System",
  giuocopiano: "Italian Game: Giuoco Piano",
  bronsteingambit: "Indian Defense: Gibbins-Weidenhagen Gambit",
  kingspawn: "King's Pawn Game",
  guatemaladefense: "Owen Defense: Guatemala Defense",
  gedultsopening: "Barnes Opening: Gedult Gambit",
  crabopening: "Ware Opening: Crab Variation",
  norwegiandefense: "Modern Defense: Norwegian Defense",
  borgopening: "Borg Defense",
  systemdoubleduckformation: "Bird Opening: Double Duck Formation",
  system: "Bird Opening: Double Duck Formation",
  englundgambitcomplex: "Englund Gambit",
  englundgambitcomplexdeclined: "Englund Gambit Declined",
};

/** The opening as a player calls it, its id, and the line the puzzle comes from. */
export interface PuzzleOpening { opening: string; family: string; name: string }

let names: Map<string, string> | undefined;
const known = new Map<string, PuzzleOpening | null>();

/** The opening of a puzzle. Its tags go from the opening to the line, so the longest one says most. */
export function openingOf(tags: readonly string[]): PuzzleOpening | null {
  const tag = tags.reduce((long, next) => next.length > long.length ? next : long, "").replace(/_?Other_variations$/, "");
  if (!tag) return null;
  let found = known.get(tag);
  if (found === undefined) known.set(tag, found = lookUp(tag, tags));
  return found;
}

function lookUp(tag: string, tags: readonly string[]): PuzzleOpening | null {
  names ??= new Map(openingBook().lines.flatMap(({ name }) => [[fold(name.split(":")[0]!), name.split(":")[0]!], [fold(name), name]] as const));
  const named = (name: string) => ({ opening: bookFamily(name), family: familyId(bookFamily(name)), name });
  const exact = names.get(fold(tag)) ?? RENAMED[fold(tag)];
  if (exact) return named(exact);
  // A line the book calls something else now, in an opening it still knows.
  const words = tag.split("_"), short = tags.find(other => other !== tag && tag.startsWith(other + "_"));
  for (let at = short ? short.split("_").length : words.length - 1; at > 0; at--) {
    const opening = words.slice(0, at).join("_"), base = names.get(fold(opening)) ?? RENAMED[fold(opening)];
    if (base) return named(base.includes(":") ? base : base + ": " + words.slice(at).join(" "));
  }
  return null;
}

let index: { puzzles: readonly CatalogPuzzle[]; byFamily: Map<string, CatalogPuzzle[]> } | undefined;
/** Every puzzle that comes from an opening, by the id of the opening. */
export function puzzlesByOpening(puzzles: readonly CatalogPuzzle[]) {
  if (index?.puzzles !== puzzles) {
    const byFamily = new Map<string, CatalogPuzzle[]>();
    for (const puzzle of puzzles) {
      const family = openingOf(puzzle.openings)?.family;
      if (family) byFamily.get(family)?.push(puzzle) ?? byFamily.set(family, [puzzle]);
    }
    index = { puzzles, byFamily };
  }
  return index.byFamily;
}
