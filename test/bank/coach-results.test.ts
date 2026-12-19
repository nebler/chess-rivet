import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { RawAccess } from "rivetkit/db";
import { expect, it } from "vitest";
import { createMistakeBankActor } from "../../src/actors/bank/actor.ts";
import { migrateBankSchema } from "../../src/actors/bank/schema.ts";
import {
  addResult,
  coachResult,
  extendsResult,
  modeOf,
  stepsOf,
  taughtFirst,
  unseenFirst,
  type CoachLedger,
  type CoachResult,
  type CoachStep,
} from "../../src/domain/coach.ts";

function openDatabase(): RawAccess & { raw: DatabaseSync } {
  const db = new DatabaseSync(":memory:");
  return {
    raw: db,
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

const now = Date.parse("2026-12-02T03:00:00Z");
const spot = "spot:free-piece:abcd:24";
const legacyWalk = { id: spot, plan: false, move: false, finish: null, hint: false, revealed: true, seconds: 0, at: now };
const step = (over: Partial<CoachStep> = {}): CoachStep => ({
  side: "own",
  kind: "move",
  first: "wrong",
  hint: false,
  revealed: false,
  tries: 1,
  ...over,
});
const test: CoachResult = {
  id: spot,
  mode: "test",
  plan: false,
  move: false,
  finish: null,
  hint: false,
  revealed: false,
  seconds: 4,
  at: now + 10,
  steps: [step()],
};

it("validates modes and decision steps while still reading records saved before them", () => {
  expect(coachResult(legacyWalk)).toEqual(legacyWalk);
  expect(modeOf(legacyWalk)).toBe("study");
  // A legacy test: a missed first response, not a study.
  expect(modeOf({ ...legacyWalk, revealed: false })).toBe("test");
  expect(stepsOf({ ...legacyWalk, revealed: false, move: true })).toEqual([
    { side: "own", kind: null, first: "right", hint: false, revealed: false, tries: 1 },
  ]);
  // Set positions keep their meaning: a revealed set lesson is still a test.
  expect(modeOf({ ...legacyWalk, id: "race" })).toBe("test");

  expect(coachResult(test)).toEqual(test);
  for (const bad of [
    { ...test, mode: "exam" },
    { ...test, seen: "yes" },
    { ...test, steps: [step({ kind: "plan" as never })] },
    { ...test, steps: [step({ first: "none" })] }, // a response without a first response
    { ...test, steps: [step({ first: "none", tries: 0 })] }, // nothing answered and nothing shown
    { ...test, steps: [step({ side: "both" as never })] },
    { ...test, steps: Array(13).fill(step()) },
    { ...test, mode: "study" as const }, // a study answers nothing
  ])
    expect(coachResult(bad)).toBeNull();
  expect(coachResult({ ...test, steps: [step({ first: "none", tries: 0, revealed: true })] })).not.toBeNull();
});

it("scores only a first test of an unseen position", () => {
  const ledger = (...rows: CoachResult[]) => {
    const map = new Map<string, CoachLedger>();
    for (const r of rows) addResult(map, r);
    return map.get(spot)!;
  };
  const study: CoachResult = { ...legacyWalk, mode: "study" };
  const practice: CoachResult = { ...test, mode: "practice", at: now + 20, steps: [step({ first: "right" })] };
  expect(unseenFirst(ledger(test, practice))).toEqual(test);
  expect(ledger(test, practice).latest).toEqual(practice);
  // The walkthrough came first: the test was saved as seen and is not scored.
  expect(unseenFirst(ledger(study, { ...test, seen: true }))).toBeNull();
  expect(taughtFirst(ledger(study))).toBe(true);
  // Older records carry no flag; their order decides.
  const oldTest = { ...legacyWalk, revealed: false, at: now + 10 };
  expect(unseenFirst(ledger(legacyWalk, oldTest))).toBeNull();
  expect(unseenFirst(ledger(oldTest, { ...legacyWalk, at: now + 30 }))).toEqual(oldTest);
  // A newer test decided seen-ness when it began: a study opened partway through does not unseat it.
  expect(unseenFirst(ledger({ ...study, at: now + 5 }, test))).toEqual(test);
  // Practice alone is never a first test.
  expect(unseenFirst(ledger(practice))).toBeNull();
  // A later save of the same attempt adds decisions in place.
  const longer = { ...test, steps: [step(), step({ side: "other", first: "right" })] };
  expect(ledger(test, longer).first).toEqual(longer);
  expect(ledger(longer, test).first).toEqual(longer);
});

it("lets a save add decisions to an attempt but never change a first response", () => {
  const two = { ...test, steps: [step({ tries: 2, revealed: true }), step({ side: "other", first: "right" })] };
  expect(extendsResult(test, two)).toBe(true);
  expect(extendsResult(two, test)).toBe(false);
  expect(extendsResult(test, { ...test, steps: [step({ first: "right" })] })).toBe(false);
  expect(extendsResult(test, { ...test, steps: [step({ hint: true })] })).toBe(false);
  expect(extendsResult(test, { ...test, seen: true })).toBe(false);
  expect(extendsResult(test, { ...test, mode: "practice" })).toBe(false);
  expect(extendsResult(two, { ...two, steps: [step({ tries: 2 }), two.steps![1]!] })).toBe(false);
});

it("keeps the first test, first study and latest practice per position across reloads", async () => {
  const db = openDatabase();
  try {
    await migrateBankSchema(db);
    const results = createMistakeBankActor().config.actions!.coachResults;
    const ctx = { db } as unknown as Parameters<typeof results>[0];
    const study: CoachResult = { ...legacyWalk, mode: "study", at: now + 1 };
    const practice = (at: number): CoachResult => ({ ...test, mode: "practice", at, steps: [step({ first: "right" })] });
    await results(ctx, study);
    await results(ctx, { ...study, at: now + 2 });
    await results(ctx, test);
    await results(ctx, practice(now + 20));
    await results(ctx, practice(now + 30));
    await results(ctx, practice(now + 40));
    // The second decision of the first test arrives later under the same time and is added.
    const longer = { ...test, steps: [step({ tries: 2 }), step({ side: "other", first: "right" })] };
    await results(ctx, longer);
    // A rewrite of the first response is ignored.
    await results(ctx, { ...longer, steps: [step({ first: "right" }), step({ side: "other", first: "right" })] });
    await migrateBankSchema(db);
    const rows = await results(ctx);
    expect(rows).toEqual([study, { ...study, at: now + 2 }, longer, practice(now + 20), practice(now + 40)]);
    const ledger = new Map<string, CoachLedger>();
    for (const r of rows) addResult(ledger, coachResult(r)!);
    expect(ledger.get(spot)).toEqual({ study, lastStudy: { ...study, at: now + 2 }, first: longer, latest: practice(now + 40) });
  } finally {
    await db.close();
  }
});

it("reads older walkthroughs as studies after migrating, without losing the first test", async () => {
  const db = openDatabase();
  try {
    // The schema before modes.
    await db.execute(`CREATE TABLE coach_attempts (
      lesson TEXT NOT NULL, completed_at INTEGER NOT NULL, result TEXT NOT NULL,
      PRIMARY KEY (lesson, completed_at))`);
    const legacyTest = { ...legacyWalk, revealed: false, at: now + 10 };
    const legacyRetry = { ...legacyTest, move: true, at: now + 20 };
    const legacyCourse = { ...legacyWalk, id: "race", plan: true, at: now + 5 };
    for (const r of [legacyWalk, legacyTest, legacyRetry, legacyCourse])
      await db.execute(`INSERT INTO coach_attempts VALUES (?, ?, ?)`, r.id, r.at, JSON.stringify(r));
    await migrateBankSchema(db);
    await migrateBankSchema(db);
    const results = createMistakeBankActor().config.actions!.coachResults;
    const ctx = { db } as unknown as Parameters<typeof results>[0];
    const rows = await results(ctx);
    expect(rows).toEqual([legacyWalk, legacyCourse, legacyTest, legacyRetry]);
    const ledger = new Map<string, CoachLedger>();
    for (const r of rows) addResult(ledger, coachResult(r)!);
    expect(ledger.get(spot)).toEqual({ study: legacyWalk, first: legacyTest, latest: legacyRetry });
    // The walkthrough came before the test, so the test is not an unseen score.
    expect(unseenFirst(ledger.get(spot))).toBeNull();
    expect(unseenFirst(ledger.get("race"))).toEqual(legacyCourse);
  } finally {
    await db.close();
  }
});

it("merges reveal-only updates and recognizes an earlier study delivered after the test", () => {
  const ledgers = new Map();
  const attempt = { ...test, startedAt: now - 10 };
  addResult(ledgers, attempt);
  addResult(ledgers, { ...attempt, steps: [step({ revealed: true })] });
  addResult(ledgers, attempt);
  expect(ledgers.get(spot).first.steps[0].revealed).toBe(true);
  addResult(ledgers, { ...legacyWalk, mode: "study", at: now - 5 });
  expect(unseenFirst(ledgers.get(spot))).toBeTruthy();
  addResult(ledgers, { ...legacyWalk, mode: "study", at: now - 20 });
  expect(unseenFirst(ledgers.get(spot))).toBeNull();
  expect(coachResult({ ...attempt, startedAt: attempt.at + 1 })).toBeNull();
});

it("retains the longest valid response when saves overlap", async () => {
  const db = openDatabase();
  try {
    await migrateBankSchema(db);
    const results = createMistakeBankActor().config.actions!.coachResults;
    const ctx = { db } as unknown as Parameters<typeof results>[0];
    const longer = { ...test, steps: [step({ tries: 2 }), step({ side: "other", first: "right" })] };
    await Promise.all([results(ctx, test), results(ctx, longer), results(ctx, {...test, steps: [step({tries: 2})]})]);
    expect(await results(ctx)).toEqual([longer]);
  } finally {
    await db.close();
  }
});
