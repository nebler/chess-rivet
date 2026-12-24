import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { RawAccess } from "rivetkit/db";
import { expect, it } from "vitest";
import { createMistakeBankActor } from "../../src/actors/bank/actor.ts";
import { migrateBankSchema } from "../../src/actors/bank/schema.ts";
import {
  addResult,
  coachResult,
  extendsResult,
  ledgerRows,
  taughtFirst,
  unseenFirst,
  type CoachLedger,
  type CoachResult,
  type CoachStep,
} from "../../src/domain/coach.ts";
import {
  DAY,
  RECALLS_PER_DAY,
  dueRecalls,
  lastContact,
  nextRecall,
  recallOutcome,
  recallProgress,
  recallQueue,
  whenDue,
  type RecallItem,
} from "../../src/domain/recall.ts";

function openDatabase(): RawAccess {
  const db = new DatabaseSync(":memory:");
  return {
    async execute<TRow extends Record<string, unknown>>(query: string, ...args: unknown[]) {
      return db.prepare(query).all(...(args as SQLInputValue[])) as TRow[];
    },
    async transaction(run) {
      return run(this);
    },
    async close() {
      db.close();
    },
  };
}

// A fixed clock: every schedule below is read against `t0`, never against the wall clock.
const t0 = Date.parse("2026-12-01T18:00:00Z");
const H = 3_600_000;
const A = "spot:mate-in-one:aaaa:5";
const A2 = "spot:mate-in-one:aaaa:9"; // another position from the same game
const B = "spot:mate-in-one:bbbb:7"; // a fresh position from another game
const C = "spot:free-piece:cccc:12";
const step = (over: Partial<CoachStep> = {}): CoachStep => ({
  side: "own",
  kind: "square",
  first: "right",
  hint: false,
  revealed: false,
  tries: 1,
  ...over,
});
const base = { plan: false, move: false, finish: null, hint: false, revealed: false, seconds: 5 };
const test = (id: string, at: number, s = step()): CoachResult => ({ ...base, id, mode: "test", at, startedAt: at - 1000, steps: [s] });
const practice = (id: string, at: number): CoachResult => ({ ...base, id, mode: "practice", at, steps: [step()] });
const study = (id: string, at: number): CoachResult => ({ ...base, id, mode: "study", revealed: true, seconds: 0, at });
const recall = (id: string, of: string, at: number, s = step()): CoachResult => ({
  ...base,
  id,
  mode: "recall",
  of,
  at,
  startedAt: at - 1000,
  steps: [s],
});
const items: RecallItem[] = [
  { id: A, concept: "mate-in-one", game: "g1", placement: "pa" },
  { id: A2, concept: "mate-in-one", game: "g1", placement: "pa2" },
  { id: B, concept: "mate-in-one", game: "g2", placement: "pb" },
  { id: C, concept: "free-piece", game: "g3", placement: "pc" },
  { id: "race", concept: "set:race" },
];
const ledgers = (...rows: CoachResult[]) => {
  const map = new Map<string, CoachLedger>();
  for (const r of rows) addResult(map, r);
  return map;
};

it("validates recalls: only a recall names what it recalls, and it is never a seen test", () => {
  const r = recall(B, A, t0);
  expect(coachResult(r)).toEqual(r);
  expect(coachResult({ ...r, of: undefined })).toBeNull();
  expect(coachResult({ ...test(A, t0), of: A })).toBeNull();
  expect(coachResult({ ...r, of: "spot:bad" })).toBeNull();
  expect(coachResult({ ...r, seen: true })).toBeNull();
  // A save of the same recall that points at another cue is a different attempt.
  expect(extendsResult(r, { ...r, of: A2 })).toBe(false);
  expect(extendsResult(r, { ...r, steps: [step(), step({ side: "other" })] })).toBe(true);
});

it("keeps recalls apart from the first test, practice and unseen scores", () => {
  const first = test(A, t0);
  const later = recall(A, A, t0 + 2 * DAY, step({ first: "wrong" }));
  const map = ledgers(first, later, practice(A, t0 + 3 * DAY), recall(B, A, t0 + 4 * DAY));
  expect(map.get(A)).toMatchObject({ first, recall: later, lastRecall: later });
  expect(map.get(A)!.latest!.mode).toBe("practice");
  expect(unseenFirst(map.get(A))).toEqual(first);
  // A fresh position met first as a recall has no first test and no unseen score.
  expect(map.get(B)!.first).toBeUndefined();
  expect(unseenFirst(map.get(B))).toBeNull();
  expect(taughtFirst(map.get(B))).toBe(false);
  // Local rows keep both recalls and the latest study, so a reload rebuilds the same ledger.
  const twice = ledgers(study(A, t0 - 10), study(A, t0 + 5 * DAY), ...ledgerRows(map));
  expect(ledgers(...ledgerRows(twice))).toEqual(twice);
  expect(twice.get(A)!.lastStudy!.at).toBe(t0 + 5 * DAY);
});

