import { it, expect } from "vitest";
import { Chess } from "chess.js";
import { exampleOf, movesOf } from "../../src/actors/bank/today.ts";
import { captureExchange } from "../../src/domain/threats.ts";
import { atRisk, reasonFor } from "../../src/web/today/warmup.ts";
import { answered, AHEAD, startLadder, TOP, validLadder, warmMinutes, type Ladder } from "../../src/web/today/ladder.ts";
import { Questions, type Win } from "../../src/web/today/questions.ts";
import { advance, begin, day, minute, phase, redistribute, schedule, stale, tick } from "../../src/web/today/clock.ts";
import { nextTime } from "../../src/web/today/recap.ts";
import { closed, finish, validBook, type RecordBook } from "../../src/web/today/record.ts";

it("keeps all 30 minutes when material is missing", () => {
  for (const warm of [0, 2, 3]) for (const loss of [true, false])
    for (const queue of [true, false]) {
      const blocks = schedule({ warm, queue, loss });
      expect(blocks.reduce((sum, b) => sum + b.duration, 0)).toBe(30 * minute);
      if (queue) expect(blocks.find(b => b.phase === "queue")?.duration).toBe(
        (10 + (warm ? 0 : 2) + (loss ? 0 : 5)) * minute);
      expect(blocks.at(-1)?.phase).toBe("play");
    }
});

it("takes the time for an opening line from the mistakes, and leaves it to the game when the line was known", () => {
  const blocks = schedule({ warm: 2, queue: true, loss: true, line: true });
  expect(blocks.map(b => [b.phase, b.duration / minute])).toEqual([["warm", 2], ["queue", 7], ["loss", 5], ["line", 3], ["play", 13]]);
  expect(schedule({ warm: 0, queue: false, loss: false, line: true }).reduce((sum, b) => sum + b.duration, 0)).toBe(30 * minute);
  const session = { ...begin(blocks, 100), lines: 1 }, book: RecordBook = { days: [], session };
  expect(validBook(book)).toBe(true);
  expect(validBook({ days: [], session: { ...session, lines: -1 } })).toBe(false);
  finish(book);
  expect(book.last, "a line from memory is practice too").toBeDefined();
});

it("counts active seconds, persists a pause and moves on without charging the next segment", () => {
  const s = begin(schedule({ warm: 2, queue: true, loss: true }), 100);
  s.left = s.blocks[0]!.duration = 3 * minute;
  tick(s, minute);
  s.warmRight = s.warmDone = 2;
  s.paused = true;
  const resumed = JSON.parse(JSON.stringify(s)) as typeof s;
  tick(resumed, 3 * minute);
  expect(resumed.left).toBe(2 * minute);
  resumed.paused = false;
  tick(resumed, 3 * minute);
  expect(resumed.left).toBe(0);
  advance(resumed);
  expect(phase(resumed)).toBe("queue");
  expect(resumed.left).toBe(10 * minute);
});

it("uses local midnight across daylight saving", () => {
  for (const month of [2, 9, 11]) {
    const late = new Date(2026, month, 28, 23, 59, 59, 999).getTime();
    expect(day(late + 1)).toBe(day(late) + 1);
  }
});

it("drops yesterday’s unfinished session, but not one that runs past midnight", () => {
  const s = begin(schedule({ warm: 2, queue: true, loss: true }), new Date(2026, 5, 1, 23, 50).getTime());
  expect(stale(s, new Date(2026, 5, 2, 0, 20).getTime())).toBe(false);
  expect(stale(s, new Date(2026, 5, 2, 9).getTime())).toBe(true);
  expect(stale(s, new Date(2026, 5, 1, 23, 59).getTime())).toBe(false);
});

it("a session that runs past midnight closes the night, not the next day", () => {
  const at = (day: number, hour: number, minutes = 0) => new Date(2026, 5, day, hour, minutes).getTime();
  const book: RecordBook = { days: [], session: { ...begin([{ phase: "queue", duration: 10 * minute }], at(1, 23, 55)), solved: 1 } };
  expect(closed(book, at(1, 23, 55))).toBe(false);
  finish(book, at(2, 0, 20));
  expect(closed(book, at(2, 0, 21))).toBe(true);
  expect(closed(book, at(2, 8))).toBe(false);
  expect(validBook(book)).toBe(true);
  // One left open yesterday ended when it was left.
  const old: RecordBook = { days: [], session: { ...begin([{ phase: "queue", duration: 10 * minute }], at(1, 20)), solved: 1 } };
  finish(old, old.session!.started);
  expect(closed(old, at(2, 8))).toBe(false);
});

