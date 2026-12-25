import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Chess } from "chess.js";
import { expect, it, vi } from "vitest";
import { open } from "../drill/sqlite.ts";
import { DrillStore } from "../../src/actors/bank/drills.ts";
import { migrateBankSchema } from "../../src/actors/bank/schema.ts";
import { openingBook } from "../../src/domain/opening-book.ts";
import { openingBefore, openingSet } from "../../src/puzzles/opening-set.ts";
import { openingOf, puzzlesByOpening } from "../../src/puzzles/openings.ts";
import type { CatalogPuzzle } from "../../src/puzzles/match.ts";
import { dailyRating } from "../../src/puzzles/skill.ts";

/** Boards from the lines of one opening, with the next two moves as the puzzle. */
function puzzlesOf(family: string, tag: string, count: number, prefix = "p"): CatalogPuzzle[] {
  const boards = new Map<string, CatalogPuzzle>();
  for (const { family: of, moves } of openingBook().lines) {
    if (of !== family) continue;
    const board = new Chess();
    for (const [at, uci] of moves.entries()) {
      if (at > 1 && moves[at + 1] && !boards.has(board.fen()) && boards.size < count) boards.set(board.fen(), {
        id: prefix + boards.size, fen: board.fen(), moves: [uci, moves[at + 1]!], rating: 600 + 100 * boards.size, popularity: 90, themes: ["opening", "short"], openings: [tag] });
      board.move(uci);
    }
  }
  expect(boards.size).toBe(count);
  return [...boards.values()];
}

it("finds the opening of a puzzle from its tags, however they are spelled", () => {
  const family = (...tags: string[]) => openingOf(tags)?.opening;
  expect(family("Caro-Kann_Defense", "Caro-Kann_Defense_Advance_Variation")).toBe("Caro-Kann Defense");
  expect(family("Grunfeld_Defense")).toBe("Grünfeld Defense");
  expect(family("Queens_Gambit_Declined")).toBe("Queen's Gambit Declined");
  // Names that changed since the puzzles were tagged.
  expect(family("Russian_Game", "Russian_Game_Three_Knights_Game")).toBe("Petrov's Defense");
  // An opening people know by its own name, inside a wider one.
  expect(family("Queens_Pawn_Game", "Queens_Pawn_Game_Colle_System")).toBe("Colle System");
  expect(family("Indian_Defense", "Indian_Defense_Budapest_Defense")).toBe("Budapest Gambit");
  expect(family("Sicilian_Defense", "Sicilian_Defense_Other_variations")).toBe("Sicilian Defense");
});

it("keeps the line when the book has another name for it, and claims nothing it does not know", () => {
  expect(openingOf(["Caro-Kann_Defense", "Caro-Kann_Defense_Nobody_Knows_This"])).toEqual({
    opening: "Caro-Kann Defense", family: "caro-kann-defense", name: "Caro-Kann Defense: Nobody Knows This" });
  expect(openingOf([])).toBeNull();
  expect(openingOf(["Not_An_Opening"])).toBeNull();
});

