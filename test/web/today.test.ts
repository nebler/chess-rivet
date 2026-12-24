import { it, expect } from "vitest";
import { atRisk } from "../../src/web/today/board.ts";
import { advance, begin, day, minute, phase, redistribute, schedule, speed, streak, tick } from "../../src/web/today/clock.ts";

it("keeps all 30 minutes when material is missing, with or without a guide", () => {
  for (const warm of [true, false]) for (const loss of [true, false])
    for (const queue of [true, false]) for (const guide of [true, false]) {
      const blocks = schedule({ warm, queue, loss, guide });
      expect(blocks.reduce((sum, b) => sum + b.duration, 0)).toBe(30 * minute);
      if (queue) expect(blocks.find(b => b.phase === "queue")?.duration).toBe(
        (10 + (warm ? 0 : 3) + (loss ? 0 : 5) - (guide ? 4 : 0)) * minute);
      expect(blocks.at(-1)?.phase).toBe("wrap");
    }
});

it("counts active seconds, persists a pause and moves on without charging the next segment", () => {
  const s = begin(schedule({ warm: true, queue: true, loss: true, guide: false }), 100);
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

it("counts one practice day per date and keeps yesterday’s streak until midnight", () => {
  const d = day();
  expect(streak([d, d, d - 1, d - 3])).toBe(2);
  expect(streak([d - 1, d - 2])).toBe(2);
  expect(streak([d - 2])).toBe(0);
});

it("uses local midnight for history and consecutive dates across daylight saving", () => {
  for (const month of [2, 9, 11]) {
    const late = new Date(2026, month, 28, 23, 59, 59, 999).getTime();
    const morning = new Date(2026, month, 30, 0).getTime();
    expect(day(late + 1)).toBe(day(late) + 1);
    expect(streak([day(late), day(late + 1)], morning)).toBe(2);
  }
});

it("returns unused material time to the next playable block, without extrapolating one quick tap", () => {
  const s = begin(schedule({ warm: true, queue: true, loss: true, guide: false }), 100);
  tick(s, 1000);
  s.warmRight = s.warmDone = 1;
  expect(speed(s)).toBeNull();
  redistribute(s);
  advance(s);
  expect(s.left).toBe(13 * minute - 1000);
  redistribute(s);
  advance(s);
  advance(s);
  expect(s.left).toBe(23 * minute - 1000);
});

it("names the attacked pieces that would really be lost, not every attacked piece", () => {
  // The e5 pawn hits a bishop and a pawn guarded by the queen, pawn and knight.
  expect(atRisk("r2qkbnr/ppp3pp/2n2p2/3pp3/3P1B2/3QPN2/PPP2PPP/RN2K2R w KQkq - 0 7", "e5", ["f4", "d4"])).toEqual(["f4"]);
  // The guarded knight is only a trade. The loose pawn is not.
  expect(atRisk("4k3/8/8/3n4/5N2/4P3/8/4K3 w - - 0 1", "d5", ["f4", "e3"])).toEqual(["e3"]);
});
