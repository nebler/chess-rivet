import { Chess } from "chess.js";
import { expect, it } from "vitest";
import { gamePractice, isReady, practiceIndex, readyPositions, seenBy, type PracticeCache } from "../../src/actors/bank/practice.ts";
import { hasPoint, isPlain, isTrainableMoment, playedMovePasses, teaches, wasWinning } from "../../src/puzzles/eligibility.ts";
import { DrillStore } from "../../src/actors/bank/drills.ts";
import { migrateBankSchema } from "../../src/actors/bank/schema.ts";
import { BankStore } from "../../src/actors/bank/store.ts";
import { DAY } from "../../src/domain/recall.ts";
import { judgeMove } from "../../src/drill/judge.ts";
import { getPlayerProgress } from "../../src/progress/query.ts";
import { open } from "../drill/sqlite.ts";

/** A review is ready all of its day, for a player who sits down earlier than yesterday. */
const early = (due: number) => new Date(due).setHours(0, 0, 0, 0);
const now = Date.parse("2026-12-10T12:00Z");
const board = new Chess();
const played = board.move("Nh3");
const game = {
  gameId: "rematch:example", provider: "rematch", externalId: "example", pgnHash: "abc123", pgn: board.pgn(),
  playedAt: now / 1000, color: "white", result: "loss", termination: "resigned", rated: false,
  timeControl: "-", timeClass: null, myRating: 800, opponentRating: 800, opponent: "Test", opening: "", url: "",
} as const;
const id = game.gameId + ":ply:0";
async function fixture() {
  const sql = open(":memory:");
  await migrateBankSchema(sql);
  const store = new BankStore(sql), drills = new DrillStore(sql);
  const progress = (at = now, profileId = "first") =>
    getPlayerProgress(sql, { now: at, profileId, playerId: "owner", games: 1, weeks: 1 });
  const review = async (profileId: string, pv = ["e2e4"]) => {
    await store.importGame(game, profileId, now);
    await store.enqueueReview(game.gameId, profileId);
    const claim = await store.claimReviewSlice({ gameId: game.gameId, profileId, profileFingerprint: "recorded", now, leaseMs: 1000 });
    const data = { ...claim!.review, totalSteps: 2, leaseUntil: 0 };
    await store.checkpointReviewSlice({ ...data, nextCursor: 2, evaluations: [
      { stepKey: "ply:0", fen: played.before, eval: { cp: 0, mate: false, pv }, evaluatedAt: now },
      { stepKey: "ply:1", fen: played.after, eval: { cp: 500, mate: false, pv: ["e7e5"] }, evaluatedAt: now },
    ] });
    expect(await store.commitReviewMoments({ ...data, moments: [], now })).toBe(true);
  };
  return { sql, drills, review, progress };
}