it("tracks the latest study even when the earlier one arrives second", () => {
  const map = ledgers(study(A, t0 + 10), study(A, t0));
  expect(map.get(A)).toEqual({ study: study(A, t0), lastStudy: study(A, t0 + 10) });
  expect(lastContact(map.get(A))).toBe(t0 + 10);
});

it("offers a recall only a day after the latest contact, including studies and practice", () => {
  const map = ledgers(test(A, t0));
  expect(dueRecalls(items, map, t0 + 23 * H)).toEqual([]);
  expect(dueRecalls(items, map, t0 + DAY)).toHaveLength(1);
  // Practice at hour 20 and a walkthrough at hour 30 each move the clock.
  addResult(map, practice(A, t0 + 20 * H));
  expect(dueRecalls(items, map, t0 + DAY)).toEqual([]);
  addResult(map, study(A2, t0 + 30 * H));
  expect(dueRecalls(items, map, t0 + 44 * H + 1)).toEqual([]);
  expect(dueRecalls(items, map, t0 + 54 * H)[0]).toMatchObject({ concept: "mate-in-one", dueAt: t0 + 54 * H });
  // Unseen ideas never come back: nothing was learned yet.
  expect(dueRecalls(items, new Map(), t0 + 9 * DAY)).toEqual([]);
});

it("uses a fresh position from another game when one is unseen, else repeats", () => {
  const map = ledgers(test(A, t0));
  const [plan] = dueRecalls(items, map, t0 + DAY);
  // A2 shares A's game, so it is not fresh. B comes from another game.
  expect(plan).toMatchObject({ kind: "fresh", cue: A, target: B });
  addResult(map, recall(B, A, t0 + DAY));
  // Every other game is used: the next recall repeats a position already answered.
  const [again] = dueRecalls(items, map, t0 + 9 * DAY);
  expect(again).toMatchObject({ kind: "repeat" });
  expect([A, B]).toContain(again!.target);
  // A position with the same board as one already met is not fresh either.
  const same = items.map((i) => (i.id === B ? { ...i, placement: "pa" } : i));
  expect(dueRecalls(same, ledgers(test(A, t0)), t0 + DAY)[0]).toMatchObject({ kind: "repeat", target: A });
  // A walked-through idea can come back on a fresh board, but never as a repeat of an unanswered test.
  expect(dueRecalls(items, ledgers(study(A, t0)), t0 + DAY)[0]).toMatchObject({ kind: "fresh", target: B });
  expect(dueRecalls(items.filter((i) => i.id !== B), ledgers(study(A, t0)), t0 + DAY)).toEqual([]);
  // Set positions only repeat.
  expect(dueRecalls(items, ledgers(test("race", t0)), t0 + DAY)[0]).toMatchObject({ kind: "repeat", target: "race" });
});

it("spaces recalls out after remembering and brings back a miss first", () => {
  const remembered = ledgers(test(A, t0), recall(B, A, t0 + DAY));
  expect(dueRecalls(items, remembered, t0 + 7 * DAY)).toEqual([]);
  expect(dueRecalls(items, remembered, t0 + 8 * DAY)).toHaveLength(1);
  const repeat = ledgers(test(A, t0), recall(A, A, t0 + DAY));
  const noFresh = items.filter((i) => i.id !== B);
  expect(dueRecalls(noFresh, repeat, t0 + 3 * DAY)).toEqual([]);
  expect(dueRecalls(noFresh, repeat, t0 + 4 * DAY)).toHaveLength(1);
  // A missed or shown recall returns a day later, ahead of older due ideas.
  const map = ledgers(test(C, t0 - 5 * DAY), test(A, t0), recall(A, A, t0 + DAY, step({ first: "wrong" })));
  expect(dueRecalls(noFresh, map, t0 + 2 * DAY).map((p) => p.concept)).toEqual(["mate-in-one", "free-piece"]);
  const shown = recall(A, A, t0 + DAY, step({ first: "none", tries: 0, revealed: true }));
  expect(recallOutcome(shown)).toBe("shown");
  expect(dueRecalls(noFresh, ledgers(test(A, t0), shown), t0 + 2 * DAY)).toHaveLength(1);
});

