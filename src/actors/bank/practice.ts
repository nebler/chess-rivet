import { createHash } from "node:crypto";
import type { RawAccess } from "rivetkit/db";
import { buildGameSheet, type SheetInput } from "../../domain/game-sheet.ts";
import { recallDelay } from "../../domain/recall.ts";
import type { MomentRecord } from "../../domain/types.ts";
import { isTrainableMoment } from "../../puzzles/eligibility.ts";
import { practiceFromSheet } from "../../puzzles/sheet.ts";
import { opportunities, type Chance, type Warm } from "../../progress/evidence.ts";
import { momentFocus, type Focus } from "../../puzzles/match.ts";
import { coachRecalls } from "./recalls.ts";
import { BankStore } from "./store.ts";

export function practicePositions(input: SheetInput & { gameId: string; pgnHash: string; profileId: string }, queueOnly = false) {
  if (!input.scan["ply:0"]) return input.moments;
  // One unreadable PGN must not prevent practice on every other game.
  let sheet;
  try { sheet = buildGameSheet(input); } catch { return []; }
  return sheet ? practiceFromSheet(sheet, input.moments, input, queueOnly) : input.moments;
}

/** Resolve one committed, current game. No assignments or extra searches on read. */
async function source(sql: RawAccess, gameId: string, profileId: string) {
  const store = new BankStore(sql);
  const [game] = await sql.execute(`SELECT g.color, g.pgn_hash, g.pgn FROM games g JOIN reviews r USING(game_id, pgn_hash)
    WHERE g.game_id=? AND r.profile_id=? AND r.review_committed_at IS NOT NULL AND r.game_played_at IS NOT NULL`, gameId, profileId);
  if (!game) return null;
  const pgnHash = String(game.pgn_hash), color = game.color as SheetInput["color"], pgn = String(game.pgn);
  const moments = await store.getMomentsForReview(gameId, pgnHash, profileId);
  const scan = Object.fromEntries(await store.getEvaluations(gameId, pgnHash, profileId, "scan"));
  return { gameId, pgnHash, color, pgn, profileId, moments, scan, revision: pgnHash + ":" + profileId };
}

export async function gamePractice(sql: RawAccess, gameId: string, profileId: string, queueOnly = false) {
  const input = await source(sql, gameId, profileId);
  return input ? practicePositions(input, queueOnly) : [];
}

type Item = Pick<MomentRecord, "momentId" | "revisionId" | "gameId" | "fen" | "drop" | "ply" | "moveNumber" | "playedSan"> & {
  focus: Focus; primary: boolean; counted: boolean; safety: boolean;
};
type Projection = { scanned: boolean; items: Item[]; chances: Chance[]; hanging: number; warm: Warm[] };

async function project(sql: RawAccess, gameId: string, profileId: string): Promise<Projection> {
  const input = await source(sql, gameId, profileId);
  const empty = { scanned: false, items: [], chances: [], hanging: 0, warm: [] };
  if (!input) return empty;
  let sheet;
  try { sheet = input.scan["ply:0"] ? buildGameSheet(input) : null; } catch { return empty; }
  const positions = sheet ? practiceFromSheet(sheet, input.moments, input, true) : input.moments;
  const warm: Warm[] = [];
  const hangs = new Set<number>();
  const chances = sheet ? opportunities(sheet, warm, hangs) : [];
  for (const m of input.moments) if (m.side === "defend" && m.motif?.includes("hangingPiece")) hangs.add(m.ply);
  const items = positions.filter(isTrainableMoment).map(m => {
    const { momentId, revisionId, fen, ply, moveNumber, playedSan } = m;
    const move = sheet?.moves[ply];
    const focus = momentFocus(m.kind, m, "");
    if (hangs.has(ply) && !focus.themes.includes("hangingPiece")) focus.themes = [...focus.themes, "hangingPiece"];
    return { momentId, revisionId, gameId, fen, ply, moveNumber, playedSan, focus,
      primary: sheet?.summary.primary === ply, counted: !sheet || sheet.summary.ranked.includes(ply),
      drop: move?.loss ?? m.drop, safety: m.kind === "missed-threat" || focus.themes.includes("hangingPiece") };
  }).sort((a, b) => b.drop - a.drop || a.ply - b.ply);
  return { scanned: !!sheet, items, chances, hanging: hangs.size, warm };
}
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
  for (const r of await coachRecalls(sql)) {
    if (!r.fen) continue;
    const key = positionKey(r.fen), prev = history.get(key);
    // Drill commits already fold all earlier recalls into their streak.
    if (!prev || r.at > prev.at) history.set(key, nextReview(prev, r.clean, r.at));
  }
  return Object.assign((fen: string) => history.get(positionKey(fen)), { entries: history });
}

