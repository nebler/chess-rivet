import { stepsOf, unaidedStep, type CoachLedger, type CoachResult } from "./coach.ts";

/**
 * Delayed recall. An idea comes back at least a day after the last time the learner touched it:
 * a test, a practice, a walkthrough, a guided study or an earlier recall. When another game holds an
 * unseen position of the same idea, that fresh position is used, so the learner has to recognize the
 * idea rather than remember the board. Otherwise the same position comes back as a repeat.
 *
 * Every function here is pure and takes `now`, so the schedule can be tested with a fixed clock.
 */
export const DAY = 86_400_000;
export const recallDelay = { missed: DAY, repeat: 3 * DAY, fresh: 7 * DAY } as const;
/** At most this many recalls lead the Coach home per day, so new positions still get their turn. */
export const RECALLS_PER_DAY = 3;

/** A position that can be recalled. `game` and `placement` decide whether another one is fresh. */
export interface RecallItem {
  id: string;
  /** Positions of one concept teach the same idea. */
  concept: string;
  game?: string;
  /** Pieces, side to move and castling: two items with the same placement are the same board. */
  placement?: string;
  /** Shared practice schedule for this exact position. */
  dueAt?: number | undefined;
}
export type RecallKind = "repeat" | "fresh";
export type RecallOutcome = "remembered" | "missed" | "shown" | "unfinished";

export interface RecallPlan {
  concept: string;
  /** The position learned before. */
  cue: string;
  /** The position to answer now: the cue for a repeat, an unseen one from another game when fresh. */
  target: string;
  kind: RecallKind;
  /** The latest contact with any position of the concept. */
  since: number;
  dueAt: number;
}

const rows = (l: CoachLedger | undefined) =>
  l ? [l.first, l.study, l.lastStudy, l.latest, l.recall, l.lastRecall].filter((r): r is CoachResult => !!r) : [];

/** The latest contact with a position, of any kind. 0 when never opened. */
export function lastContact(l: CoachLedger | undefined) {
  return Math.max(0, ...rows(l).map((r) => r.at));
}

/** Answered at least once, so it can come back as a repeat without spending an unseen first test. */
export const answered = (l: CoachLedger | undefined) => !!(l?.first || l?.recall);

export const recallKind = (r: CoachResult): RecallKind => (r.of === undefined || r.of === r.id ? "repeat" : "fresh");

/** Every decision on the graded path matters. Rewinds are separate practice. */
export function recallOutcome(r: CoachResult): RecallOutcome {
  const steps = stepsOf(r);
  if (!steps.length || steps[0]!.first === "none") return "shown";
  if (steps.some((s) => !unaidedStep(s))) return "missed";
  if (r.pending) return "unfinished";
  if (!r.id.startsWith("spot:") && (!r.plan || !r.move || r.hint || r.finish === false)) return "missed";
  return "remembered";
}

/** Every saved recall of a concept, oldest first. */
function recallsOf(items: RecallItem[], ledgers: Map<string, CoachLedger>) {
  const seen = new Set<CoachResult>();
  for (const i of items) {
    const l = ledgers.get(i.id);
    for (const r of l?.recallHistory ?? [l?.recall, l?.lastRecall]) if (r) seen.add(r);
  }
  return [...seen].sort((a, b) => a.at - b.at);
}

/**
 * The wait after the latest contact: a day, three days after remembering the same position, and a
 * week after remembering the idea on a fresh one. A miss or a shown answer brings it back in a day.
 */
export function interval(latestRecall: CoachResult | undefined) {
  if (!latestRecall || recallOutcome(latestRecall) !== "remembered") return recallDelay.missed;
  return recallDelay[recallKind(latestRecall)];
}

function byConcept(items: RecallItem[]) {
  const groups = new Map<string, RecallItem[]>();
  for (const i of items) groups.set(i.concept, [...(groups.get(i.concept) ?? []), i]);
  return groups;
}

/**
 * The recall each concept is waiting for, whether due or not, most urgent first: a missed recall
 * first, then the longest overdue. Items keep the caller's order, so the best fresh position wins.
 */
