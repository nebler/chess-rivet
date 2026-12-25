import type { RawAccess } from "rivetkit/db";
import { levelOf, type Level } from "../domain/level.ts";
import { playerRating } from "../progress/rating.ts";

/**
 * How hard practice is, for everything in it: one number, in the rating points of Lichess puzzles. A player
 * solves about half of the puzzles rated like their skill. The rating only says where to start. Every scored
 * answer moves it from there, fast at first, because a low blitz rating can hide a good eye.
 */
export interface Skill { readonly points: number; readonly level: Level }

export interface Scored { readonly at: number; readonly rating: number; readonly clean: boolean; readonly weight: number }

type Sql = Pick<RawAccess, "execute">;

/** Before the first rated game. */
const UNKNOWN = 500;
const LEAST = 600, MOST = 2600;
/** Older answers say little about today. */
const RESULTS = 60, DAYS = 90;

/** With a few seconds a move, a puzzle is about this much harder than without a clock. */
const CLOCK = 250;

/** A careful guess: rising after a good first day feels better than falling after a bad one. */
export const startOf = (rating: number | null | undefined) => 700 + 0.7 * (rating || UNKNOWN);
const ratingOf = (points: number) => (points - startOf(1)) / 0.7 + 1;
/** The chance to solve a puzzle. */
export const chance = (points: number, rating: number) => 1 / (1 + 10 ** ((rating - points) / 400));

/** The skill after these answers, oldest first. A few surprises in a row move it by hundreds of points. */
export function skillAfter(start: number, results: readonly Scored[]): number {
  let points = start, seen = 0;
  for (const { rating, clean, weight } of results) {
    points += (36 + 150 / (1 + seen / 5)) * weight * (Number(clean) - chance(points, rating));
    points = Math.max(LEAST, Math.min(MOST, points));
    seen += weight;
  }
  return Math.round(points);
}

/** The rating of a daily puzzle: about three in four are solved at the first try. */
export const dailyRating = (points: number) => Math.max(400, points - 180);
/** A Blitz round goes from the first of these to the second, with about seven of ten solved. */
export const blitzRatings = (points: number): [number, number] => {
  const last = Math.max(700, points - CLOCK + 50);
  return [Math.max(400, last - 400), last];
};

export async function migrateSkill(sql: Sql) {
  await sql.execute(`CREATE TABLE IF NOT EXISTS blitz_answers (
    id TEXT PRIMARY KEY, puzzle_id TEXT NOT NULL, rating INTEGER NOT NULL, clean INTEGER NOT NULL, at INTEGER NOT NULL
  )`);
}

/** The answers of one Blitz round to Lichess puzzles, as the browser sends them. */
export interface BlitzAnswers { readonly round: string; readonly answers: readonly { readonly puzzleId: string; readonly clean: boolean }[] }
export function validBlitz(body: unknown): body is BlitzAnswers {
  const { round, answers } = (body ?? {}) as Partial<BlitzAnswers>;
  return typeof round === "string" && /^[\w-]{1,64}$/.test(round) && Array.isArray(answers) && answers.length > 0 && answers.length <= 20 &&
    answers.every(a => typeof a?.puzzleId === "string" && /^\w{1,16}$/.test(a.puzzleId) && typeof a.clean === "boolean");
}

export async function readSkill(sql: RawAccess, now = Date.now()): Promise<Skill> {
  const start = startOf(await playerRating(sql)), since = now - DAYS * 86_400_000;
  // A position from your own games is as hard as you were good on that day, a little less without the clock.
  // Only a position never missed counts as solved: after a miss the player has seen the answer. A first
  // solve sets the streak to 2 (1 in older rows) and each later one adds one, so it stays ahead of the number of tries.
  const rows = await sql.execute(`SELECT * FROM (
    SELECT at, rating + ${CLOCK} AS rating, clean, 1.0 AS weight FROM blitz_answers
    UNION ALL
    SELECT a.committed_at, json_extract(i.position, '$.rating'), i.clean, 1.0
      FROM puzzle_daily_items i JOIN drill_attempts a ON a.assignment_id=i.assignment_id
        AND json_extract(a.receipt, '$.status')='puzzle-complete'
      WHERE i.source='lichess' AND i.clean IS NOT NULL AND json_extract(i.position, '$.rating') IS NOT NULL
    UNION ALL
    SELECT d.due_at, CASE WHEN g.my_rating > 0 THEN 700 + 0.7 * g.my_rating ELSE ? END - 100, d.streak>d.generation-(d.generation=1), 0.5
      FROM drills d JOIN games g ON g.game_id=substr(d.moment_id, 1, instr(d.moment_id, ':ply:')-1)
      WHERE d.generation>0
  ) WHERE at>=? ORDER BY at DESC LIMIT ?`, start, since, RESULTS);
  const points = skillAfter(start, rows.reverse().map(row => ({
    at: Number(row.at), rating: Number(row.rating), clean: Boolean(row.clean), weight: Number(row.weight) })));
  return { points, level: levelOf(ratingOf(points)) };
}