it("grades a scan-only mistake, spaces misses and hints, and carries a clean solve across profiles", async () => {
  const { sql, review, progress, drills } = await fixture();
  try {
    await review("first");
    expect(await progress()).toMatchObject({ totals: { moments: 0 }, ownPractice: { waiting: 1, learning: 0, fixed: 0, nextMomentId: id } });
    expect(await sql.execute("SELECT id FROM drill_assignments")).toHaveLength(0);
    const answer = async (at: number, move: string, hinted = false) => {
      const { assignment } = await drills.forMoment(at, "first", id);
      expect(assignment).toMatchObject({ source: "own", fen: played.before, clearAnswer: false, context: { momentId: id, playedSan: "Nh3" } });
      const input = { assignmentId: assignment!.id, attemptId: String(at), move, square: null, hinted };
      return drills.submit(input, () => at, position => judgeMove(position, input, {
        defaultProfileFingerprint: "recorded",
        evaluate: async request => ({ cp: request.searchMove ? -500 : 0, mate: false, pv: [request.searchMove ?? "e2e4"] }),
      }));
    };
    expect(await answer(now, "g1h3")).toMatchObject({ status: "graded", movePassed: false, clean: false });
    expect((await progress(early(now + DAY) - 1)).ownPractice).toEqual({ waiting: 1, learning: 0, fixed: 0, nextMomentId: null, retryAt: now + DAY });
    expect((await progress(early(now + DAY))).ownPractice?.nextMomentId).toBe(id);
    // The player is told why the board is back.
    expect((await drills.forMoment(now + DAY, "first", id)).assignment).toMatchObject({ context: { last: { at: now, solved: false } } });
    expect(await answer(now + DAY, "e2e4", true)).toMatchObject({ status: "graded", clean: false });
    expect((await progress(now + DAY)).ownPractice).toMatchObject({ waiting: 1, learning: 0, fixed: 0, retryAt: now + 2 * DAY });
    expect(await answer(now + 2 * DAY, "e2e4")).toMatchObject({ status: "graded", clean: true });
    await drills.nextAlarm(now + 5 * DAY, "first");
    await review("second");
    expect((await progress(now + 5 * DAY, "second")).ownPractice).toEqual({ waiting: 0, learning: 1, fixed: 0, nextMomentId: id });
    // A legacy database with a pruned assignment has only the receipt.
    await sql.execute("UPDATE drills SET streak=0");
    await sql.execute("ALTER TABLE drills DROP COLUMN solved");
    await migrateBankSchema(sql);
    expect((await progress(now + 3 * DAY, "second")).ownPractice?.learning).toBe(1);
    let at = now + 2 * DAY;
    expect((await progress(at, "second")).ownPractice?.retryAt).toBe(at + DAY);
    expect(await answer(at + 1, "e2e4")).toMatchObject({ clean: true });
    // An older row stands one step lower than a solve does now, and keeps the check it was promised.
    for (const days of [1, 3, 7]) {
      at += days * DAY;
      expect((await progress(early(at) - 1, "second")).ownPractice).toEqual({ waiting: 0, learning: 1, fixed: 0, nextMomentId: null, retryAt: at });
      expect((await progress(at, "second")).ownPractice?.nextMomentId).toBe(id);
      expect(await answer(at, "e2e4")).toMatchObject({ clean: true });
    }
    expect((await progress(at, "second")).ownPractice).toEqual({ waiting: 0, learning: 0, fixed: 1, nextMomentId: null });
    expect(await answer(++at, "g1h3")).toMatchObject({ clean: false });
    expect((await progress(at, "second")).ownPractice).toEqual({ waiting: 0, learning: 1, fixed: 0, nextMomentId: null, retryAt: at + DAY });
    const { assignment } = await drills.forMoment(at, "second", id);
    await sql.execute("UPDATE games SET pgn_hash='different'");
    expect(await drills.submit({ assignmentId: assignment!.id, attemptId: "stale", move: "e2e4", square: null },
      () => at, async () => { throw Error("Stale PGN"); })).toEqual({ status: "expired" });
  } finally { await sql.close(); }
});

it("rejects the original move even when its evaluation is within tolerance", async () => {
  const { sql, drills, progress } = await fixture();
  try {
    const store = new BankStore(sql);
    const board = new Chess("6k1/5ppp/8/8/8/8/5PPP/4R1K1 w - - 0 23");
    const original = board.move("Re2");
    const pgn = board.pgn(), profileId = "first";
    await store.importGame({ ...game, pgn }, profileId, now);
    await store.enqueueReview(game.gameId, profileId);
    const claim = await store.claimReviewSlice({ gameId: game.gameId, profileId, now, leaseMs: 1000 });
    const data = { ...claim!.review, totalSteps: 2, leaseUntil: 0 };
    const best = { cp: 9999, mate: true, mateIn: 1, pv: ["e1e8"] };
    await store.checkpointReviewSlice({ ...data, nextCursor: 2, evaluations: [
      { stepKey: "ply:0", fen: original.before, eval: best, evaluatedAt: now },
      { stepKey: "ply:1", fen: original.after, eval: { cp: -1500, mate: false, pv: ["g8f8"] }, evaluatedAt: now },
    ] });
    await store.commitReviewMoments({ ...data, moments: [], now });
    const [moment] = await gamePractice(sql, game.gameId, profileId);
    expect(moment?.bestSan).toBe("Re8#");
    const verdict = await judgeMove({ ...moment!, pgn, fingerprint: null }, {
      move: original.lan, square: null, assignmentId: "example", attemptId: "example",
    }, { evaluate: async request => request.searchMove ? { cp: 1500, mate: false, pv: [original.lan] } : best });
    expect(verdict).toMatchObject({ status: "graded", movePassed: false, candidateLine: [{ san: "Re2" }, { san: "Kf8" }] });
    expect(playedMovePasses(moment!)).toBe(true);
    expect(isTrainableMoment(moment!)).toBe(false);
    expect((await progress()).ownPractice?.waiting).toBe(0);
    expect((await drills.forMoment(now, profileId, id)).assignment).toBeNull();
  } finally { await sql.close(); }
});

