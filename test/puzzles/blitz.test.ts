import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Chess } from "chess.js";
import { expect, it, vi } from "vitest";
import { blitzProfile, saveBlitz } from "../../src/actors/bank/blitz.ts";
import { migrateBankSchema } from "../../src/actors/bank/schema.ts";
import { open } from "../drill/sqlite.ts";
import { blitzRound, type BlitzPuzzle } from "../../src/puzzles/blitz.ts";
import { asStep } from "../../src/puzzles/catalog.ts";
import { blitzRatings, readSkill, skillAfter } from "../../src/puzzles/skill.ts";
import { blitzTurn } from "../../src/puzzles/blitz-clock.ts";

const puzzle: BlitzPuzzle = { fen: "8/8/8/8/8/2k5/2q5/K7 b - - 0 1", solution: "c2b2", source: "starter" };

it("works without a catalog and supplies only legal one-move mates", () => {
  const random = vi.spyOn(Math, "random");
  try {
    const seen = new Set<string>();
    for (const n of [0, 0.1, 0.999]) {
      random.mockReturnValue(n);
      const round = blitzRound([]);
      expect(new Set(round.map(p => p.fen)).size).toBe(10);
      for (const p of round) {
        const board = new Chess(p.fen);
        expect(board.move(p.solution).san).toMatch(/#$/);
        seen.add(p.fen);
      }
    }
    expect(seen.size).toBe(12);
  } finally { random.mockRestore(); }
});

it("uses the position after the catalog trigger and skips duplicates and broken rows", () => {
  const row = { id: "one", rating: 1000, popularity: 80, themes: [], openings: [],
    fen: new Chess().fen(), moves: ["e2e4", "e7e5"] };
  // Draw the malformed duplicate first, then a valid one.
  const random = vi.spyOn(Math, "random").mockReturnValueOnce(0.99);
  const round = (() => {
    try { return blitzRound([row, row, { ...row, fen: "broken" }]); }
    finally { random.mockRestore(); }
  })();
  const board = new Chess();
  const trigger = asStep(board.move("e4"));
  expect(round.filter(p => p.source === "lichess")).toEqual([
    { fen: trigger.fen, solution: "e7e5", source: "lichess", puzzleId: "one", rating: 1000,
      leadIn: { start: row.fen, moves: [trigger] }, line: [asStep(board.move("e5"))] },
  ]);
});

it("accepts a single answer strictly before the time is up, even if a frame runs late", () => {
  const turn = blitzTurn(puzzle, 100, 5000);
  expect(turn.submit(500)).toBeUndefined();
  expect(turn.remaining(5099)).toBe(1);
  expect(turn.submit(5099, "c2b2")?.result).toBe("correct");
  expect(turn.submit(5099, "c2b2")).toBeUndefined();
  for (const delay of [5100, 8000]) {
    const late = blitzTurn(puzzle, 100, 5000);
    expect(late.submit(delay, "c2b2")?.result).toBe("timeout");
    expect(late.submit(delay + 1)).toBeUndefined();
  }
  expect(blitzTurn(puzzle, 0).submit(400, "c2c1")?.result).toBe("miss");
  expect(blitzTurn({ ...puzzle, solution: "c2c1" }, 0).submit(200, "c2b2")?.result).toBe("correct");
});

it("draws four personal positions, four recurring themes and two general tactics, from easy to the player's limit", () => {
  let seed = 7;
  const random = vi.spyOn(Math, "random").mockImplementation(() => (seed = seed * 16_807 % 2_147_483_647) / 2_147_483_647);
  try {
  const starts = new Chess().moves({ verbose: true });
  const own = starts.slice(0, 7).map((move, i) => ({
    outcome: "loss" as const, gameId: "game" + i, pgnHash: "v", ply: 1, momentId: "moment" + i,
    fen: move.after, solution: "e7e5", pressure: i === 6, opponent: "rival", moveNumber: 1, played: "c5",
  }));
  const catalog = starts.slice(7).map((move, i) => ({
    id: move.lan, fen: move.before, moves: [move.lan, "e7e5"], rating: i < 6 ? 1020 + i * 80 : 1020 + (i - 6) * 66,
    popularity: 80, themes: i < 6 ? ["fork"] : ["pin"], openings: [],
  }));
  const round = blitzRound(catalog, {
    own: [...own, own[6]!, { ...own[6]!, fen: "broken" }],
    recurring: [{ theme: "fork", games: 3, group: "blitz" }, { theme: "pin", games: 8, group: "rapid" }],
  }, 1620);
  expect(new Set(round.map(p => p.fen)).size).toBe(10);
  expect(round.filter(p => p.source === "own")).toHaveLength(4);
  expect(round).toContainEqual({ ...own[6], source: "own" });
  expect(round.filter(p => p.source === "lichess" && p.match?.group === "blitz")).toHaveLength(4);
  expect(round.filter(p => p.source === "lichess" && !p.match)).toHaveLength(2);
  const ratings = round.flatMap(p => p.source === "lichess" ? [p.rating] : []);
  expect(ratings).toEqual([...ratings].sort((a, b) => a - b));
  expect(ratings[0]).toBeLessThan(1200);
  expect(ratings.at(-1)).toBeGreaterThan(1250);
  const pins = starts.map((move, i) => ({ ...catalog[0]!, id: move.lan, moves: [move.lan, "e7e5"], rating: 1020 + i * 20, themes: ["pin"] }));
  const newcomer = blitzRound(pins, { own: [], recurring: [{ theme: "pin", games: 8, group: "rapid" }] }, 1620);
  expect(newcomer.filter(p => p.source === "lichess" && p.match?.group === "rapid")).toHaveLength(4);
  expect(newcomer.filter(p => p.source === "lichess" && !p.match)).toHaveLength(6);
  } finally { random.mockRestore(); }
});

it("uses reviewed Blitz wins, draws and losses and prioritizes pressure on the reviewed ply", async () => {
  const sql = open(":memory:");
  try {
    await migrateBankSchema(sql);
    for (const [i, id] of ["loss", "win", "draw", "rapid1", "rapid2", "stale", "unrated", "pending", "other"].entries()) {
      const group = id.startsWith("rapid") ? "rapid" : "blitz";
      const profile = id === "other" ? "other" : "profile";
      await sql.execute(`INSERT INTO games
        (game_id, provider, external_id, pgn_hash, pgn, played_at, color, result, termination,
         rated, time_control, time_class, my_rating, opponent_rating, opponent, opening, url, imported_at)
        VALUES (?, 'chesscom', ?, ?, '*', ?, 'black', ?, 'checkmate', ?, '180', ?, 700, 700, 'Rival', '', '', 1)`,
        id, id, id === "stale" ? "new" : "hash", i, id === "win" || id === "draw" ? id : "loss", Number(id !== "unrated"), group);
      await sql.execute(`INSERT INTO reviews (game_id, pgn_hash, profile_id, phase, review_committed_at, insights_json)
        VALUES (?, 'hash', ?, 'completed', ?, '[{"kind":"time-pressure","ply":3}]')`, id, profile, id === "pending" ? null : 1);
      for (const ply of [1, 3]) {
        await sql.execute(`INSERT INTO moments
          (moment_id, revision_id, game_id, pgn_hash, profile_id, ply, move_number, kind, tags, pattern_key,
           before_win, after_win, drop_points, fen, played_uci, played_san, best_uci, best_san, evidence_json, motif)
          VALUES (?, 'v', ?, 'hash', ?, ?, ?, 'blunder', '[]', 'm', 100, 30, 70, ?, 'c2c1', 'Qc1+', 'c2b2', 'Qb2#', ?, ?)`,
          id + ply, id, profile, ply, (ply + 1) / 2, puzzle.fen,
          JSON.stringify({ tacticalLesson: true, bestLine: [{ uci: "c2b2" }] }),
          JSON.stringify(group === "rapid" ? ["pin"] : id === "loss" ? ["fork", "skewer"] : ["fork"]));
      }
    }
    const profile = await blitzProfile(sql, "profile");
    expect(profile.own).toHaveLength(6);
    for (const outcome of ["win", "draw", "loss"]) {
      const own = profile.own.filter(p => p.outcome === outcome);
      expect(own).toHaveLength(2);
      expect(blitzRound([], { own, recurring: [] }).filter(p => p.source === "own"))
        .toEqual([expect.objectContaining({ gameId: outcome, outcome, pressure: true })]);
    }
    expect(profile.own.find(p => p.pressure && p.gameId === "loss")).toMatchObject({ opponent: "Rival", moveNumber: 2,
      gameId: "loss", pgnHash: "hash", ply: 3, momentId: "loss3" });
    expect(profile.recurring).toEqual([{ theme: "fork", games: 3, group: "blitz" }, { theme: "pin", games: 2, group: "rapid" }]);
    expect(blitzRound([], profile).filter(p => p.source === "own")).toEqual([expect.objectContaining({ pressure: true })]);
    await sql.execute("UPDATE moments SET best_uci = played_uci");
    expect((await blitzProfile(sql, "profile")).own).toEqual([]);
  } finally { await sql.close(); }
});

it("moves the skill at once after a surprising round, and hardly after an expected one", () => {
  const [first, last] = blitzRatings(1100);
  // The clock makes each of them count as 250 points harder.
  const round = (clean: number) => Array.from({ length: 10 }, (_, i) => ({ at: i, rating: 250 + first + (last - first) * i / 9, clean: i < clean, weight: 1 }));
  expect(skillAfter(1100, round(10))).toBeGreaterThan(1250);
  expect(skillAfter(1100, round(2))).toBeLessThan(950);
  expect(Math.abs(skillAfter(1100, round(7)) - 1100)).toBeLessThan(120);
  // Later the same surprise counts for less, and nothing leaves the catalog.
  const known = Array.from({ length: 50 }, (_, i) => ({ at: i, rating: 1100, clean: i % 2 === 0, weight: 1 }));
  expect(skillAfter(1100, [...known, ...round(10)])).toBeLessThan(skillAfter(1100, round(10)));
  expect(skillAfter(700, Array.from({ length: 60 }, (_, i) => ({ at: i, rating: 400, clean: false, weight: 1 })))).toBe(600);
});

it("keeps the answers of a round once and says whether the next one is harder", async () => {
  const dir = mkdtempSync(join(tmpdir(), "blitz-"));
  writeFileSync(join(dir, "catalog.json"), JSON.stringify(Array.from({ length: 10 }, (_, i) => ({ id: "p" + i, rating: 1000 + i * 20,
    popularity: 80, themes: [], openings: [], fen: new Chess().fen(), moves: ["e2e4", "e7e5"] }))));
  vi.stubEnv("CHESS_PUZZLES_DIR", dir);
  const sql = open(":memory:");
  try {
    await migrateBankSchema(sql);
    const answers = (clean: boolean) => Array.from({ length: 10 }, (_, i) => ({ puzzleId: "p" + i, clean }));
    expect(await saveBlitz(sql, { round: "one", answers: answers(true) }, 1000)).toEqual({ change: 1 });
    const { points } = await readSkill(sql, 1000);
    expect(await saveBlitz(sql, { round: "one", answers: answers(true) }, 2000)).toEqual({ change: 0 });
    expect((await readSkill(sql, 2000)).points).toBe(points);
    expect(await saveBlitz(sql, { round: "two", answers: answers(false) }, 3000)).toEqual({ change: -1 });
    expect(await saveBlitz(sql, { round: "three", answers: [{ puzzleId: "gone", clean: true }] }, 4000)).toEqual({ change: 0 });
    for (const bad of [null, {}, { round: "x", answers: [] }, { round: "x y", answers: answers(true) }, { round: "x", answers: [{ puzzleId: 1, clean: true }] }]) {
      expect(await saveBlitz(sql, bad, 5000)).toBeNull();
    }
  } finally { vi.unstubAllEnvs(); await sql.close(); rmSync(dir, { recursive: true }); }
});

it("locks a custom time per move to the original deadline", () => {
  const turn = blitzTurn(puzzle, 200, 12_000);
  expect(turn.remaining(5_200)).toBe(7_000);
  expect(turn.submit(12_199, "c2b2")?.result).toBe("correct");
  expect(blitzTurn(puzzle, 200, 1_000).submit(1_200, "c2b2")?.result).toBe("timeout");
});