// Share in-flight projections across simultaneous page loads. Only changed games
// need a replay. Do this before opening the progress transaction, never inside it.
type Snapshot = Record<string, Projection>;
// Bump only for changes to grades, practice positions or eligibility. Story copy
// and analysis presentation are independent of this per-game projection.
export const PRACTICE_VERSION = "practice-v5";
export interface PracticeCache {
  version: string;
  readCached(key: string): Promise<Snapshot | null>;
  storeCached(key: string, value: Snapshot): Promise<unknown>;
}
const cache = new WeakMap<object, Map<string, Promise<Projection>>>();
/** When a bank last wrote its file, and whether it knows more by now. */
const saves = new WeakMap<object, { at: number; behind: boolean }>();
const SAVE_EVERY_MS = 2000;
export async function practiceIndex(sql: RawAccess, bank: object, playerId: string, profileId: string, disk?: PracticeCache,
  progress?: (checked: number, total: number) => void) {
  const games = await sql.execute(`SELECT g.game_id, g.pgn_hash, g.color, g.opponent, g.played_at, g.result, g.time_class, g.rated, g.provider, g.imported_at, r.profile_fingerprint, r.fence, r.review_committed_at
    FROM games g JOIN reviews r USING(game_id, pgn_hash)
    WHERE r.profile_id=? AND r.review_committed_at IS NOT NULL ORDER BY g.played_at DESC, g.game_id DESC`, profileId);
  // Persist only the immutable positions, never the owner's attempts or the
  // next move. One bounded file per player/profile, replaced atomically.
  const file = "practice-" + createHash("sha256").update(JSON.stringify([playerId, profileId])).digest("hex");
  const cold = !cache.has(bank);
  const saved = disk && cold ? await disk.readCached(file) : null;
  // Bound the first render and each follow-up. Read every cached game even
  // when the budget runs out, so an import never discards older results.
  // Every call walks the whole list, so a long history takes at most about fifty calls.
  let remaining = disk ? (cold ? 3 : Math.max(10, Math.ceil(games.length / 50))) : Infinity;
  let pending = false;
  const known = cache.get(bank) ?? new Map<string, Promise<Projection>>();
  cache.set(bank, known);
  const current: Snapshot = {};
  const save = saves.get(bank) ?? { at: 0, behind: false };
  saves.set(bank, save);
  const unique = new Map<string, Item>();
  const reviewed = [];
  const priority = new Set<string>();
  for (const game of games) {
    const key = JSON.stringify([disk?.version, game.game_id, game.pgn_hash, game.color, profileId,
      game.profile_fingerprint, game.fence, game.review_committed_at]);
    let work = known.get(key);
    const entries = saved?.[key];
    if (!work && Array.isArray(entries?.items) && entries.items.every(item => typeof item?.fen === "string" &&
      typeof item.momentId === "string" && Number.isFinite(item.drop))) {
      work = Promise.resolve(entries);
      known.set(key, work);
    }
    if (!work) {
      if (!remaining) { pending = true; continue; }
      remaining--;
      save.behind = true;
      work = project(sql, String(game.game_id), profileId);
      known.set(key, work);
      void work.catch(() => known.delete(key));
    }
    current[key] = await work;
    const data = current[key];
    reviewed.push({ ...data, gameId: String(game.game_id), at: Number(game.played_at), imported: Number(game.imported_at),
      opponent: String(game.opponent), loss: game.result === "loss", time: game.rated && game.provider === "chesscom" ? String(game.time_class) : null });
    for (const item of data.items) {
      if (item.safety && game.result === "loss" && reviewed.length <= 30) priority.add(item.momentId);
      const board = positionKey(item.fen);
      if (!unique.has(board)) unique.set(board, item);
    }
  }
  for (const key of known.keys()) if (!current[key]) {
    known.delete(key);
    save.behind = true;
  }
  if (saved && Object.keys(saved).length !== games.length) save.behind = true;
  // The file holds every game. While a long history is still being read, write it every two seconds
  // and not after each slice, or 10,000 games would be written a thousand times over.
  if (disk && save.behind && (!pending || Date.now() - save.at >= SAVE_EVERY_MS)) {
    Object.assign(save, { at: Date.now(), behind: false });
    await disk.storeCached(file, current);
  }
  if (pending) progress?.(reviewed.length, games.length);
  // Never publish partial totals or skip an older due review.
  return pending ? null : { reviewed, positions: [...unique.values()].sort((a,b) =>
    Number(priority.has(b.momentId)) - Number(priority.has(a.momentId))) };
}

export type PracticeIndex = NonNullable<Awaited<ReturnType<typeof practiceIndex>>>;
export function readyPositions(positions: Item[], history: Awaited<ReturnType<typeof practiceHistory>>, now: number) {
  return positions.map(item => ({ item, due: reviewAt(history(item.fen)) }))
    .filter(row => row.due <= now)
    .sort((a,b) => (a.due || Infinity) - (b.due || Infinity));
}

export async function practiceQueue(sql: RawAccess, positions: Item[], now: number) {
  const history = await practiceHistory(sql);
  let waiting = 0, learning = 0, fixed = 0;
  let retryAt = Infinity;
  for (const position of positions) {
    const state = history(position.fen);
    if (isFixed(state)) { fixed++; continue; }
    if (state?.solved) learning++;
    else waiting++;
    if (!state) continue;
    const at = reviewAt(state);
    if (at > now) retryAt = Math.min(retryAt, at);
  }
  const nextMomentId = readyPositions(positions, history, now)[0]?.item.momentId ?? null;
  return { waiting, learning, fixed, nextMomentId, ...(Number.isFinite(retryAt) && { retryAt }) };
}