it("never awards a clean solve for the game move even if a fresh search prefers it", async () => {
  const { sql, drills, review, progress } = await fixture();
  try {
    await review("first");
    for (const [move, passed] of [[played.lan, false], ["e2e4", true]] as const) {
      const { assignment } = await drills.forMoment(now, "first", id);
      const input = { assignmentId: assignment!.id, attemptId: move, move, square: null };
      const receipt = await drills.submit(input, () => now, position => judgeMove(position, input, {
        defaultProfileFingerprint: "recorded",
        evaluate: async () => ({ cp: 0, mate: false, pv: [played.lan] }),
      }));
      expect(receipt).toMatchObject({ status: "graded", movePassed: passed, clean: passed });
      expect((await progress()).ownPractice?.learning).toBe(Number(passed));
    }
    // A pre-migration miss reset the streak, but an older solve still belongs to this position.
    await sql.execute("UPDATE drills SET streak=0, due_at=?", now + 1);
    await sql.execute("ALTER TABLE drills DROP COLUMN solved");
    await migrateBankSchema(sql);
    expect((await progress()).ownPractice).toMatchObject({ waiting: 0, learning: 1, fixed: 0 });
  } finally { await sql.close(); }
});

it("reads the scan once per committed revision, outside the progress transaction", async () => {
  const { sql, review } = await fixture();
  try {
    await review("first");
    let snapshot: Awaited<ReturnType<PracticeCache["readCached"]>> = null;
    const disk: PracticeCache = {
      version: "test", readCached: async () => snapshot,
      storeCached: async (_, data) => { snapshot = data; },
    };
    const load = (bank: object) => getPlayerProgress(sql, {
      now, profileId: "first", playerId: "owner", games: 1, weeks: 1,
    }, bank, disk);
    let inTransaction = false, reads = 0;
    const { transaction, execute } = sql;
    sql.transaction = callback => transaction(async tx => {
      inTransaction = true;
      try { return await callback(tx); } finally { inTransaction = false; }
    });
    sql.execute = (query, ...values) => {
      if (query.includes("FROM evaluations")) {
        expect(inTransaction).toBe(false);
        reads++;
      }
      return execute(query, ...values);
    };
    await load(sql);
    await load(sql);
    expect((await load({})).ownPractice?.waiting).toBe(1);
    expect(reads).toBe(1);
    await sql.execute("UPDATE reviews SET fence=fence+1");
    await load({});
    expect(reads).toBe(2);
  } finally { await sql.close(); }
});

it("keeps the queue usable when a stored PGN cannot be parsed", async () => {
  const { sql, review, progress, drills } = await fixture();
  try {
    await review("first");
    await sql.execute("UPDATE games SET pgn='1. Nh9'");
    expect((await progress(now)).ownPractice?.waiting).toBe(0);
    expect((await drills.forMoment(now, "first", id)).assignment).toBeNull();
  } finally { await sql.close(); }
});

it("does not offer an illegal or missing first move", async () => {
  const { sql, review, progress, drills } = await fixture();
  try {
    for (const [profile, pv] of [["bad", ["e2e6"]], ["empty", []], ["original", [played.lan]]] as const) {
      await review(profile, [...pv]);
      expect((await progress(now, profile)).ownPractice?.waiting).toBe(0);
      expect((await drills.forMoment(now, profile, id)).assignment).toBeNull();
    }
  } finally { await sql.close(); }
});