it("closes a session once, adds more training to the same day and forgets one without any work", () => {
  const started = new Date(2026, 5, 1, 18).getTime(), book: RecordBook = { days: [] };
  const session = () => begin([{ phase: "queue", duration: 10 * minute }, { phase: "wrap", duration: 2 * minute }], started);
  book.session = session();
  finish(book);
  expect(book).toEqual({ days: [] });
  book.session = { ...session(), solved: 2, missed: 1, finishedGame: "rematch:a" };
  finish(book);
  book.session = { ...session(), started: started + minute, solved: 1 };
  finish(book);
  expect(book.last).toEqual({ solved: 3, missed: 1, warmRight: 0, warmDone: 0, finishedGame: "rematch:a" });
  expect(book.since).toBe(started + minute);
  expect(validBook(book)).toBe(true);
  // A session saved before the closing screen still holds a wrap-up step. It ends there.
  const old = session();
  advance(old);
  expect(phase(old)).toBeUndefined();
});

const quick = (ladder: Ladder, right: boolean) => answered(ladder, "b" + ladder.seen.length, right, 1000);
it("takes a strong player with a low rating to the hard boards within seven answers, and lets a struggling one down again", () => {
  let ladder = startLadder(400);
  expect(ladder.step).toBe(0);
  for (let i = 0; i < 6; i++) ladder = quick(ladder, true);
  expect(ladder.step).toBe(TOP);
  // One slip costs nothing, two of three do.
  ladder = quick(quick(ladder, false), true);
  expect(ladder.step).toBe(TOP);
  ladder = quick(ladder, false);
  expect(ladder.step).toBe(TOP - 1);
  // The place is found now, so going up takes three quick answers. Slow ones stay where they are.
  ladder = quick(quick(ladder, true), true);
  expect(ladder.step).toBe(TOP - 1);
  expect(quick(ladder, true).step).toBe(TOP);
  expect(answered(ladder, "x", true, 60_000).step).toBe(TOP - 1);
  // Failing on hard boards takes long, so it goes down faster there.
  expect(quick(quick(startLadder(1900), false), false).step).toBe(2);
  expect(quick(quick(startLadder(1400), false), false).step).toBe(1);
  for (let i = 0; i < 20; i++) ladder = quick(ladder, false);
  expect(ladder.step).toBe(0);
  expect(validLadder(ladder)).toBe(true);
});

it("starts from the rating and remembers the step, and still reads a book from before", () => {
  expect([null, 450, 800, 1400, 1900].map(rating => startLadder(rating).step)).toEqual([0, 0, 1, 2, 4]);
  expect([0, 2, 4, TOP].map(warmMinutes)).toEqual([2, 2, 3, 3]);
  expect(validBook({ days: [1], warm: quick(startLadder(1900), true) })).toBe(true);
  expect(validBook({ days: [1], scores: { 1: "2.5" } } as RecordBook)).toBe(true);
  expect(validBook({ days: [1], warm: { ...startLadder(400), step: TOP + 1 } })).toBe(false);
});

// Two games with trades, pins and pieces left hanging.
const games = [
  "e4 e5 Nf3 Nc6 Bc4 Nd4 Nxe5 Qg5 Nxf7 Qxg2 Rf1 Qxe4+ Be2 Nf3#",
  "d4 d5 c4 e6 Nc3 Nf6 Bg5 Be7 e3 O-O Nf3 Nbd7 Rc1 c6 Bd3 dxc4 Bxc4 Nd5 Bxe7 Qxe7 O-O Nxc3 Rxc3 e5 dxe5 Nxe5 Nxe5 Qxe5 f4 Qe4 Qe2 Bf5 Bd3 Qd5 e4 Qd4+ Kh1 Rfe8 Rc4 Qd7 exf5 Rxe2 Bxe2 Re8 Bf3 Qd2",
  "e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 g6 Be3 Ng4 Bb5+ Bd7 Qxg4 Bg7 Nd5 O-O Bxd7 Nxd7 Nxe7+ Kh8 Nec6 bxc6 Nxc6 Qc7 Qxd7 Qxd7 Ne7 Rfe8 Nd5 Rxe4 O-O-O Qa4 a3 Rxe3 fxe3 Bxb2+ Kxb2 Qd4+",
].map(line => ({ color: "white" as const, sans: line.split(" ") }));

