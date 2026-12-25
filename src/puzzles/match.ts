import type { Level } from "../domain/level.ts";
import type { MomentKind, MomentRuleTags } from "../domain/types.ts";
import { openingOf } from "./openings.ts";

export interface CatalogPuzzle {
  id: string;
  fen: string;
  moves: string[];
  rating: number;
  popularity: number;
  themes: string[];
  openings: string[];
}

export interface Focus {
  themes: readonly string[];
  side: "defend" | "attack" | null;
  phase?: MomentRuleTags["phase"];
  opening?: string;
}

const legacyThemes: Partial<Record<MomentKind, readonly string[]>> = {
  "missed-threat": ["defensiveMove", "hangingPiece"],
  "hung-material": ["hangingPiece"],
  "allowed-mate": ["defensiveMove", "mateIn1"],
  "missed-mate": ["mateIn1", "mateIn2"],
  "thrown-win": ["endgame"],
};

export function momentFocus(kind: MomentKind, tags: Partial<MomentRuleTags>, opening: string): Focus {
  const themes = tags.motif?.length ? tags.motif : legacyThemes[kind] ?? ["advantage"];
  const side = tags.side ?? (["missed-threat", "allowed-mate", "hung-material"].includes(kind)
    ? "defend" : ["missed-tactic", "thrown-win", "missed-mate"].includes(kind) ? "attack" : null);
  const phase = tags.phase ?? (kind === "thrown-win" ? "endgame" : undefined);
  return { themes, side, ...(phase ? { phase } : {}), opening };
}

/** What the board is chosen for beside its theme. */
export interface Wanted {
  /** The rating it should have, and the level of the player. */
  rating: number;
  level: Level;
  /** A move that threatens nothing at first sight, or a defence. */
  quiet?: boolean;
}

/** Your moves and theirs, with the one before the puzzle. A stronger player gets longer lines, not harder first moves only. */
export const LENGTHS: Record<Level, [number, number]> = { 0: [2, 2], 1: [2, 4], 2: [4, 6], 3: [6, 10] };
const isQuiet = (puzzle: CatalogPuzzle) => puzzle.themes.some(theme => theme === "quietMove" || theme === "defensiveMove" || theme === "zugzwang");
/** Themes that are over after one look. */
const PLAIN = new Set(["mateIn1", "oneMove", "hangingPiece"]);
export function forLevel(focus: Focus, level: Level): Focus {
  return level < 2 ? focus : { ...focus, themes: focus.themes.filter(theme => !PLAIN.has(theme)) };
}

function openingWords(name: string) {
  return name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\bdefence\b/g, "defense")
    .replace(/['’]/g, "").split(/[^a-z0-9]+/).filter(Boolean).join(" ");
}

function relatedOpening(a: string, b: string) {
  const left = a;
  const right = b;
  return Boolean(left && right && (left === right || left.startsWith(right + " ") || right.startsWith(left + " ")));
}

export function rankPuzzles(
  catalog: readonly CatalogPuzzle[], focus: Focus, wanted: Wanted,
  openings: readonly string[], seed: string,
) {
  const [least, most] = LENGTHS[wanted.level];
  const ownOpening = openingWords(focus.opening ?? "");
  const familiarOpenings = openings.map(openingWords);
  return catalog.flatMap((puzzle) => {
    const shared = focus.themes.filter((theme) => theme !== "defensiveMove" && puzzle.themes.includes(theme));
    const defense = puzzle.themes.includes("defensiveMove");
    const theme = shared[0] ?? (defense ? "defensiveMove" : puzzle.themes[0] ?? "advantage");
    const gap = Math.abs(puzzle.rating - wanted.rating);
    if (gap > 300) return [];
    // The puzzles say Russian Game where a player's games say Petrov's Defense.
    const tags = [...puzzle.openings, openingOf(puzzle.openings)?.opening ?? ""].map(openingWords);
    const opening = tags.some((tag) => relatedOpening(tag, ownOpening))
      ? 2 : Number(tags.some((tag) => familiarOpenings.some((name) => relatedOpening(tag, name))));
    const intent = Number(focus.side === (defense ? "defend" : "attack"));
    const phase = Number(Boolean(focus.phase && puzzle.themes.includes(focus.phase)));
    const length = Math.max(least - puzzle.moves.length, puzzle.moves.length - most, 0);
    const quiet = Number(!!wanted.quiet && isQuiet(puzzle));
    let variety = 0;
    for (const char of seed + puzzle.id) variety = Math.imul(variety ^ char.charCodeAt(0), 16_777_619);
    return [{ puzzle, theme, intent, shared: shared.length, phase, opening, gap, length, quiet, variety: variety >>> 0 }];
  }).sort((a, b) => b.intent - a.intent || b.shared - a.shared || b.phase - a.phase ||
    b.quiet - a.quiet || a.length - b.length || a.gap - b.gap || b.opening - a.opening ||
    b.puzzle.popularity - a.puzzle.popularity || b.variety - a.variety || a.puzzle.id.localeCompare(b.puzzle.id));
}