it("plans and grades scan-only boards through Daily, then shares the exact position with Coach", async () => {
  const { sql, drills, review, progress } = await fixture();
  try {
    await review("first");
    const { assignment } = await drills.next(now, "first");
    expect(assignment).toMatchObject({ source: "own", context: { momentId: id } });
    const input = { assignmentId: assignment!.id, attemptId: "daily", move: "e2e4", square: null };
    expect(await drills.submit(input, () => now, pos => judgeMove(pos, input, {
      defaultProfileFingerprint: "recorded", evaluate: async () => { throw Error("Stored solution"); },
    }))).toMatchObject({ status: "graded", clean: true });
    expect((await progress()).ownPractice?.retryAt).toBe(now + 3 * DAY);
    async function recall(at: number, extra = {}) {
      const lesson = "spot:left-hanging:abc123:0";
      const r = { id: lesson, of: lesson, at, seconds: 2, plan: false, move: true, finish: null, hint: false,
        revealed: false, mode: "recall", steps: [{ side: "own", kind: "move", first: "right", hint: false,
          revealed: false, tries: 1 }], ...extra };
      await sql.execute("INSERT INTO coach_attempts VALUES (?, ?, ?, 'recall')", lesson, at, JSON.stringify(r));
    }
    await recall(now + 3 * DAY, { pending: true });
    expect((await progress(now + 3 * DAY)).ownPractice?.nextMomentId).toBe(id);
    await recall(now + 3 * DAY + 1);
    expect((await progress(now + 3 * DAY + 1)).ownPractice?.retryAt).toBe(now + 10 * DAY + 1);
    await recall(now + 10 * DAY + 1);
    const fixed = await progress(now + 10 * DAY + 1);
    expect(fixed.ownPractice?.fixed).toBe(1);
    expect(fixed.practiceByTheme).toContainEqual({ theme: "hangingPiece", attempts: 2, clean: 2 });
    expect((await drills.next(now + 30 * DAY, "first")).due).toBe(0);
  } finally { await sql.close(); }
});

it("reports cold index progress but never returns partial queue counts", async () => {
  const { sql, review } = await fixture();
  try {
    await review("first");
    for (let i = 0; i < 4; i++) {
      // Distinct games can have identical boards, and must be deduplicated.
      const store = new BankStore(sql);
      const gameId = "rematch:copy-" + i;
      await store.importGame({ ...game, gameId, externalId: "copy-" + i }, "first", now);
      await store.enqueueReview(gameId, "first");
      const claim = await store.claimReviewSlice({ gameId, profileId: "first", now, leaseMs: 1000 });
      const data = { ...claim!.review, totalSteps: 2, leaseUntil: 0 };
      await store.checkpointReviewSlice({ ...data, nextCursor: 2, evaluations: [
        { stepKey: "ply:0", fen: played.before, eval: { cp: 0, mate: false, pv: ["e2e4"] }, evaluatedAt: now },
        { stepKey: "ply:1", fen: played.after, eval: { cp: 500, mate: false, pv: ["e7e5"] }, evaluatedAt: now },
      ] });
      await store.commitReviewMoments({ ...data, moments: [], now });
    }
    const { todayPlan } = await import("../../src/actors/bank/today.ts");
    const disk: PracticeCache = { version: "fixture", async readCached() { return null; },
      async storeCached(_, games) { saved.push(Object.keys(games).length); } };
    const saved: number[] = [];
    const plan = () => todayPlan(sql, sql, { playerId: "owner", profileId: "first", selection: "blitz", since: 0, now }, disk);
    expect(await plan()).toEqual({ pending: true, checked: 3, total: 5 });
    expect(await plan()).toMatchObject({ pending: false, ownPractice: { waiting: 1 },
      // The browser makes the warm-up from the moves, and leaves out the board that waits in practice.
      warm: { games: Array.from({ length: 5 }, () => ({ color: "white" })), avoid: [new Chess().fen().split(" ").slice(0, 4).join(" ")] } });
    await plan();
    // The first slice and the whole list. In between at most every two seconds, because the file holds every game.
    expect(saved).toEqual([3, 5]);
  } finally { await sql.close(); }
});

