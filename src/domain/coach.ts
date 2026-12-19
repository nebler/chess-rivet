/**
 * What a coach attempt records. Three kinds of contact with a position are kept apart:
 * - `test`: the first time the learner answers it. Its first response is the score.
 * - `practice`: any later answer. Shown as progress, never as a first-try score.
 * - `study`: the position was taught (a walkthrough or a guided study). Nothing was answered.
 * - `recall`: an answer at least a day after the last contact with an idea. `of` names the position
 *   that was learned. The same position is a repeat; another position of the idea is a fresh one.
 *   A recall is never a first test and never practice, and an answer shown first is not graded.
 * A test after a study is saved with `seen: true` and is reported separately from unseen tests.
 *
 * Records saved before modes existed have no `mode`, `seen` or `steps`. `modeOf` and `stepsOf`
 * read them with their old meaning.
 */
export type CoachMode = "test" | "practice" | "study" | "recall";
export type CoachKind = "square" | "move" | "choice";

/** One decision inside an attempt, in the order it was asked. */
export interface CoachStep {
  /** Whose decision: the learner's side, or the other side's reply the learner was asked to find. */
  side: "own" | "other";
  /** A square to name, a move to play, or a plan to choose. A square is neither a plan nor a move. */
  kind: CoachKind;
  /** The first committed response. "none" when the answer was shown before any response. */
  first: "right" | "wrong" | "none";
  /** A hint was taken before the first response. */
  hint: boolean;
  /** The answer was shown, before or after a response. */
  revealed: boolean;
  /** Responses given, the first included. Responses after the first are practice. */
  tries: number;
}

export interface CoachResult {
  id: string;
  /** Set positions: the first plan choice was right. Generated spots: the first step was a right plan choice. */
  plan: boolean;
  /** Set positions: the first move was found without help. Generated spots: the first step was a right move. */
  move: boolean;
  finish: boolean | null;
  /** Help was taken before the first response. */
  hint: boolean;
  /** The answer was shown before any response. */
  revealed: boolean;
  seconds: number;
  at: number;
  mode?: CoachMode;
  /** Another decision is required before this recall can earn credit. */
  pending?: true;
  /** Compare delayed study records with the start, not the end of the test. */
  startedAt?: number;
  /** The position was taught before this test, so it is not an unseen test. */
  seen?: boolean;
  /** A recall: the position learned earlier. Equal to `id` for a repeat, another position when fresh. */
  of?: string;
  steps?: CoachStep[];
}

export const MAX_STEPS = 12;
const modes = ["test", "practice", "study", "recall"];
const validId = (id: unknown): id is string =>
  typeof id === "string" && (/^[a-z-]{1,32}$/.test(id) || /^spot:[a-z0-9-]{1,48}:[a-f0-9]{1,64}:[0-9]{1,6}$/.test(id));
const kinds = ["square", "move", "choice"];

function coachStep(input: unknown): CoachStep | null {
  if (!input || typeof input !== "object") return null;
  const { side, kind, first, hint, revealed, tries } = input as Partial<CoachStep>;
  if (
    (side !== "own" && side !== "other") ||
    !kinds.includes(kind as string) ||
    (first !== "right" && first !== "wrong" && first !== "none") ||
    typeof hint !== "boolean" ||
    typeof revealed !== "boolean" ||
    typeof tries !== "number" ||
    !Number.isSafeInteger(tries) ||
    tries < 0 ||
    tries > 999 ||
    // A response was committed exactly when the first response is right or wrong. A step with
    // no response is saved only because its answer was shown.
    (first === "none") !== (tries === 0) ||
    (first === "none" && !revealed)
  )
    return null;
  return { side, kind: kind as CoachKind, first, hint, revealed, tries };
}

export function coachResult(input: unknown): CoachResult | null {
  if (!input || typeof input !== "object") return null;
  const { id, plan, move, finish, hint, revealed, seconds, at, mode, startedAt, seen, of, pending, steps } = input as Partial<CoachResult>;
  if (
    !validId(id) ||
    typeof plan !== "boolean" ||
    typeof move !== "boolean" ||
    typeof hint !== "boolean" ||
    typeof revealed !== "boolean" ||
    (finish !== null && typeof finish !== "boolean") ||
    typeof seconds !== "number" ||
    !Number.isSafeInteger(seconds) ||
    seconds < 0 ||
    seconds > 86400 ||
    typeof at !== "number" ||
    !Number.isSafeInteger(at) ||
    at < 1 ||
    at > Date.now() + 86400000 ||
    (startedAt !== undefined && (!Number.isSafeInteger(startedAt) || startedAt < 1 || startedAt > at)) ||
    (mode !== undefined && !modes.includes(mode)) ||
    (seen !== undefined && typeof seen !== "boolean") ||
    // Only a recall names the position it recalls, and every recall names one.
    (mode === "recall") !== (of !== undefined) ||
    (of !== undefined && !validId(of)) ||
    (pending !== undefined && (pending !== true || mode !== "recall")) ||
    (steps !== undefined && (!Array.isArray(steps) || steps.length > MAX_STEPS))
  )
    return null;
  const parsed = steps?.map(coachStep);
  if (parsed?.some((s) => !s)) return null;
  // A study answers nothing. A test or practice that says it answered must say what.
  if (mode === "study" && (parsed?.length || plan || move || seen)) return null;
  // A recall is never taught first: it is a delayed answer, not a test after a walkthrough.
  if (mode === "recall" && seen) return null;
  return {
    id,
    plan,
    move,
    finish,
    hint,
    revealed,
    seconds,
    at,
    ...(startedAt !== undefined ? { startedAt } : {}),
    ...(mode !== undefined ? { mode } : {}),
    ...(seen !== undefined ? { seen } : {}),
    ...(of !== undefined ? { of } : {}),
    ...(pending ? { pending } : {}),
    ...(parsed ? { steps: parsed as CoachStep[] } : {}),
  };
}