it("claims only what chess.js proves: one piece can be won, or none", () => {
  const questions = new Questions({ games, avoid: [] }, 1);
  let boards = 0;
  AHEAD.forEach((ahead, step) => {
    for (const q of questions.count(step)) {
      boards++;
      const board = new Chess(q.fen);
      if (q.kind === "attack") { expect(q.targets.length).toBeGreaterThan(0); continue; }
      expect(step === TOP ? [ahead! - 1, ahead] : [ahead]).toContain(q.line.length);
      for (const move of q.line) board.move(move.san);
      if (q.line.length) expect(board.fen()).toBe(q.end);
      const end = new Chess(q.end), captures = end.moves({ verbose: true }).filter(m => m.captured);
      expect(end.turn() === q.owner).toBe(q.by === "you");
      const won = new Set(captures.filter(m => captureExchange(end, m) > 0).map(m => m.to));
      expect([...won]).toEqual(q.answer ? [q.answer.to] : []);
      expect(q.all.map(t => t.from + t.to + t.gain).sort()).toEqual(captures.map(m => m.from + m.to + captureExchange(end, m)).sort());
      expect(end.moves().some(san => san.endsWith("#"))).toBe(false);
      // There is always a second piece to be tempted by.
      expect(new Set(captures.map(m => m.to)).size).toBeGreaterThan(1);
    }
  });
  expect(boards).toBeGreaterThan(15);
}, 30_000);

it("never shows a position that still waits in practice, not even on the way", () => {
  const all = new Questions({ games, avoid: [] }, 1), keys = (q: Win) => [q.fen, ...q.line.map(m => m.after)].map(fen => fen.split(" ").slice(0, 4).join(" "));
  const deep = all.count(3).concat(all.count(4)).filter(q => q.kind === "win");
  expect(deep.length).toBeGreaterThan(0);
  const waiting = keys(deep[0]!).at(-1)!;
  const rest = new Questions({ games, avoid: [waiting] }, 1);
  for (const step of [1, 2, 3, 4, 5, 6]) for (const q of rest.count(step)) if (q.kind === "win") expect(keys(q)).not.toContain(waiting);
}, 30_000);

it("gives another board each time, keeps the prepared one, and stops when none is left", async () => {
  const questions = new Questions({ games: games.slice(2), avoid: [] }, 3), shown = new Set<string>(), count = new Set(questions.count(1).map(q => q.id)).size;
  const first = await questions.prepare(1, shown);
  expect(await questions.take(1, shown)).toBe(first);
  for (let q = first; q; q = await questions.take(1, shown)) {
    expect(shown.has(q.id)).toBe(false);
    shown.add(q.id);
  }
  expect(shown.size).toBe(count);
});

it("reads only the moves of a saved game", () => {
  expect(movesOf('[Event "x"]\n[Site "1. e4"]\n\n1. e4 {[%clk 0:03:00]} 1... e5 {[%clk 0:02:59]} 2. Nf3! $1 (2. f4 exf4) Nc6 1-0')).toEqual(["e4", "e5", "Nf3", "Nc6"]);
  expect(movesOf('[SetUp "1"]\n[FEN "4k3/8/8/8/8/8/8/4K2R w K - 0 1"]\n\n1. Rh8+ *')).toEqual([]);
});