it("knows every opening of the book by its own name", () => {
  for (const { id, name } of openingBook().families.values()) {
    const found = openingOf([name.replace(/'/g, "").replace(/[: ]+/g, "_")]);
    // Some are a part of a wider opening and are tagged with it in front: those are checked above.
    if (found) expect(openingBook().families.has(found.family), name).toBe(true);
    if (openingBook().lines.some(line => line.name === name)) expect(found?.family, name).toBe(id);
  }
});

it("builds a round near the player's strength, from the side that was asked for, without boards already seen", () => {
  const pool = puzzlesOf("Caro-Kann Defense", "Caro-Kann_Defense", 24), skill = { points: 1100, level: 0 } as const;
  const set = openingSet(pool, "black", skill, "seed", new Map());
  expect(set).toHaveLength(8);
  expect(set.map(entry => entry.rating)).toEqual([...set.map(entry => entry.rating!)].sort((a, b) => a - b));
  const off = (rating: number) => Math.abs(rating - dailyRating(skill.points));
  const mean = (list: number[]) => list.reduce((sum, n) => sum + n, 0) / list.length;
  expect(mean(set.map(entry => off(entry.rating!)))).toBeLessThan(mean(pool.map(puzzle => off(puzzle.rating))));
  const turns = (color: "black" | "white") => openingSet(pool, color, skill, "seed", new Map()).filter(entry => new Chess(entry.fen).turn() === color[0]).length;
  expect(turns("black")).toBeGreaterThan(8 - turns("white"));
  const seen = new Map(set.map((entry, at) => [entry.puzzleId!, at]));
  expect(openingSet(pool, "black", skill, "seed", seen).some(entry => seen.has(entry.puzzleId!))).toBe(false);
  // All solved once: the ones from longest ago come back.
  const all = new Map(pool.map((puzzle, at) => [puzzle.id, at]));
  expect(openingSet(pool, "black", skill, "seed", all).every(entry => all.get(entry.puzzleId!)! < 8)).toBe(true);
});

it("offers the opening it comes from only when there are hardly any puzzles", () => {
  const basque = [...openingBook().families.values()].find(family => family.name.includes("Basque"))!;
  const board = new Chess(), parents = basque.moves.map(move => { board.move(move); return openingBook().byPosition.get(board.fen().split(" ", 4).join(" "))?.family; });
  const parent = parents.filter(name => name && name !== basque.name).at(-1)!;
  const index = puzzlesByOpening(puzzlesOf(parent, parent.replace(/'/g, "").replace(/ /g, "_"), 10));
  expect(openingBefore(basque, index)?.name).toBe(parent);
  expect(openingBefore(basque, index, 10)).toBeUndefined();
  expect(openingBefore(basque, new Map())).toBeUndefined();
});

it("plays one round after another from an opening, and is honest about one without puzzles", async () => {
  const folder = await mkdtemp(join(tmpdir(), "opening-puzzles-")), sql = open(":memory:");
  vi.stubEnv("CHESS_PUZZLES_DIR", folder);
  try {
    await writeFile(join(folder, "catalog.json"), JSON.stringify(puzzlesOf("Caro-Kann Defense", "Caro-Kann_Defense", 12)));
    await migrateBankSchema(sql);
    const store = new DrillStore(sql), day = Date.UTC(2026, 11, 2, 23, 50);
    expect(await store.forOpening(day, "me", "no-such-opening")).toBeNull();
    expect(await store.forOpening(day, "me", "scotch-game")).toMatchObject({ total: 0, assignment: null, opening: { name: "Scotch Game", puzzles: 0 } });

    let queue = (await store.forOpening(day, "me", "caro-kann-defense"))!;
    expect(queue).toMatchObject({ total: 8, completed: 0, opening: { color: "black", puzzles: 12 } });
    // Coming back finds the same round, also when more is asked for before it is done.
    expect((await store.forOpening(day, "me", "caro-kann-defense", { more: true }))!.assignment!.id).toBe(queue.assignment!.id);
    const solutions = new Map((await sql.execute("SELECT assignment_id, position FROM puzzle_daily_items")).map(row =>
      [String(row.assignment_id), JSON.parse(String(row.position)).line[0].uci as string]));
    for (let at = 0; queue.assignment; at++) {
      const { id } = queue.assignment;
      // The last answers arrive after midnight, in a round of the day before.
      const time = at < 6 ? day : day + 15 * 60_000;
      expect(await store.submit({ assignmentId: id, attemptId: "a" + at, move: solutions.get(id)!, square: null, step: 0 }, () => time,
        async () => ({ status: "indeterminate" }))).toMatchObject({ status: "puzzle-complete", clean: true });
      queue = (await store.forOpening(time, "me", "caro-kann-defense"))!;
    }
    expect(queue).toMatchObject({ total: 8, completed: 8, clean: 8, opening: { unseen: 4 } });
    const later = day + 20 * 60_000;
    expect(await store.forOpening(later, "me", "caro-kann-defense", { more: true })).toMatchObject({ day: "2026-12-03/caro-kann-defense/1", total: 4, completed: 0 });
    // The daily puzzles are another round and still wait.
    expect((await store.next(day, "me")).completed).toBe(0);
  } finally {
    vi.unstubAllEnvs();
    sql.close();
    await rm(folder, { recursive: true });
  }
});