it("tells a mistake the board can explain from one that is only a number", () => {
  const steps = (...sans: string[]) => sans.map(san => ({ san }));
  const moment = (fen: string, playedSan: string, bestLine: string[], punishLine: string[]) =>
    ({ fen, playedSan, bestSan: bestLine[0]!, evidence: { bestLine: steps(...bestLine), punishLine: steps(...punishLine) } }) as never;
  const start = new Chess().fen(), mate = "6k1/5ppp/8/8/8/8/5PPP/4R1K1 w - - 0 23";
  const quiet = moment(start, "Nh3", ["e4", "e5"], ["e5", "Ng1"]);
  expect([hasPoint(quiet), wasWinning(quiet)]).toEqual([false, false]);
  const missed = moment(mate, "Re2", ["Re8#"], ["Kf8"]);
  expect([hasPoint(missed), wasWinning(missed)]).toEqual([true, true]);
  // A lost knight can be shown, but there was nothing to win against the clock.
  const lost = moment("4k3/8/8/3p4/8/2N5/8/4K3 w - - 0 1", "Ne4", ["Ke2"], ["dxe4"]);
  expect([hasPoint(lost), wasWinning(lost)]).toEqual([true, false]);
  expect([quiet, missed, lost].map(isPlain)).toEqual([false, true, true]);
});

it("gives a strong player the hard mistakes and keeps the plain ones for last", () => {
  // Only where the game was open and the move changed it, and never for a beginner.
  expect([0, 1, 2, 3].map(level => teaches(true, 60, 20, level as never))).toEqual([false, false, true, true]);
  expect([teaches(true, 60, 5, 3), teaches(true, 10, 20, 3), teaches(false, 60, 5, 0)]).toEqual([false, false, true]);
  const items = [
    { fen: "plain", clear: true, plain: true, hard: false, deep: false }, { fen: "deep", clear: false, plain: false, hard: true, deep: true },
    { fen: "number", clear: false, plain: false, hard: true, deep: false }, { fen: "lesson", clear: true, plain: false, hard: false, deep: false },
  ].map(item => ({ ...item, momentId: item.fen })) as never;
  expect(seenBy(items, 1)).toBe(items);
  expect(seenBy(items, 2).map(({ clear, hard }) => [clear, hard])).toEqual([[false, false], [true, false], [false, true], [true, false]]);
  expect(seenBy(items, 2)).toBe(seenBy(items, 3));
});

it("brings a miss back the next morning, but not the same evening", () => {
  const at = (day: number, hour: number) => new Date(2026, 11, day, hour).getTime();
  const missed = (when: number) => ({ at: when, streak: 0, solved: false });
  expect(isReady(missed(at(10, 21)), at(11, 8))).toBe(true);
  expect(isReady(missed(at(10, 8)), at(10, 21))).toBe(false);
  // Around midnight one sitting is still one sitting.
  expect(isReady(missed(at(10, 23)), at(11, 1))).toBe(false);
});

it("keeps new mistakes coming between the ones that return, and lets misses go first", () => {
  type Known = { at: number; streak: number; solved: boolean };
  const known = new Map<string, Known>();
  const order = (misses: number, solves: number) => {
    known.clear();
    for (let i = 0; i < misses; i++) known.set("miss" + i, { at: now - 2 * DAY + i, streak: 0, solved: false });
    for (let i = 0; i < solves; i++) known.set("solve" + i, { at: now - 9 * DAY + i, streak: 2, solved: true });
    const positions = [...["new0", "new1", "new2"], ...known.keys()].map(fen => ({ fen, momentId: fen }));
    const history = Object.assign((fen: string) => known.get(fen), { entries: known });
    return readyPositions(positions as never, history, now).map(r => r.item.momentId);
  };
  expect(order(2, 5)).toEqual(["miss0", "miss1", "solve0", "new0", "solve1", "solve2", "solve3", "new1", "solve4", "new2"]);
  // Too many misses for one day: nothing new on top, but a solved one still gets its check.
  expect(order(9, 1)).toEqual(["miss0", "miss1", "miss2", "solve0", "miss3", "miss4", "miss5", "new0", "miss6", "miss7", "miss8", "new1", "new2"]);
});

