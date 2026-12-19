import { createHash } from "node:crypto";
import type { RawAccess } from "rivetkit/db";
import { buildGameSheet, type SheetInput } from "../../domain/game-sheet.ts";
import { recallDelay } from "../../domain/recall.ts";
import type { MomentRecord } from "../../domain/types.ts";
import { isTrainableMoment } from "../../puzzles/eligibility.ts";
import { practiceFromSheet } from "../../puzzles/sheet.ts";
import { BankStore } from "./store.ts";

export function practicePositions(input: SheetInput & { gameId: string; pgnHash: string; profileId: string }, queueOnly = false) {
  if (!input.scan["ply:0"]) return input.moments;
  // One unreadable PGN must not prevent practice on every other game.
  let sheet;
  try { sheet = buildGameSheet(input); } catch { return []; }
  return sheet ? practiceFromSheet(sheet, input.moments, input, queueOnly) : input.moments;
}

/** Resolve one committed, current game. No assignments or extra searches on read. */
export async function gamePractice(sql: RawAccess, gameId: string, profileId: string, queueOnly = false) {
  const store = new BankStore(sql);
  const [game] = await sql.execute(`SELECT g.color, g.pgn_hash, g.pgn FROM games g JOIN reviews r USING(game_id, pgn_hash)
    WHERE g.game_id=? AND r.profile_id=? AND r.review_committed_at IS NOT NULL AND r.game_played_at IS NOT NULL`, gameId, profileId);
  if (!game) return [];
  const pgnHash = String(game.pgn_hash), color = game.color as SheetInput["color"], pgn = String(game.pgn);
  const moments = await store.getMomentsForReview(gameId, pgnHash, profileId);
  const scan = Object.fromEntries(await store.getEvaluations(gameId, pgnHash, profileId, "scan"));
  return practicePositions({ gameId, pgnHash, color, pgn, profileId, moments, scan, revision: pgnHash + ":" + profileId }, queueOnly);
}

type Item = Pick<MomentRecord, "momentId" | "fen" | "drop">;
type Status = { at: number; streak: number; solved: boolean };
export const positionKey = (fen: string) => fen.split(" ").slice(0, 4).join(" ");

// First solve, then three successful recalls. A miss or hint resets the sequence.
const intervals = [recallDelay.missed, recallDelay.missed, recallDelay.repeat, recallDelay.fresh];
export const isFixed = (state?: Status) => !!state && state.streak >= intervals.length;
export function reviewAt(state?: Status) {
  return state ? state.at + (intervals[state.streak] ?? Infinity) : 0;
}
export function nextReview(state: Status | undefined, clean: boolean, at: number): Status {
  if (!clean) return { at, streak: 0, solved: state?.solved ?? false };
  if (state?.streak && at < reviewAt(state)) return state;
  return { at, streak: (state?.streak ?? 0) + 1, solved: true };
}

// Modern receipts record clean directly. Older ones record each part of the answer.
export const cleanAttempt = `json_extract(a.receipt,'$.status')='graded'
      AND coalesce(json_extract(a.receipt,'$.clean'), json_extract(a.receipt,'$.movePassed')=1
        AND coalesce(json_extract(a.receipt,'$.squarePassed'),1)=1 AND NOT coalesce(json_extract(a.payload,'$[3]'),0))`;

/** Older drill rows never advanced streak. Recover the most recent receipt even
 * after pruning its assignment, but only when the commit time identifies it uniquely. */
export async function practiceHistory(sql: RawAccess) {
  const rows = await sql.execute(`SELECT coalesce(m.fen, e.fen) AS fen, d.streak, d.due_at, d.solved,
    d.streak=0 AND EXISTS (SELECT 1 FROM drill_attempts a LEFT JOIN drill_assignments x ON x.id=a.assignment_id
      WHERE a.committed_at=d.due_at AND ${cleanAttempt}
      AND ((x.moment_id=d.moment_id AND x.revision_id=d.revision_id) OR
        (x.id IS NULL AND (SELECT count(*) FROM drills WHERE generation>0 AND due_at=d.due_at)=1
          AND (SELECT count(*) FROM drill_attempts WHERE committed_at=d.due_at)=1))
    ) AS clean
    FROM drills d
    LEFT JOIN moments m USING (moment_id, revision_id)
    JOIN games g ON g.game_id=coalesce(m.game_id, substr(d.moment_id, 1, instr(d.moment_id, ':ply:')-1))
      AND (g.pgn_hash=m.pgn_hash OR (m.game_id IS NULL AND instr(d.revision_id, g.pgn_hash || ':')=1))
    LEFT JOIN evaluations e ON m.game_id IS NULL AND e.game_id=g.game_id AND e.pgn_hash=g.pgn_hash
      AND e.profile_id=substr(d.revision_id, length(g.pgn_hash)+2)
      AND e.step_key=substr(d.moment_id, length(g.game_id)+2)
    WHERE d.generation>0 ORDER BY d.due_at DESC, d.rowid DESC`);
  const history = new Map<string, Status>();
  for (const row of rows) {
    if (!row.fen) continue;
    const key = positionKey(String(row.fen));
    const streak = Number(row.streak) || Number(row.clean);
    const solved = Boolean(row.solved || streak);
    const latest = history.get(key);
    if (!latest) history.set(key, { at: Number(row.due_at), streak, solved });
    else if (solved) latest.solved = true;
  }
  return (fen: string) => history.get(positionKey(fen));
}

