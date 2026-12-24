import { randomUUID } from "node:crypto";
import type { RawAccess } from "rivetkit/db";
import type { LineStep } from "../domain/types.ts";
import type { Catalog } from "./catalog.ts";
import { positionKey, preparePuzzle } from "./catalog.ts";
import type { Focus, ThemeResults } from "./match.ts";
import { rankPuzzles, targetRating } from "./match.ts";
import type { CatalogAssignment, Hints } from "./types.ts";

type Sql = Pick<RawAccess, "execute">;

export type OwnEntry = { source: "own"; momentId: string; revisionId: string; fen: string; focus: Focus };
export type CatalogEntry = {
  source: "lichess"; puzzleId: string; theme: string; defense: boolean;
  fen: string; trigger: LineStep; line: LineStep[];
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
function matching(catalog: Pool, focus: Focus, results: ThemeResults) {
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
      const targets = theme === "*" ? [950, ...[...results.keys()].map(t => targetRating(t, results))]
        : [targetRating(theme, results)];
      const low = Math.floor((Math.min(...targets) - 300) / 100);
      const high = Math.floor((Math.max(...targets) + 300) / 100);
      for (let bucket = low; bucket <= high; bucket++) {
        for (const row of index.get(side + ":" + theme + ":" + bucket) ?? []) pool.add(row);
      }
    }
  }
  return [...pool];
}

function* candidates(catalog: Pool, source: Focus, results: ThemeResults, openings: readonly string[], seed: string, unavailable: Set<string>) {
  for (const broad of [false, true]) {
    const pool = broad ? catalog : matching(catalog, source, results);
    yield* rankPuzzles(pool.filter(p => !unavailable.has(p.id)), source, results, openings, seed);
  }
}

export function buildDailySet(
  catalog: Catalog["puzzles"], own: OwnEntry[], focus: Focus[], results: ThemeResults,
  openings: readonly string[], seed: string, usedIds: Set<string>, usedPositions: Set<string>,
): DailyEntry[] {
  if (own.length >= 8 || !catalog.length) return own.slice(0, 8);
  const sources = [...own.map((item) => item.focus), ...focus].slice(0, 4);
  if (!sources.length) sources.push({ themes: ["advantage", "hangingPiece", "mateIn1"], side: null });
  const unavailable = new Set(usedIds);
  const ranked = sources.map(source => candidates(catalog, source, results, openings, seed, unavailable));
  const seen = new Set(usedPositions);
  for (const item of own) seen.add(positionKey(item.fen));
  const selected: DailyEntry[] = [];
  for (let index = 0; index < 6; index++) {
    if (own[index]) selected.push(own[index]!);
    if (index >= 8 - own.length) continue;
    const list = ranked[index % ranked.length]!;
    for (let next = list.next(); !next.done; next = list.next()) {
      const { puzzle, theme } = next.value;
      if (unavailable.has(puzzle.id)) continue;
      unavailable.add(puzzle.id);
      try {
        const prepared = preparePuzzle(puzzle);
        const key = positionKey(prepared.fen);
        if (seen.has(key)) continue;
        seen.add(key);
        selected.push({ ...prepared, source: "lichess", puzzleId: puzzle.id,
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
  focus: Focus[], openings: string[], offset: number,
) {
  const prior = await sql.execute(`SELECT puzzle_id, position_key FROM puzzle_daily_items
    WHERE profile_id=? AND (source='lichess' OR day=?)`, profileId, day);
  const history = await sql.execute(`SELECT theme, COUNT(*) AS attempts, SUM(clean) AS clean FROM (
    SELECT r.theme, r.clean, ROW_NUMBER() OVER (
      PARTITION BY r.theme ORDER BY r.committed_at DESC, r.attempt_id DESC
    ) AS rank
    FROM puzzle_results r JOIN drill_attempts a ON a.id=r.attempt_id
    JOIN puzzle_daily_items i ON i.assignment_id=a.assignment_id AND i.profile_id=r.profile_id
    WHERE r.profile_id=? AND i.source='lichess' AND i.clean IS NOT NULL AND r.committed_at>=?
  ) WHERE rank <= 30 GROUP BY theme`, profileId, Date.parse(day) - 90 * 86_400_000);
  const results: ThemeResults = new Map(history.map((row) =>
    [String(row.theme), { attempts: Number(row.attempts), clean: Number(row.clean) }]));
  const plan = buildDailySet(catalog.puzzles, own, focus, results, openings, day,
    new Set(prior.flatMap((row) => row.puzzle_id ? [String(row.puzzle_id)] : [])),
    new Set(prior.map((row) => String(row.position_key))));
  for (const [index, item] of plan.entries()) {
    const id = randomUUID();
    await sql.execute(`INSERT INTO puzzle_daily_items
      (id, profile_id, day, ordinal, source, puzzle_id, position_key, position, assignment_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, id, profileId, day, offset + index, item.source,
      item.source === "lichess" ? item.puzzleId : null, positionKey(item.fen), JSON.stringify(item),
      item.source === "lichess" ? id : null);
  }
  await sql.execute(`INSERT INTO puzzle_days (profile_id, day, catalog) VALUES (?, ?, ?)
    ON CONFLICT (profile_id, day) DO UPDATE SET catalog=excluded.catalog`, profileId, day, catalog.status);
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
    id, source: "lichess", kind: entry.defense ? "defend" : "attack", step: cursor, hinted,
    fen: lastMove.fen, lastMove, hints: lineHints(answer, threat),
  };
}
