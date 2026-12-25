import { createHash } from "node:crypto";
import { Chess } from "chess.js";
import type { RawAccess } from "rivetkit/db";
import { buildGameSheet, type SheetInput } from "../../domain/game-sheet.ts";
import type { Level } from "../../domain/level.ts";
import { recallDelay } from "../../domain/recall.ts";
import type { MomentRecord } from "../../domain/types.ts";
import { hasPoint, isPlain, isTrainableMoment, teaches } from "../../puzzles/eligibility.ts";
import { readSkill } from "../../puzzles/skill.ts";
import { explain } from "../../web/review/why.ts";
import { practiceFromSheet } from "../../puzzles/sheet.ts";
import { opportunities, type Chance } from "../../progress/evidence.ts";
import { momentFocus, type Focus } from "../../puzzles/match.ts";
import { coachRecalls } from "./recalls.ts";
import { BankStore } from "./store.ts";

export function practicePositions(input: SheetInput & { gameId: string; pgnHash: string; profileId: string }) {
  if (!input.scan["ply:0"]) return input.moments;
  // One unreadable PGN must not prevent practice on every other game.
  let sheet;
  try { sheet = buildGameSheet(input); } catch { return []; }
  return sheet ? practiceFromSheet(sheet, input.moments, input) : input.moments;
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

export async function gamePractice(sql: RawAccess, gameId: string, profileId: string) {
  const input = await source(sql, gameId, profileId);
  return input ? practicePositions(input) : [];
}

type Item = Pick<MomentRecord, "momentId" | "revisionId" | "gameId" | "fen" | "drop" | "ply" | "moveNumber" | "playedSan"> & {
  focus: Focus; primary: boolean; counted: boolean;
  /** The board can show why the move was wrong. */
  clear: boolean;
  /** Not even the review has a reason for it: a beginner could not have seen it, so it is no exercise. */
  hard: boolean;
  /** Over after one look: a piece that could simply be taken. A strong player has seen it as soon as the board is up. */
  plain: boolean;
  /** It mattered, though the board has no simple reason for it. Two lines played out teach a strong player something. */
  deep: boolean;
};
type Projection = { scanned: boolean; items: Item[]; chances: Chance[]; hanging: number };

/** The review and the practice queue have to agree on which mistakes teach something. */
function isHard({ fen, playedSan, bestSan, evidence }: MomentRecord) {
  try {
    const move = new Chess(fen).move(playedSan), color = move.color === "w" ? "white" : "black";
    const [best, reply] = [evidence.bestLine, evidence.punishLine];
    const said = explain({ color, san: playedSan, fenBefore: fen, fenAfter: move.after, note: "mistake",
      best: best[0] && bestSan ? best[0] : null, bestLine: best.map(step => step.san), reply: reply[0] ?? null, replyLine: reply.map(step => step.san) }, color);
    return !said || !!said.hard;
  } catch { return false; }
}

async function project(sql: RawAccess, gameId: string, profileId: string): Promise<Projection> {
  const input = await source(sql, gameId, profileId);
  const empty = { scanned: false, items: [], chances: [], hanging: 0 };
  if (!input) return empty;
  let sheet;
  try { sheet = input.scan["ply:0"] ? buildGameSheet(input) : null; } catch { return empty; }
  const positions = sheet ? practiceFromSheet(sheet, input.moments, input) : input.moments;
  const hangs = new Set<number>();
  const chances = sheet ? opportunities(sheet, hangs) : [];
  for (const m of input.moments) if (m.side === "defend" && m.motif?.includes("hangingPiece")) hangs.add(m.ply);
  const items = positions.filter(isTrainableMoment).map(m => {
    const { momentId, revisionId, fen, ply, moveNumber, playedSan } = m;
    const move = sheet?.moves[ply];
    const focus = momentFocus(m.kind, m, ""), hard = isHard(m);
    if (hangs.has(ply) && !focus.themes.includes("hangingPiece")) focus.themes = [...focus.themes, "hangingPiece"];
    return { momentId, revisionId, gameId, fen, ply, moveNumber, playedSan, focus,
      primary: sheet?.summary.primary === ply, counted: !sheet || sheet.summary.ranked.includes(ply), clear: !hard && hasPoint(m), hard, plain: !hard && isPlain(m),
      deep: hard && teaches(hard, m.beforeWin, m.drop, 3),
      drop: move?.loss ?? m.drop };
  }).sort((a, b) => b.drop - a.drop || a.ply - b.ply);
  return { scanned: !!sheet, items, chances, hanging: hangs.size };
}
export type Status = { at: number; streak: number; solved: boolean };
export const positionKey = (fen: string) => fen.split(" ").slice(0, 4).join(" ");

// A miss or a hint brings the board back the next day. A solve after that rests three days, the next one a week,
// and the third keeps it away. Solved at first sight it goes straight to the check after a week. Step 1 is only found in older rows, which still get their check a day later.
const intervals = [recallDelay.missed, recallDelay.missed, recallDelay.repeat, recallDelay.fresh];
export const isFixed = (state?: Status) => !!state && state.streak >= intervals.length;
export function reviewAt(state?: Status) {
  return state ? state.at + (intervals[state.streak] ?? Infinity) : 0;
}
const HOUR = 3_600_000;
/** "Tomorrow" is a day, not 24 hours: a miss from nine in the evening is there at breakfast, but never
 * twice in one sitting. The bank runs where the player lives, so its own calendar decides. */
export function isReady(state: Status | undefined, now: number) {
  const due = reviewAt(state);
  if (!state || due <= now) return true;
  if (due === Infinity) return false;
  return now >= Math.max(new Date(due).setHours(0, 0, 0, 0), state.at + 6 * HOUR);
}
export function nextReview(state: Status | undefined, clean: boolean, at: number): Status {
  if (!clean) return { at, streak: 0, solved: state?.solved ?? false };
  if (state?.streak && !isReady(state, at)) return state;
  // Asking again soon after a solve took the time that new mistakes need: four of five boards were repeats.
  return { at, streak: state ? Math.max(2, state.streak + 1) : 3, solved: true };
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
export const PRACTICE_VERSION = "practice-v9";
export interface PracticeCache {
  version: string;
  readCached(key: string): Promise<Snapshot | null>;
  storeCached(key: string, value: Snapshot): Promise<unknown>;
}
const cache = new WeakMap<object, Map<string, Promise<Projection>>>();
/** When a bank last wrote its file, and whether it knows more by now. */
const saves = new WeakMap<object, { at: number; behind: boolean }>();
const SAVE_EVERY_MS = 2000;
/** What a player gets wrong now. Untried mistakes from older games stay in reserve and are not counted as waiting. */
const RECENT_GAMES = 20;
/** So many games of each kind are read, and every older one that was practised. Reading takes a tenth of a second
 * a game, and nobody gets to the mistakes of a game two hundred games ago. */
const NEWEST = 200;

/** The same mistakes, seen by a player of this level. A beginner gets what the board can explain first, and never
 * what nobody at that level could have seen. A strong player gets the hard ones too, and the plain ones last. */
const strong = new WeakMap<Item[], Item[]>();
export function seenBy(items: Item[], level: Level): Item[] {
  if (level < 2) return items;
  let list = strong.get(items);
  // The same list every time, because today.ts remembers the boards of a game by it.
  if (!list) strong.set(items, list = items.map(item => ({ ...item, clear: !item.plain && (!item.hard || item.deep), hard: item.hard && !item.deep })));
  return list;
}

export async function practiceIndex(sql: RawAccess, bank: object, playerId: string, profileId: string, disk?: PracticeCache,
  progress?: (checked: number, total: number) => void) {
  const games = await sql.execute(`SELECT g.game_id, g.pgn_hash, g.color, g.opponent, g.played_at, g.result, g.time_class, g.rated, g.provider, g.imported_at, r.profile_fingerprint, r.fence, r.review_committed_at
    FROM (SELECT g.*, ROW_NUMBER() OVER (PARTITION BY g.provider, g.rated, g.time_class ORDER BY g.played_at DESC, g.game_id DESC) AS place
      FROM games g JOIN reviews r USING(game_id, pgn_hash) WHERE r.profile_id=? AND r.review_committed_at IS NOT NULL) g
    JOIN reviews r USING(game_id, pgn_hash)
    WHERE r.profile_id=? AND r.review_committed_at IS NOT NULL AND (g.place<=${NEWEST}
      OR g.game_id IN (SELECT substr(moment_id, 1, instr(moment_id, ':ply:')-1) FROM drills WHERE generation>0))
    ORDER BY g.played_at DESC, g.game_id DESC`, profileId, profileId);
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
  const { level } = await readSkill(sql);
  const unique = new Map<string, { item: Item; rank: number }>();
  const reviewed = [];
  const recent = new Set<string>();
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
    const data = { ...current[key], items: seenBy(current[key].items, level) };
    reviewed.push({ ...data, gameId: String(game.game_id), at: Number(game.played_at), imported: Number(game.imported_at),
      opponent: String(game.opponent), loss: game.result === "loss",
      time: game.provider === "rematch" ? "rematch" : game.rated && game.provider === "chesscom" ? String(game.time_class) : null });
    let rank = 0;
    for (const item of data.items) {
      const board = positionKey(item.fen);
      if (!unique.has(board)) unique.set(board, { item, rank });
      if (item.clear) rank++;
      if (reviewed.length <= RECENT_GAMES) recent.add(board);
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
  return pending ? null : { level, reviewed, recent, positions: [...unique.values()].sort((a,b) =>
    // First what the board can explain. A mistake that only costs a number teaches a beginner little.
    // Then the costliest one of each game, newest game first, before the second one of any game: that is
    // what the player gets wrong now, and in the same proportions.
    Number(b.item.clear) - Number(a.item.clear) || a.rank - b.rank).map(entry => entry.item) };
}

export type PracticeIndex = NonNullable<Awaited<ReturnType<typeof practiceIndex>>>;
/** Every so many boards something other than what comes back. */
const CHANGE_EVERY = 3;
/** More misses than fit in one day. New mistakes would only bury them deeper. */
const FULL = 8;
/** The order of practice: yesterday's misses first, because they were promised, then the older solves to
 * check. New mistakes come in between, or a player who plays every day would only ever see the first ones.
 * On a bad week the solved ones take that place: they still get their check, and one board that goes well. */
export function readyPositions(positions: Item[], history: Awaited<ReturnType<typeof practiceHistory>>, now: number) {
  const ready = positions.map(item => ({ item, state: history(item.fen) }))
    .filter(({ state }) => isReady(state, now)).map(({ item, state }) => ({ item, due: reviewAt(state), solved: !!state?.streak }));
  // A mistake nobody can explain waits until there is nothing else. One already tried keeps its promise to come back.
  const teaches = positions.some(p => !p.hard);
  const fresh = ready.filter(r => !r.due && !(teaches && r.item.hard)), back = ready.filter(r => r.due).sort((a,b) => a.due - b.due);
  const missed = back.filter(r => !r.solved), checks = back.filter(r => r.solved);
  const buried = missed.length > FULL;
  const queue = buried ? missed : [...missed, ...checks], between = buried ? [...checks, ...fresh] : fresh;
  for (let at = CHANGE_EVERY - 1; at < queue.length && between.length; at += CHANGE_EVERY) queue.splice(at, 0, between.shift()!);
  return queue.concat(between);
}

export function practiceQueue({ positions, recent }: Pick<PracticeIndex, "positions" | "recent">,
  history: Awaited<ReturnType<typeof practiceHistory>>, now: number) {
  let waiting = 0, learning = 0, fixed = 0;
  let retryAt = Infinity;
  // Count only what practice will really get to: recent mistakes, and those the board can explain if there are any.
  const untried = positions.filter(p => !history(p.fen) && recent.has(positionKey(p.fen)));
  waiting += untried.filter(p => p.clear).length || untried.filter(p => !p.hard).length || (positions.some(p => !p.hard) ? 0 : untried.length);
  for (const position of positions) {
    const state = history(position.fen);
    if (!state) continue;
    if (isFixed(state)) { fixed++; continue; }
    if (state.solved) learning++;
    else waiting++;
    const at = reviewAt(state);
    if (!isReady(state, now)) retryAt = Math.min(retryAt, at);
  }
  const nextMomentId = readyPositions(positions, history, now)[0]?.item.momentId ?? null;
  return { waiting, learning, fixed, nextMomentId, ...(Number.isFinite(retryAt) && { retryAt }) };
}