it("says why a piece is lost, or which guard holds it", () => {
  // The bishop can take a loose knight or a pawn that the king guards.
  const end = "4k3/8/8/3n4/8/1B6/8/4K3 w - - 0 1", all = [{ from: "b3", to: "d5", piece: "b", captured: "n", gain: 300 }];
  expect(reasonFor({ end, all, by: "you" } as unknown as Win, "d5").text).toBe("You can win their knight on d5. Nothing guards it.");
  const held = "4k3/8/4p3/3n4/8/1B6/8/4K3 w - - 0 1", trade = [{ from: "b3", to: "d5", piece: "b", captured: "n", gain: 0 }];
  expect(reasonFor({ end: held, all: trade, by: "they" } as unknown as Win, "d5")).toMatchObject({ guard: { from: "e6" }, text: "The knight on d5 is guarded. That is only a trade." });
  expect(reasonFor({ end, all, by: "you", line: [] } as unknown as Win, "a1").text).toBe("a1 is empty.");
  expect(reasonFor({ end, all, by: "you", line: [] } as unknown as Win, "e8").text).toBe("You can’t take the king on e8.");
});

it("names the habit that the example on the board proves", () => {
  const example = (fen: string, san: string, line: string[]) => ({ fen, san, line, moveNumber: 1, opponent: "x", gameId: "g", ply: 1, clear: 2 });
  // A reply that wins nothing proves nothing, so the general advice for the pattern stays.
  expect(nextTime("hangingPiece", example("4k3/8/8/8/8/2n5/3B4/4K3 b - - 0 1", "Ne4", ["Bg5"]))).toBe("Before you move, check what can be taken for free, theirs or yours.");
  expect(nextTime("hangingPiece", example("4k3/8/8/8/1b6/8/3R4/4K3 w - - 0 1", "Kf1", ["Bxd2"]))).toBe("Before you move, check which of your pieces is under attack.");
  expect(nextTime("mateIn1", example("6k1/5ppp/8/8/8/8/r4PPP/1R4K1 w - - 0 1", "Rc1", ["Ra1", "Rxa1"]))).toContain("look at every check");
  expect(nextTime("fork", null)).toContain("hit two pieces");
});

it("returns unused material time to the next playable block", () => {
  const s = begin(schedule({ warm: 2, queue: true, loss: true }), 100);
  tick(s, 1000);
  s.warmRight = s.warmDone = 1;
  redistribute(s);
  advance(s);
  expect(s.left).toBe(12 * minute - 1000);
  redistribute(s);
  advance(s);
  advance(s);
  expect(s.left).toBe(25 * minute - 1000);
});

it("names the attacked pieces that would really be lost, not every attacked piece", () => {
  // The e5 pawn hits a bishop and a pawn guarded by the queen, pawn and knight.
  expect(atRisk("r2qkbnr/ppp3pp/2n2p2/3pp3/3P1B2/3QPN2/PPP2PPP/RN2K2R w KQkq - 0 7", "e5", ["f4", "d4"])).toEqual(["f4"]);
  // The guarded knight is only a trade. The loose pawn is not.
  expect(atRisk("4k3/8/8/3n4/5N2/4P3/8/4K3 w - - 0 1", "d5", ["f4", "e3"])).toEqual(["e3"]);
});

it("closes two evenings in a row with different advice, and keeps the last one for the next start", () => {
  // A bishop on b4 looks at c3: the king leaves it unguarded, or it simply stays under attack.
  const left = { fen: "4k3/8/8/8/1b6/2N5/3K4/8 w - - 0 8", san: "Ke2", line: ["Bxc3"], clear: 2 };
  const ignored = { fen: "4k3/8/8/8/1b6/2N5/7P/6K1 w - - 0 8", san: "h3", line: ["Bxc3"], clear: 2 };
  const advice = (day: number, examples = [left, left, ignored, ignored]) => {
    const e = exampleOf(examples, day)!;
    return nextTime("hangingPiece", { ...e, gameId: "g", ply: 14, moveNumber: 8, opponent: "rival" });
  };
  expect(advice(1)).not.toBe(advice(2));
  expect(advice(1)).toBe(advice(3));
  expect(exampleOf([], 1)).toBeNull();

  const now = new Date(2026, 0, 1, 20).getTime();
  const book: RecordBook = { days: [], last: { solved: 1, missed: 0, warmRight: 0, warmDone: 0, habit: advice(1) }, since: now };
  expect(validBook(JSON.parse(JSON.stringify(book)))).toBe(true);
  expect(validBook({ ...book, last: { ...book.last!, habit: 5 as never } })).toBe(false);
});