it("leads with at most a few recalls a day so new positions keep their turn", () => {
  const rows = [test(A, t0 - 9 * DAY), test(C, t0 - 9 * DAY), test("race", t0 - 9 * DAY)];
  const map = ledgers(...rows);
  const now = t0;
  expect(nextRecall(items, map, now)).not.toBeNull();
  const done = [A, C, "race"];
  expect(done).toHaveLength(RECALLS_PER_DAY);
  for (const [i, id] of done.entries()) addResult(map, recall(id, id, now - (i + 1) * H));
  expect(nextRecall(items, map, now)).toBeNull();
  expect(nextRecall(items, map, now + DAY)).not.toBeNull();
});

it("grades set positions on plan and move, and never grades a shown answer", () => {
  const set = (over: Partial<CoachResult>) => ({ ...recall("race", "race", t0, step({ kind: "choice" })), ...over });
  expect(recallOutcome(set({ plan: true, move: true }))).toBe("remembered");
  expect(recallOutcome(set({ plan: true, move: false }))).toBe("missed");
  expect(recallOutcome(set({ plan: true, move: true, hint: true }))).toBe("missed");
  expect(recallOutcome(recall(A, A, t0, step({ hint: true })))).toBe("missed");
});

it("reports the first and latest recall of each idea, separating fresh from repeat", () => {
  const map = ledgers(
    test(A, t0),
    recall(B, A, t0 + DAY, step({ first: "wrong" })),
    recall(A, A, t0 + 2 * DAY),
    test(C, t0),
    recall(C, C, t0 + DAY, step({ first: "none", tries: 0, revealed: true })),
  );
  const p = recallProgress(items, map);
  expect(p.concepts.find((c) => c.concept === "mate-in-one")).toMatchObject({
    first: { id: B, of: A },
    latest: { id: A, of: A },
  });
  expect(p.first).toEqual({ remembered: 0, graded: 1 });
  expect(p.latest).toEqual({ remembered: 1, graded: 1 });
  expect(p.fresh).toBe(1);
  expect(p.shown).toBe(1);
  // The queue names when each idea is next due.
  const queue = recallQueue(items, map);
  expect(queue.find((q) => q.concept === "mate-in-one")!.dueAt).toBe(t0 + 5 * DAY);
  expect(whenDue(t0 + 5 * H, t0)).toBe("in 5 hours");
  expect(whenDue(t0 + DAY, t0)).toBe("tomorrow");
  expect(whenDue(t0 + 3 * DAY, t0)).toBe("in 3 days");
});

it("syncs first and latest recalls through the bank and a reload, beside older rows", async () => {
  const db = openDatabase();
  try {
    // Rows from before recalls existed, in the schema before modes.
    await db.execute(`CREATE TABLE coach_attempts (
      lesson TEXT NOT NULL, completed_at INTEGER NOT NULL, result TEXT NOT NULL,
      PRIMARY KEY (lesson, completed_at))`);
    const legacy = { ...base, id: A, at: t0 - DAY };
    await db.execute(`INSERT INTO coach_attempts VALUES (?, ?, ?)`, legacy.id, legacy.at, JSON.stringify(legacy));
    await migrateBankSchema(db);
    const results = createMistakeBankActor().config.actions!.coachResults;
    const ctx = { db } as unknown as Parameters<typeof results>[0];
    const r1 = recall(B, A, t0 + DAY, step({ first: "wrong" }));
    const r2 = recall(B, A, t0 + 3 * DAY);
    const r3 = recall(B, A, t0 + 9 * DAY);
    await results(ctx, test(A, t0));
    await results(ctx, r1);
    await results(ctx, r2);
    await results(ctx, r3);
    // A later save of the first recall adds a decision; a rewrite of its first response is ignored.
    const longer = { ...r1, steps: [...r1.steps!, step({ side: "other" })] };
    await results(ctx, longer);
    await results(ctx, { ...longer, steps: [step(), step({ side: "other" })] });
    await migrateBankSchema(db);
    const rows = await results(ctx);
    const map = ledgers(...rows.map((r) => coachResult(r)!));
    expect(map.get(B)).toEqual({ recall: longer, lastRecall: r3, recallHistory: [longer, r2, r3] });
    // The legacy row is still the first test of A and still an unseen score.
    expect(map.get(A)!.first).toEqual(legacy);
    expect(unseenFirst(map.get(A))).toEqual(legacy);
    const [mode] = await db.execute(`SELECT mode FROM coach_attempts WHERE lesson = ? AND completed_at = ?`, B, r2.at);
    expect(mode).toEqual({ mode: "recall" });
  } finally {
    await db.close();
  }
});

