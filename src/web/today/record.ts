import { minute, names, type Session } from "./clock.ts";

export type TimeControl = "blitz" | "rapid";
export interface RecordBook {
  session?: Session;
  since?: number;
  days: number[];
  scores: Record<string, string>;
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
export function validBook(book: RecordBook) {
  if (!book || !Array.isArray(book.days) || !book.days.every(count) ||
      !book.scores || typeof book.scores !== "object" || Array.isArray(book.scores) ||
      !Object.entries(book.scores).every(([d,v]) => /^\d+$/.test(d) && typeof v === "string" && /^\d+\.\d$/.test(v)) ||
      (book.since !== undefined && !count(book.since))) return false;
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
    (s.lessonDone === undefined || typeof s.lessonDone === "boolean") &&
    (s.selection === undefined || s.selection === "blitz" || s.selection === "rapid");
}
export function validUpdate(input: TodayState) {
  const change = input.book ?? input.selection;
  return Object.keys(input).length === 1 && !!change && id(change.writer) && /^[\w-]{1,64}$/.test(change.writer) &&
    count(change.sequence) && id(change.base) && (input.book ? validBook(input.book.value)
      : input.selection?.value === "rapid" || input.selection?.value === "blitz");
}
