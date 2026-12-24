import { it, expect } from "vitest";
import { atRisk, warmItem } from "../../src/web/today/board.ts";
import { advance, begin, day, minute, phase, redistribute, schedule, speed, stale, tick } from "../../src/web/today/clock.ts";
import { nextTime } from "../../src/web/today/recap.ts";
import { closed, finish, validBook, type RecordBook } from "../../src/web/today/record.ts";

it("keeps all 30 minutes when material is missing", () => {
  for (const warm of [true, false]) for (const loss of [true, false])
    for (const queue of [true, false]) {
      const blocks = schedule({ warm, queue, loss });
      expect(blocks.reduce((sum, b) => sum + b.duration, 0)).toBe(30 * minute);
      if (queue) expect(blocks.find(b => b.phase === "queue")?.duration).toBe(
        (10 + (warm ? 0 : 2) + (loss ? 0 : 5)) * minute);
      expect(blocks.at(-1)?.phase).toBe("play");
    }
});

it("counts active seconds, persists a pause and moves on without charging the next segment", () => {
  const s = begin(schedule({ warm: true, queue: true, loss: true }), 100);
  s.left = s.blocks[0]!.duration = 3 * minute;
  tick(s, minute);
  s.warmRight = s.warmDone = 2;
  s.paused = true;
  const resumed = JSON.parse(JSON.stringify(s)) as typeof s;
  tick(resumed, 3 * minute);
  expect(resumed.left).toBe(2 * minute);
  expect(speed(resumed)).toBe("2.0");
  resumed.paused = false;
  tick(resumed, 3 * minute);
  expect(resumed.left).toBe(0);
  expect(speed(resumed)).toBe("0.7");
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
  const s = begin(schedule({ warm: true, queue: true, loss: true }), new Date(2026, 5, 1, 23, 50).getTime());
  expect(stale(s, new Date(2026, 5, 2, 0, 20).getTime())).toBe(false);
  expect(stale(s, new Date(2026, 5, 2, 9).getTime())).toBe(true);
  expect(stale(s, new Date(2026, 5, 1, 23, 59).getTime())).toBe(false);
});

it("a session that runs past midnight closes the night, not the next day", () => {
  const at = (day: number, hour: number, minutes = 0) => new Date(2026, 5, day, hour, minutes).getTime();
  const book: RecordBook = { days: [], scores: {}, session: { ...begin([{ phase: "queue", duration: 10 * minute }], at(1, 23, 55)), solved: 1 } };
  expect(closed(book, at(1, 23, 55))).toBe(false);
  finish(book, at(2, 0, 20));
  expect(closed(book, at(2, 0, 21))).toBe(true);
  expect(closed(book, at(2, 8))).toBe(false);
  expect(validBook(book)).toBe(true);
  // One left open yesterday ended when it was left.
  const old: RecordBook = { days: [], scores: {}, session: { ...begin([{ phase: "queue", duration: 10 * minute }], at(1, 20)), solved: 1 } };
  finish(old, old.session!.started);
  expect(closed(old, at(2, 8))).toBe(false);
});

it("closes a session once, adds more training to the same day and forgets one without any work", () => {
  const started = new Date(2026, 5, 1, 18).getTime(), book: RecordBook = { days: [], scores: {} };
  const session = () => begin([{ phase: "queue", duration: 10 * minute }, { phase: "wrap", duration: 2 * minute }], started);
  book.session = session();
  finish(book);
  expect(book).toEqual({ days: [], scores: {} });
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

it("starts the warm-up on another board each day and stops after the last one", () => {
  const warm = Array.from({ length: 20 }, (_, i) => ({ to: String(i) })) as never;
  const d = new Date(2026, 5, 1, 12).getTime(), at = (done: number, days = 0) => warmItem({ warm }, done, d + days * 24 * 60 * minute);
  expect(new Set(Array.from({ length: 20 }, (_, i) => at(i)?.to)).size).toBe(20);
  expect(at(0)).not.toBe(at(0, 1));
  expect(at(20)).toBeUndefined();
});

it("names the habit that the example on the board proves", () => {
  const example = (fen: string, san: string, line: string[]) => ({ fen, san, line, moveNumber: 1, opponent: "x", gameId: "g", ply: 1, clear: 2 });
  // A reply that wins nothing proves nothing, so the general advice for the pattern stays.
  expect(nextTime("hangingPiece", example("4k3/8/8/8/8/2n5/3B4/4K3 b - - 0 1", "Ne4", ["Bg5"]))).toBe("Before you move, check what can be taken for free, theirs or yours.");
  expect(nextTime("hangingPiece", example("4k3/8/8/8/1b6/8/3R4/4K3 w - - 0 1", "Kf1", ["Bxd2"]))).toBe("Before you move, check which of your pieces is under attack.");
  expect(nextTime("mateIn1", example("6k1/5ppp/8/8/8/8/r4PPP/1R4K1 w - - 0 1", "Rc1", ["Ra1", "Rxa1"]))).toContain("look at every check");
  expect(nextTime("fork", null)).toContain("hit two pieces");
});

it("returns unused material time to the next playable block, without extrapolating one quick tap", () => {
  const s = begin(schedule({ warm: true, queue: true, loss: true }), 100);
  tick(s, 1000);
  s.warmRight = s.warmDone = 1;
  expect(speed(s)).toBeNull();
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
