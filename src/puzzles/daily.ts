import { randomUUID } from "node:crypto";
import type { RawAccess } from "rivetkit/db";
import type { Level } from "../domain/level.ts";
import type { LineStep } from "../domain/types.ts";
import type { Catalog } from "./catalog.ts";
import { hardest, positionKey, preparePuzzle } from "./catalog.ts";
import type { Focus, Wanted } from "./match.ts";
import { forLevel, rankPuzzles } from "./match.ts";
import { dailyRating, migrateSkill, startOf, type Skill } from "./skill.ts";
import type { CatalogAssignment, Hints } from "./types.ts";

type Sql = Pick<RawAccess, "execute">;

export type OwnEntry = { source: "own"; momentId: string; revisionId: string; fen: string; focus: Focus };
export type CatalogEntry = {
  source: "lichess"; puzzleId: string; theme: string; defense: boolean;
  fen: string; trigger: LineStep; line: LineStep[];
  /** Missing in days made before results moved the difficulty. */
  rating?: number;
  level?: Level;
  /** The opening line it comes from, when it was chosen for that. */
  opening?: string;
};
export type DailyEntry = OwnEntry | CatalogEntry;

export async function migratePuzzles(sql: Sql) {
  await sql.execute(`CREATE TABLE IF NOT EXISTS puzzle_days (
    profile_id TEXT NOT NULL, day TEXT NOT NULL, catalog TEXT NOT NULL, PRIMARY KEY (profile_id, day)
  )`);
  await sql.execute(`CREATE TABLE IF NOT EXISTS puzzle_daily_items (
    id TEXT PRIMARY KEY, profile_id TEXT NOT NULL, day TEXT NOT NULL, ordinal INTEGER NOT NULL,
    source TEXT NOT NULL, puzzle_id TEXT, position_key TEXT NOT NULL, position TEXT NOT NULL,
    assignment_id TEXT UNIQUE, cursor INTEGER NOT NULL DEFAULT 0, hinted INTEGER NOT NULL DEFAULT 0,
    clean INTEGER, retired INTEGER NOT NULL DEFAULT 0, UNIQUE (profile_id, day, ordinal)
  )`);
  await sql.execute(`CREATE INDEX IF NOT EXISTS puzzle_daily_exposure
    ON puzzle_daily_items (profile_id, source, puzzle_id)`);
  await sql.execute(`CREATE TABLE IF NOT EXISTS puzzle_results (
    attempt_id TEXT NOT NULL, theme TEXT NOT NULL, clean INTEGER NOT NULL, committed_at INTEGER NOT NULL,
    profile_id TEXT NOT NULL, PRIMARY KEY (attempt_id, theme)
  )`);
  await sql.execute(`CREATE INDEX IF NOT EXISTS puzzle_results_recent
    ON puzzle_results (profile_id, theme, committed_at DESC)`);
  await migrateSkill(sql);
}

export async function recordResult(
  sql: Sql, attemptId: string, themes: readonly string[], clean: boolean, at: number, profileId: string,
) {
  for (const theme of new Set(themes)) {
    await sql.execute(`INSERT INTO puzzle_results (attempt_id, theme, clean, committed_at, profile_id)
      VALUES (?, ?, ?, ?, ?)`, attemptId, theme, Number(clean), at, profileId);
  }
}

// Rank the strongest possible tier first. Every matching-intent puzzle
// sharing a theme outranks every other row, irrespective of its opening.
// Fall back lazily if the tier runs out (including malformed/seen boards).
type Pool = Catalog["puzzles"];
const pools = new WeakMap<Pool, Map<string, Pool>>();
function matching(catalog: Pool, focus: Focus, { rating }: Wanted) {
  let index = pools.get(catalog);
  if (!index) {
    index = new Map();
    for (const row of catalog) {
      const side = row.themes.includes("defensiveMove") ? "defend" : "attack";
      for (const theme of [...row.themes, "*"]) {
        const key = side + ":" + theme + ":" + Math.floor(row.rating / 100);
        if (!index.has(key)) index.set(key, []);
        index.get(key)!.push(row);
      }
    }
    pools.set(catalog, index);
  }
  const themes = focus.themes.filter(t => t !== "defensiveMove");
  const pool = new Set<Pool[number]>();
  for (const side of focus.side ? [focus.side] : ["attack", "defend"]) {
    for (const theme of themes.length ? themes : ["*"]) {
      const low = Math.floor((rating - 300) / 100), high = Math.floor((rating + 300) / 100);
      for (let bucket = low; bucket <= high; bucket++) {
        for (const row of index.get(side + ":" + theme + ":" + bucket) ?? []) pool.add(row);
      }
    }
  }
  return [...pool];
}

function* candidates(catalog: Pool, source: Focus, wanted: Wanted, openings: readonly string[], seed: string, unavailable: Set<string>) {
  for (const broad of [false, true]) {
    const pool = broad ? catalog : matching(catalog, source, wanted);
    yield* rankPuzzles(pool.filter(p => !unavailable.has(p.id)), source, wanted, openings, seed);
  }
}