it("waits for the follow-up and only credits a complete unaided line", () => {
  const partial = { ...recall(B, A, t0), pending: true as const };
  expect(coachResult(partial)).toEqual(partial);
  expect(recallOutcome(partial)).toBe("unfinished");
  expect(recallProgress(items, ledgers(partial)).latest.graded).toBe(0);
  const completed = { ...recall(B, A, t0), steps: [step(), step({kind:"move"})] };
  expect(extendsResult(partial, completed)).toBe(true);
  expect(recallOutcome(completed)).toBe("remembered");
  expect(recallOutcome({...completed, steps:[step(), step({first:"wrong"})]})).toBe("missed");
  expect(recallOutcome({...completed, steps:[step(), step({hint:true})]})).toBe("missed");
});

it("doesn't call a board fresh if it was studied in another theme", () => {
  const pool = items.map((i) => i.id === C ? {...i, placement:"pb"} : i);
  const plans = dueRecalls(pool, ledgers(test(A,t0), study(C,t0)), t0 + DAY);
  expect(plans[0]).toMatchObject({kind:"repeat",target:A});
});

it("keeps a missed set plan after leaving and lets a completed line extend its checkpoint", () => {
  const miss = { ...recall("race", "race", t0, step({ kind: "choice", first: "wrong" })), pending: true as const };
  const map = ledgers(recall("race","race",t0-3*DAY),miss);
  expect(recallOutcome(miss)).toBe("missed");
  expect(nextRecall(items,map,t0+DAY)?.target).toBe("race");
  const {pending: _, ...baseAttempt} = miss; const done = {...baseAttempt, move:true, steps:[...miss.steps!,step({kind:"move"})]};
  expect(extendsResult(miss, done)).toBe(true);
  expect(extendsResult(done, miss)).toBe(false);
  expect(extendsResult(miss, {...done, plan:true})).toBe(false);
});

it("retries the position that slipped before spending a new one", () => {
  const pool = [...items, {id:"new", concept:"mate-in-one", game:"g4",placement:"pd"}];
  const map = ledgers(test(A,t0),recall(B,A,t0+DAY,step({first:"wrong"})));
  expect(nextRecall(pool,map,t0+2*DAY)).toMatchObject({kind:"repeat",target:B});
});

it("reports the earliest graded recall even when the first contact was shown", () => {
  const map = ledgers(test(A,t0),recall(B,A,t0+DAY,step({first:"none",tries:0,revealed:true})),
    recall(B,B,t0+2*DAY),recall(B,B,t0+5*DAY,step({first:"wrong"})));
  const p = recallProgress(items,map);
  expect(p.first).toEqual({remembered:1,graded:1});
  expect(p.latest).toEqual({remembered:0,graded:1});
});

it("leaves room for new material after a month of successful repeats", () => {
  const pool = Array.from({length:10},(_,i)=>({id:"lesson-"+i,concept:"set:"+i}));
  const map = ledgers(...pool.map((i)=>test(i.id,t0)));
  let total=0;
  for(let day=1;day<=30;day++){
    const now=t0+day*DAY;
    for(let i=0;i<RECALLS_PER_DAY;i++){
      const p=nextRecall(pool,map,now);
      if(!p) break;
      addResult(map,{...recall(p.target,p.cue,now,step({kind:"choice"})),plan:true,move:true});
      total++;
    }
  }
  expect(total).toBe(40);
});

it("respects a newer practice deadline and keeps fixed boards out of memory checks", () => {
  const map = ledgers(test(A, t0));
  const recent = { ...items[0]!, dueAt: t0 + 3 * DAY };
  expect(nextRecall([recent], map, t0 + DAY)).toBeNull();
  expect(nextRecall([recent], map, t0 + 3 * DAY)?.target).toBe(A);
  expect(nextRecall([{ ...recent, dueAt: Infinity }], map, t0 + 30 * DAY)).toBeNull();
});

it("does not let a fixed board hide another due recall of the same theme", () => {
  const pool = [{ ...items[0]!, dueAt: Infinity }, { ...items[1]!, dueAt: t0 + DAY }];
  expect(nextRecall(pool, ledgers(test(A, t0), test(A2, t0 + 1)), t0 + DAY)?.target).toBe(A2);
});
