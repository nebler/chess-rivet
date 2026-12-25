import { validLadder, type Ladder } from "./ladder.ts";
import { day, minute, names, type Session } from "./clock.ts";

/** The kinds of games Chess.com has. Each has its own rating, so practice is about one of them at a time. */
export const TIME_CONTROLS = ["blitz", "rapid", "bullet", "daily"] as const;
export type TimeControl = typeof TIME_CONTROLS[number];
export const isTimeControl = (value: unknown): value is TimeControl => TIME_CONTROLS.some(kind => kind === value);
export type Result = Pick<Session, "solved" | "missed" | "warmRight" | "warmDone" | "finishedGame"> & {
  /** What the closing screen asked the player to do in the next game. The next start says it again. */
  habit?: string;
};
export interface RecordBook {
  session?: Session;
  /** What the session of `since` came to, for the closing screen. */
  last?: Result;
  since?: number;
  /** When it was closed. A late session can end on the next day. */
  ended?: number;
  days: number[];
  /** Where the warm-up goes on. Missing until the first one with steps. */
  warm?: Ladder;
}

/** Close the session. One in which nothing was done leaves no trace, so the day is still open. */
export function finish(book: RecordBook, now = Date.now()) {
  const s = book.session;
  delete book.session;
  if (!s || !(s.warmDone || s.solved || s.missed || s.finishedGame || s.lessonDone || s.lines)) return;
  // Training more on the same day adds to that day.
  const before = book.last && book.since !== undefined && day(book.since) === day(s.started) ? book.last
    : { solved: 0, missed: 0, warmRight: 0, warmDone: 0 };
  const finishedGame = s.finishedGame ?? before.finishedGame;
  book.last = { solved: before.solved + s.solved, missed: before.missed + s.missed,
    warmRight: before.warmRight + s.warmRight, warmDone: before.warmDone + s.warmDone, ...(finishedGame && { finishedGame }) };
  book.since = s.started;
  book.ended = now;
}
/** Nothing is left to do today. After a session that ran past midnight that stays so for the night, and the new day is still open. */
export function closed(book: RecordBook, now = Date.now()) {
  return book.since !== undefined && (day(book.since) === day(now) || (book.ended !== undefined && now - book.ended < 180 * minute));
}

// Independent versions let a filter change coexist with a running timer.
// Multiple in-flight checkpoints from one page can arrive in either order.
export type Checkpoint<T> = { writer: string; sequence: number; base: string; value: T };
export interface TodayState {
  book?: Checkpoint<RecordBook>;
  selection?: Checkpoint<TimeControl>;
}
export function version(item?: Checkpoint<unknown>) {
  return item ? item.writer + ":" + item.sequence : "";
}
export function newer(item: Checkpoint<unknown>, current?: Checkpoint<unknown>) {
  return current?.writer === item.writer ? item.sequence > current.sequence : item.base === version(current);
}

const count = (n: unknown) => Number.isSafeInteger(n) && Number(n) >= 0;
const time = (n: number) => Number.isFinite(n) && n >= 0 && n <= 30 * minute;
const id = (v: unknown) => typeof v === "string" && v.length <= 512;
const validResult = (r: Result) => !!r && [r.solved,r.missed,r.warmRight,r.warmDone].every(count) &&
  [r.finishedGame, r.habit].every(v => v === undefined || id(v));
export function validBook(book: RecordBook) {
  if (!book || !Array.isArray(book.days) || !book.days.every(count) ||
      (book.warm !== undefined && !validLadder(book.warm)) ||
      ![book.since, book.ended].every(at => at === undefined || count(at)) || (book.last !== undefined && !validResult(book.last))) return false;
  const s = book.session;
  if (s === undefined) return true;
  return !!s && Array.isArray(s.blocks) && s.blocks.length <= 6 &&
    s.blocks.every(b => b && Object.hasOwn(names, b.phase) && time(b.duration) && b.duration > 0) &&
    count(s.index) && s.index < s.blocks.length && time(s.left) && s.left <= s.blocks[s.index]!.duration &&
    typeof s.paused === "boolean" && count(s.started) && time(s.warmMs) &&
    [s.warmRight,s.warmDone,s.solved,s.missed].every(count) && s.warmRight <= s.warmDone &&
    Array.isArray(s.attempted) && s.attempted.every(id) &&
    [s.current,s.hinted,s.matchId,s.finishedGame].every(v => v === undefined || id(v)) &&
    (s.study === undefined || (id(s.study) && /^\/rematch\?study=[\w-]+&line=[012]$/.test(s.study))) &&
    (s.lines === undefined || count(s.lines)) &&
    (s.lessonDone === undefined || typeof s.lessonDone === "boolean") &&
    (s.selection === undefined || isTimeControl(s.selection));
}
export function validUpdate(input: TodayState) {
  const change = input.book ?? input.selection;
  return Object.keys(input).length === 1 && !!change && id(change.writer) && /^[\w-]{1,64}$/.test(change.writer) &&
    count(change.sequence) && id(change.base) && (input.book ? validBook(input.book.value)
      : isTimeControl(input.selection?.value));
}