export function recallQueue(items: RecallItem[], ledgers: Map<string, CoachLedger>): RecallPlan[] {
  // A board already taught under a different theme is not a new position.
  const boards = new Set(items.filter((i) => lastContact(ledgers.get(i.id)) > 0).map((i) => i.placement).filter(Boolean));
  const plans: (RecallPlan & { missed: boolean })[] = [];
  for (const [concept, group] of byConcept(items)) {
    const touched = group.filter((i) => lastContact(ledgers.get(i.id)) > 0);
    if (!touched.length) continue;
    const since = Math.max(...touched.map((i) => lastContact(ledgers.get(i.id))));
    const history = recallsOf(group, ledgers);
    const latest = history.at(-1);
    let streak = 0;
    for (let n = history.length - 1; n >= 0 && recallOutcome(history[n]!) === "remembered"; n--) streak++;
    const conceptDue = since + Math.min(28 * DAY, interval(latest) * 2 ** Math.max(0, streak - 1));
    const games = new Set(touched.map((i) => i.game).filter(Boolean));
    const retry = latest && recallOutcome(latest) !== "remembered"
      ? touched.find((i) => i.id === latest.id && i.dueAt !== Infinity) : undefined;
    const fresh = retry ? undefined : group.find(
      (i) =>
        i.game !== undefined &&
        lastContact(ledgers.get(i.id)) === 0 && i.dueAt === undefined &&
        !games.has(i.game) &&
        !(i.placement && boards.has(i.placement)),
    );
    // Prefer the position that slipped last time, else the one left alone the longest.
    const repeat = touched
      .filter((i) => i.dueAt !== Infinity && answered(ledgers.get(i.id)))
      .sort((a, b) => {
        const missed = (i: RecallItem) => {
          const r = ledgers.get(i.id)?.lastRecall;
          return r && recallOutcome(r) === "missed" ? 0 : 1;
        };
        return missed(a) - missed(b) || lastContact(ledgers.get(a.id)) - lastContact(ledgers.get(b.id));
      })[0];
    const cue =
      retry ?? repeat ?? [...touched].sort((a, b) => lastContact(ledgers.get(b.id)) - lastContact(ledgers.get(a.id)))[0]!;
    if (!fresh && !repeat) continue;
    const dueAt = (fresh ?? cue).dueAt ?? conceptDue;
    if (!Number.isFinite(dueAt)) continue;
    plans.push({
      concept,
      cue: cue.id,
      target: fresh?.id ?? cue.id,
      kind: fresh ? "fresh" : "repeat",
      since,
      dueAt,
      missed: !!latest && recallOutcome(latest) === "missed",
    });
  }
  return plans
    .sort((a, b) => Number(b.missed) - Number(a.missed) || a.dueAt - b.dueAt)
    .map(({ missed: _, ...p }) => p);
}

/** Recalls whose wait is over. */
export function dueRecalls(items: RecallItem[], ledgers: Map<string, CoachLedger>, now: number) {
  return recallQueue(items, ledgers).filter((p) => p.dueAt <= now);
}

/** Recalls saved in the last day, across every position. */
export function recallsToday(ledgers: Map<string, CoachLedger>, now: number) {
  let n = 0;
  for (const l of ledgers.values())
    for (const r of new Set(l.recallHistory ?? [l.recall, l.lastRecall])) if (r && now - r.at < DAY && r.at <= now) n++;
  return n;
}

/** The recall to lead the Coach home with, or null when none is due or today's share is done. */
export function nextRecall(items: RecallItem[], ledgers: Map<string, CoachLedger>, now: number) {
  if (recallsToday(ledgers, now) >= RECALLS_PER_DAY) return null;
  return dueRecalls(items, ledgers, now)[0] ?? null;
}

export interface ConceptRecall {
  concept: string;
  first: CoachResult;
  latest: CoachResult;
}

/**
 * The first and latest recall of each concept. The first recall is the honest measure of what a
 * day later kept; the latest shows whether practice since then has held.
 */
export function recallProgress(items: RecallItem[], ledgers: Map<string, CoachLedger>) {
  const concepts: ConceptRecall[] = [];
  for (const [concept, group] of byConcept(items)) {
    const list = recallsOf(group, ledgers);
    const first = list.find((r) => ["remembered", "missed"].includes(recallOutcome(r)));
    if (list.length) concepts.push({ concept, first: first ?? list[0]!, latest: list.at(-1)! });
  }
  const graded = (pick: (c: ConceptRecall) => CoachResult) =>
    concepts.map(pick).filter((r) => ["remembered", "missed"].includes(recallOutcome(r)));
  const kept = (list: CoachResult[]) => list.filter((r) => recallOutcome(r) === "remembered").length;
  const firsts = graded((c) => c.first);
  const latests = graded((c) => c.latest);
  return {
    concepts,
    first: { remembered: kept(firsts), graded: firsts.length },
    latest: { remembered: kept(latests), graded: latests.length },
    fresh: concepts.filter((c) => [c.first, c.latest].some((r) => recallKind(r) === "fresh")).length,
    unfinished: concepts.filter((c) => recallOutcome(c.latest) === "unfinished").length,
    shown: concepts.filter((c) => recallOutcome(c.latest) === "shown").length,
  };
}

/** "in 5 hours", "tomorrow", "in 3 days": when a recall comes back, in plain words. */
export function whenDue(dueAt: number, now: number) {
  const left = dueAt - now;
  if (left <= 0) return "now";
  const hours = Math.ceil(left / 3_600_000);
  if (hours < 20) return "in " + hours + (hours === 1 ? " hour" : " hours");
  const days = Math.round(left / DAY);
  return days <= 1 ? "tomorrow" : "in " + days + " days";
}

/** Only map tactics with a matching review definition. Other memory checks
 * still count as Coach practice without manufacturing a tactical result. */
export function recallTheme(id: string) {
  const concept = id.split(":")[1];
  switch (concept) {
    case "free-piece": case "moved-into-attack": case "abandoned-guard": case "left-hanging": return "hangingPiece";
    case "forking-check": return "fork";
    case "mate-in-one": return "mateIn1";
    default: return "coach";
  }
}
