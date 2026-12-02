import type { MomentKind, MomentRuleTags } from "../domain/types.ts";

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

export type ThemeResults = ReadonlyMap<string, { attempts: number; clean: number }>;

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

export function targetRating(theme: string, results: ThemeResults) {
  const result = results.get(theme);
  if (!result) return 950;
  // Three prior solves out of five damp swings when a theme has little history.
  const rate = (result.clean + 3) / (result.attempts + 5);
  const adjustment = (rate - 0.6) * (rate >= 0.6 ? 1_800 : 950);
  return Math.round((950 + adjustment) / 25) * 25;
}

function openingWords(name: string) {
  return name.toLowerCase().replace(/\bdefence\b/g, "defense")
    .replace(/['’]/g, "").split(/[^a-z0-9]+/).filter(Boolean).join(" ");
}

function relatedOpening(a: string, b: string) {
  const left = a;
  const right = b;
  return Boolean(left && right && (left === right || left.startsWith(right + " ") || right.startsWith(left + " ")));
}

export function rankPuzzles(
  catalog: readonly CatalogPuzzle[], focus: Focus, results: ThemeResults,
  openings: readonly string[], seed: string,
) {
  const ownOpening = openingWords(focus.opening ?? "");
  const familiarOpenings = openings.map(openingWords);
  return catalog.flatMap((puzzle) => {
    const shared = focus.themes.filter((theme) => theme !== "defensiveMove" && puzzle.themes.includes(theme));
    const defense = puzzle.themes.includes("defensiveMove");
    const theme = shared[0] ?? (defense ? "defensiveMove" : puzzle.themes[0] ?? "advantage");
    const gap = Math.abs(puzzle.rating - targetRating(theme, results));
    if (gap > 300) return [];
    const tags = puzzle.openings.map(openingWords);
    const opening = tags.some((tag) => relatedOpening(tag, ownOpening))
      ? 2 : Number(tags.some((tag) => familiarOpenings.some((name) => relatedOpening(tag, name))));
    const intent = Number(focus.side === (defense ? "defend" : "attack"));
    const phase = Number(Boolean(focus.phase && puzzle.themes.includes(focus.phase)));
    let variety = 0;
    for (const char of seed + puzzle.id) variety = Math.imul(variety ^ char.charCodeAt(0), 16_777_619);
    return [{ puzzle, theme, intent, shared: shared.length, phase, opening, gap, variety: variety >>> 0 }];
  }).sort((a, b) => b.intent - a.intent || b.shared - a.shared || b.phase - a.phase ||
    a.puzzle.moves.length - b.puzzle.moves.length || a.gap - b.gap || b.opening - a.opening ||
    b.puzzle.popularity - a.puzzle.popularity || b.variety - a.variety || a.puzzle.id.localeCompare(b.puzzle.id));
}