/** How much a puzzle is easier or harder than the player's usual one, from the first of the day to the last. */
export const RISE = 150;

export function buildDailySet(
  catalog: Catalog["puzzles"], own: OwnEntry[], focus: Focus[], { points, level }: Skill,
  openings: readonly string[], seed: string, usedIds: Set<string>, usedPositions: Set<string>,
): DailyEntry[] {
  if (own.length >= 8 || !catalog.length) return own.slice(0, 8);
  const sources = [...own.map((item) => item.focus), ...focus].slice(0, 4);
  if (!sources.length) sources.push({ themes: ["advantage", "hangingPiece", "mateIn1"], side: null });
  const unavailable = new Set(usedIds);
  const seen = new Set(usedPositions);
  for (const item of own) seen.add(positionKey(item.fen));
  const selected: DailyEntry[] = [];
  for (let index = 0; index < 6; index++) {
    if (own[index]) selected.push(own[index]!);
    if (index >= 8 - own.length) continue;
    const last = Math.min(6, 8 - own.length) - 1, rise = last ? RISE * (2 * index / last - 1) : 0;
    const wanted = { rating: Math.min(dailyRating(points), hardest(catalog)) + rise, level, quiet: level === 3 ? index % 2 === 1 : level === 2 && index % 3 === 2 };
    const list = candidates(catalog, forLevel(sources[index % sources.length]!, level), wanted, openings, seed, unavailable);
    for (let next = list.next(); !next.done; next = list.next()) {
      const { puzzle, theme } = next.value;
      if (unavailable.has(puzzle.id)) continue;
      unavailable.add(puzzle.id);
      try {
        const prepared = preparePuzzle(puzzle);
        const key = positionKey(prepared.fen);
        if (seen.has(key)) continue;
        seen.add(key);
        selected.push({ ...prepared, source: "lichess", puzzleId: puzzle.id, rating: puzzle.rating, level,
          defense: puzzle.themes.includes("defensiveMove"), theme });
        break;
      } catch {
        // A malformed source row does not block the rest of the set.
      }
    }
  }
  return [...selected, ...own.slice(6, 8)];
}

export async function saveDailySet(
  sql: Sql, profileId: string, day: string, catalog: Catalog, own: OwnEntry[],
  focus: Focus[], openings: string[], offset: number, skill: Skill = { points: startOf(null), level: 0 },
) {
  const prior = await sql.execute(`SELECT puzzle_id, position_key FROM puzzle_daily_items
    WHERE profile_id=? AND (source='lichess' OR day=?)`, profileId, day);
  const plan = buildDailySet(catalog.puzzles, own, focus, skill, openings, day,
    new Set(prior.flatMap((row) => row.puzzle_id ? [String(row.puzzle_id)] : [])),
    new Set(prior.map((row) => String(row.position_key))));
  await saveItems(sql, profileId, day, plan, offset);
  await sql.execute(`INSERT INTO puzzle_days (profile_id, day, catalog) VALUES (?, ?, ?)
    ON CONFLICT (profile_id, day) DO UPDATE SET catalog=excluded.catalog`, profileId, day, catalog.status);
}

export async function saveItems(sql: Sql, profileId: string, day: string, plan: readonly DailyEntry[], offset = 0) {
  for (const [index, item] of plan.entries()) {
    const id = randomUUID();
    await sql.execute(`INSERT INTO puzzle_daily_items
      (id, profile_id, day, ordinal, source, puzzle_id, position_key, position, assignment_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, id, profileId, day, offset + index, item.source,
      item.source === "lichess" ? item.puzzleId : null, positionKey(item.fen), JSON.stringify(item),
      item.source === "lichess" ? id : null);
  }
}

export function lineHints(answer: LineStep | undefined, threat: string, threatenedSquare?: string): Hints {
  return { threat, square: threatenedSquare ?? answer?.from ?? null, answer: answer?.san ?? null };
}

export function catalogAssignment(id: string, entry: CatalogEntry, cursor: number, hinted: boolean): CatalogAssignment {
  const lastMove = entry.line[cursor - 1] ?? entry.trigger;
  const answer = entry.line[cursor]!;
  const threat = entry.defense ? "Look at the opponent’s checks and captures. Which move keeps you safe?"
    : answer.san.endsWith("#") ? "You can finish with checkmate this turn."
    : answer.san.includes("+") ? "Start by looking for a forcing check."
    : answer.san.includes("x") ? "Look for a capture that changes the position."
    : "Look for a move that creates a threat the opponent has to answer.";
  return {
    id, source: "lichess", ...(entry.opening && { opening: entry.opening }), ...(entry.level !== undefined && { level: entry.level }), kind: entry.defense ? "defend" : "attack", step: cursor, hinted,
    fen: lastMove.fen, lastMove, hints: lineHints(answer, threat),
  };
}