// Share in-flight projections across simultaneous page loads. Only changed games
// need a replay. Do this before opening the progress transaction, never inside it.
type Snapshot = Record<string, Item[]>;
// Bump only for changes to grades, practice positions or eligibility. Story copy
// and analysis presentation are independent of this per-game projection.
export const PRACTICE_VERSION = "practice-v1";
export interface PracticeCache {
  version: string;
  readCached(key: string): Promise<Snapshot | null>;
  storeCached(key: string, value: Snapshot): Promise<unknown>;
}
const cache = new WeakMap<object, Map<string, Promise<Item[]>>>();
export async function practiceIndex(sql: RawAccess, bank: object, playerId: string, profileId: string, disk?: PracticeCache) {
  const games = await sql.execute(`SELECT g.game_id, g.pgn_hash, g.color, r.profile_fingerprint, r.fence, r.review_committed_at
    FROM games g JOIN reviews r USING(game_id, pgn_hash)
    WHERE r.profile_id=? AND r.review_committed_at IS NOT NULL ORDER BY g.played_at DESC, g.game_id DESC`, profileId);
  // Persist only the immutable positions, never the owner's attempts or the
  // next move. One bounded file per player/profile, replaced atomically.
  const file = "practice-" + createHash("sha256").update(JSON.stringify([playerId, profileId])).digest("hex");
  const cold = !cache.has(bank);
  const saved = disk && cold ? await disk.readCached(file) : null;
  // Bound the first render and each follow-up. Read every cached game even
  // when the budget runs out, so an import never discards older results.
  let remaining = disk ? (cold ? 3 : 10) : Infinity;
  let pending = false;
  const known = cache.get(bank) ?? new Map<string, Promise<Item[]>>();
  cache.set(bank, known);
  const current: Snapshot = {};
  let changed = false;
  const unique = new Map<string, Item>();
  for (const game of games) {
    const key = JSON.stringify([disk?.version, game.game_id, game.pgn_hash, game.color, profileId,
      game.profile_fingerprint, game.fence, game.review_committed_at]);
    let work = known.get(key);
    const entries = saved?.[key];
    if (!work && Array.isArray(entries) && entries.every(item => typeof item?.fen === "string" &&
      typeof item.momentId === "string" && Number.isFinite(item.drop))) {
      work = Promise.resolve(entries);
      known.set(key, work);
    }
    if (!work) {
      if (!remaining) { pending = true; continue; }
      remaining--;
      changed = true;
      work = gamePractice(sql, String(game.game_id), profileId, true).then(positions =>
        positions.filter(isTrainableMoment).map(({ momentId, fen, drop }) => ({ momentId, fen, drop }))
          .sort((a, b) => b.drop - a.drop || a.momentId.localeCompare(b.momentId)));
      known.set(key, work);
      void work.catch(() => known.delete(key));
    }
    current[key] = await work;
    for (const item of current[key]) {
      const board = positionKey(item.fen);
      if (!unique.has(board)) unique.set(board, item);
    }
  }
  for (const key of known.keys()) if (!current[key]) {
    known.delete(key);
    changed = true;
  }
  if (disk && (changed || saved && Object.keys(saved).length !== games.length)) await disk.storeCached(file, current);
  // Never publish partial totals or skip an older due review.
  return pending ? null : [...unique.values()];
}

export async function practiceQueue(sql: RawAccess, positions: Item[], now: number) {
  const history = await practiceHistory(sql);
  let waiting = 0, learning = 0, fixed = 0;
  let next: string | null = null, retry: string | null = null, oldest = Infinity, retryAt = Infinity;
  for (const position of positions) {
    const state = history(position.fen);
    if (isFixed(state)) { fixed++; continue; }
    if (state?.solved) learning++;
    else waiting++;
    if (!state) { next ??= position.momentId; continue; }
    const at = reviewAt(state);
    if (at > now) retryAt = Math.min(retryAt, at);
    else if (at < oldest) { oldest = at; retry = position.momentId; }
  }
  return { waiting, learning, fixed, nextMomentId: retry ?? next, ...(Number.isFinite(retryAt) && { retryAt }) };
}

