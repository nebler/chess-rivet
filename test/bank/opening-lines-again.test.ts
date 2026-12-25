import { expect, it } from "vitest";
import { learnedLines, migrateLines, nextLine, readLineResult, saveLine } from "../../src/actors/bank/lines.ts";
import { migrateBankSchema } from "../../src/actors/bank/schema.ts";
import { DAY } from "../../src/domain/recall.ts";
import { open } from "../drill/sqlite.ts";

const now = Date.parse("2026-12-10T12:00Z");
const caro = { moves: ["e2e4", "c7c6", "d2d4", "d7d5"], color: "black" as const };

it("brings a line back the next day, after three days and after a week, and then lets it go", () => {
  let state = nextLine(undefined, true, now);
  expect(state).toMatchObject({ at: now, streak: 1 });
  // Again in the same sitting proves nothing.
  expect(nextLine(state, true, now + 60_000)).toBe(state);
  for (const [wait, streak] of [[1, 2], [3, 3], [7, 4]] as const) {
    const at = state.at + wait * DAY;
    expect(nextLine(state, true, at - DAY / 2 - 60_000 * 60 * 14)).toBe(state);
    state = nextLine(state, true, at);
    expect(state).toMatchObject({ at, streak });
  }
  expect(nextLine(state, true, state.at + 90 * DAY)).toBe(state);
  expect(nextLine(state, false, now + 99 * DAY)).toMatchObject({ at: now + 99 * DAY, streak: 0 });
});

it("keeps lines per side, names them from the book, and forgets one on request", async () => {
  const sql = open(":memory:");
  await migrateBankSchema(sql);
  await migrateLines(sql);
  await saveLine(sql, { ...caro, clean: false }, now);
  // Right after the miss it goes well. It still comes back tomorrow.
  await saveLine(sql, { ...caro, clean: true }, now + 60_000);
  await saveLine(sql, { moves: ["d2d4"], color: "white", clean: true }, now + 1000);
  expect(await learnedLines(sql, now + 2000)).toMatchObject([
    { ...caro, name: "Caro-Kann Defense", at: now + DAY, due: false }, { moves: ["d2d4"], color: "white", at: now + DAY + 1000, due: false }]);
  expect((await learnedLines(sql, now + DAY)).map(line => line.due)).toEqual([true, true]);
  await saveLine(sql, { ...caro, clean: true }, now + DAY);
  expect((await learnedLines(sql, now + DAY)).map(line => [line.color, line.due])).toEqual([["white", true], ["black", false]]);
  await saveLine(sql, { moves: ["d2d4"], color: "white", stop: true }, now);
  expect((await learnedLines(sql, now)).map(line => line.color)).toEqual(["black"]);
});

it("only takes lines that can be played, with a move of the player's own", () => {
  expect(readLineResult({ ...caro, clean: true, extra: 1 })).toEqual({ ...caro, clean: true });
  expect(readLineResult({ ...caro, stop: true })).toEqual({ ...caro, stop: true });
  for (const bad of [null, {}, { ...caro }, { ...caro, clean: "yes" }, { ...caro, color: "red", clean: true }, { moves: ["e2e4"], color: "black", clean: true },
    { moves: ["e2e5"], color: "white", clean: true }, { moves: [1], color: "white", clean: true }, { moves: [], color: "white", clean: true },
    { moves: Array(61).fill("e2e4"), color: "white", clean: true }]) expect(readLineResult(bad)).toBeNull();
});