it("leaves out a mistake nobody can explain, unless it was tried before or there is nothing else", () => {
  const known = new Map([["tried", { at: now - 2 * DAY, streak: 0, solved: false }]]);
  const history = Object.assign((fen: string) => known.get(fen), { entries: known });
  const order = (...names: string[]) => readyPositions(names.map(fen => ({ fen, momentId: fen, hard: fen !== "clear" })) as never, history, now).map(r => r.item.momentId);
  expect(order("clear", "hard", "tried")).toEqual(["tried", "clear"]);
  expect(order("hard")).toEqual(["hard"]);
});

it("does not bring the same loss back as the lesson every day", async () => {
  const { sql, drills } = await fixture();
  try {
    const store = new BankStore(sql), { todayPlan } = await import("../../src/actors/bank/today.ts");
    // The newest loss turns on a move no beginner can see through. It is not the lesson.
    for (const [name, san, days] of [["old", "a4", 2], ["new", "h4", 1], ["hard", "Nh3", 0.5]] as const) {
      const board = new Chess(), move = board.move(san), gameId = "chesscom:live/" + name;
      await store.importGame({ ...game, gameId, externalId: name, pgnHash: name, pgn: board.pgn(), provider: "chesscom", rated: true,
        timeClass: "blitz", playedAt: now / 1000 - days * 86_400 }, "first", now);
      await store.enqueueReview(gameId, "first");
      const claim = await store.claimReviewSlice({ gameId, profileId: "first", now, leaseMs: 1000 });
      const data = { ...claim!.review, totalSteps: 2, leaseUntil: 0 };
      await store.checkpointReviewSlice({ ...data, nextCursor: 2, evaluations: [
        { stepKey: "ply:0", fen: move.before, eval: { cp: 0, mate: false, pv: ["e2e4"] }, evaluatedAt: now },
        { stepKey: "ply:1", fen: move.after, eval: { cp: 500, mate: false, pv: ["e7e5"] }, evaluatedAt: now },
      ] });
      await store.commitReviewMoments({ ...data, moments: [], now });
    }
    const lesson = async (at: number) => {
      const plan = await todayPlan(sql, sql, { playerId: "owner", profileId: "first", selection: "blitz", since: 0, now: at });
      return !plan.pending && plan.lesson?.san;
    };
    expect(await lesson(now)).toBe("h4");
    const { assignment } = await drills.forMoment(now, "first", "chesscom:live/new:ply:0");
    const input = { assignmentId: assignment!.id, attemptId: "solve", move: "e2e4", square: null };
    await drills.submit(input, () => now, position => judgeMove(position, input, {
      defaultProfileFingerprint: "recorded", evaluate: async () => { throw Error("Stored solution"); } }));
    // All games start from one board, so none is new. It is a lesson again only when it is due and nothing new is left.
    expect(await lesson(now + 60_000)).toBeUndefined();
    expect(await lesson(now + DAY)).toBeUndefined();
    expect(await lesson(now + 3 * DAY)).toBe("h4");
  } finally { await sql.close(); }
});

it("reads the newest 200 games of a kind, and an older one only when it was practised", async () => {
  const { sql, review } = await fixture();
  try {
    await review("first");
    const copy = async (table: string, i: number) => {
      const [row] = await sql.execute(`SELECT * FROM ${table} WHERE game_id=?`, game.gameId);
      const next = { ...row, game_id: "rematch:newer" + i, ...(table === "games" && { external_id: "newer" + i, played_at: game.playedAt + i }) } as Record<string, unknown>;
      const names = Object.keys(next);
      await sql.execute(`INSERT INTO ${table} (${names}) VALUES (${names.map(() => "?")})`, ...Object.values(next));
    };
    for (let i = 1; i <= 200; i++) { await copy("games", i); await copy("reviews", i); }
    const read = async () => (await practiceIndex(sql, {}, "owner", "first"))!.reviewed.map(one => one.gameId);
    expect(await read()).toHaveLength(200);
    expect(await read()).not.toContain(game.gameId);
    await sql.execute("INSERT INTO drills (moment_id, revision_id, due_at, generation) VALUES (?, 'abc123:first', 1, 1)", id);
    expect(await read()).toHaveLength(201);
  } finally { sql.close(); }
});