/** The mode of a record, including ones saved before modes existed. */
export function modeOf(r: CoachResult): CoachMode {
  if (r.mode) return r.mode;
  // Older walkthroughs were saved as a reveal with no response. A test revealed before any
  // response taught the position the same way, so neither is read as a score.
  return r.id.startsWith("spot:") && r.revealed && !r.plan && !r.move ? "study" : "test";
}

/** The decisions of a generated-spot attempt. Older records held one response without its kind. */
export function stepsOf(r: CoachResult): (Omit<CoachStep, "kind"> & { kind: CoachKind | null })[] {
  if (r.steps?.length) return r.steps;
  if (modeOf(r) === "study") return [];
  return [
    {
      side: "own",
      kind: null,
      first: r.revealed ? "none" : r.move ? "right" : "wrong",
      hint: r.hint,
      revealed: r.revealed,
      tries: r.revealed ? 0 : 1,
    },
  ];
}

/** Right on the first response, before any hint or shown answer. */
export const unaidedStep = (s: { first: string; hint: boolean }) => s.first === "right" && !s.hint;

/**
 * A later save of the same attempt (same lesson and time) may add decisions and practice to it,
 * but never change a first response already saved.
 */
export function extendsResult(saved: CoachResult, next: CoachResult) {
  if (saved.id !== next.id || saved.at !== next.at || saved.startedAt !== next.startedAt) return false;
  if (saved.of !== next.of) return false;
  if (modeOf(saved) !== modeOf(next) || !!saved.seen !== !!next.seen) return false;
  const setCheckpoint = saved.mode === "recall" && saved.pending && !saved.id.startsWith("spot:");
  if (saved.plan !== next.plan) return false;
  if (!setCheckpoint && (saved.move !== next.move || saved.hint !== next.hint ||
      saved.revealed !== next.revealed || saved.finish !== next.finish)) return false;
  if (setCheckpoint && ((saved.hint && !next.hint) || (saved.revealed && !next.revealed))) return false;
  const before = saved.steps ?? [];
  const after = next.steps ?? [];
  if (after.length < before.length) return false;
  if (saved.pending !== next.pending && after.length === before.length &&
      !(setCheckpoint && after.length >= 2)) return false;
  return before.every((s, i) => {
    const n = after[i]!;
    return (
      n.side === s.side &&
      n.kind === s.kind &&
      n.first === s.first &&
      n.hint === s.hint &&
      n.tries >= s.tries &&
      (n.revealed || !s.revealed)
    );
  });
}

/**
 * What is known about one position: its first test, its first and latest study, its latest test or
 * practice, and its first and latest delayed recall. Recalls never become the first test.
 */
export interface CoachLedger {
  first?: CoachResult;
  study?: CoachResult;
  lastStudy?: CoachResult;
  latest?: CoachResult;
  recall?: CoachResult;
  lastRecall?: CoachResult;
  recallHistory?: CoachResult[];
}

const more = (a: CoachResult, b: CoachResult) =>
  extendsResult(b, a) && !extendsResult(a, b);

/** Add a record. The first test is the earliest; a later save of the same attempt may extend it. */
export function addResult(ledgers: Map<string, CoachLedger>, r: CoachResult) {
  const l = ledgers.get(r.id) ?? {};
  const mode = modeOf(r);
  if (mode === "study") {
    const previous = l.study;
    if (!l.study || r.at < l.study.at) l.study = r;
    // The first study is kept on its own; a later one only moves the latest contact.
    for (const c of [previous, r])
      if (c && c.at > l.study.at && (!l.lastStudy || c.at > l.lastStudy.at)) l.lastStudy = c;
  } else if (mode === "recall") {
    const history = l.recallHistory ??= [];
    const index = history.findIndex((a) => a.at === r.at);
    if (index < 0) history.push(r);
    else if (more(r, history[index]!)) history[index] = r;
    if (!l.recall || r.at < l.recall.at || (r.at === l.recall.at && more(r, l.recall))) l.recall = r;
    if (!l.lastRecall || r.at > l.lastRecall.at || (r.at === l.lastRecall.at && more(r, l.lastRecall))) l.lastRecall = r;
  } else {
    if (!l.first || r.at < l.first.at || (r.at === l.first.at && more(r, l.first))) l.first = r;
    if (!l.latest || r.at > l.latest.at || (r.at === l.latest.at && more(r, l.latest))) l.latest = r;
  }
  ledgers.set(r.id, l);
  return l;
}

export function ledgerRows(ledgers: Map<string, CoachLedger>) {
  const rows = new Set<CoachResult>();
  for (const l of ledgers.values())
    for (const r of [l.first, l.study, l.lastStudy, l.latest, l.recall, l.lastRecall, ...(l.recallHistory ?? [])]) if (r) rows.add(r);
  return [...rows];
}

/** Was the position taught before its first test? Then that test is not an unseen test. */
export function taughtFirst(l: CoachLedger | undefined) {
  const r = l?.first;
  if (!r) return !!l?.study;
  // Newer tests say whether they were taught first, decided when the test began, so a study
  // opened partway through does not unseat them. Older ones are read from the order of saves.
  if (r.mode) return !!r.seen || r.mode === "practice" ||
    (r.startedAt !== undefined && !!l.study && l.study.at <= r.startedAt);
  return !!l.study && l.study.at <= r.at;
}

/** The first test when it measured an unseen position, else null. */
export function unseenFirst(l: CoachLedger | undefined) {
  return l?.first && !taughtFirst(l) ? l.first : null;
}
