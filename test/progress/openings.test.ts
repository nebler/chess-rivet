import { Chess } from "chess.js";
import { expect, it } from "vitest";
import { migrateBankSchema } from "../../src/actors/bank/schema.ts";
import { BankStore } from "../../src/actors/bank/store.ts";
import { hashPgn } from "../../src/domain/game-identity.ts";
import type { Color } from "../../src/domain/types.ts";
import { familyOf, namesOf, positionOf } from "../../src/progress/opening-names.ts";
import { openingReport, openings, verdicts, type OpeningCache, type OpeningGame } from "../../src/progress/openings.ts";
import { open } from "../drill/sqlite.ts";

/** The same numbers on every run. */
function random(seed: number) {
  return () => {
    seed = seed + 0x6d2b79f5 | 0;
    let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

let count = 0;
interface Told { color?: Color; result?: string; slips?: Record<number, number>; best?: Record<number, string>; opponentRating?: number; practice?: number[]; behind?: number }
/** A game as its moves, with what the player's slips cost by half-move and the engine's move there. */
function game(line: string, { color = "white", result = "win", slips = {}, best = {}, opponentRating = 1200, practice = [], behind = 0 }: Told = {}): OpeningGame {
  const board = new Chess(), keys = [positionOf(board.fen())], uci: string[] = [], win = [50], loss: number[] = [];
  for (const [ply, san] of line.split(" ").entries()) {
    if (ply === 12) win.push(win.pop()! - behind);
    uci.push(board.move(san).lan);
    keys.push(positionOf(board.fen()));
    loss.push(slips[ply] ?? 0);
    win.push(Math.max(1, win.at(-1)! - (slips[ply] ?? 0)));
  }
  const gameId = "g" + count++;
  return { gameId, color, result, myRating: 1200, opponentRating, trace: {
    keys, uci, win, loss, best: keys.map((_, ply) => best[ply] ?? uci[ply] ?? ""),
    moments: Object.fromEntries(practice.map(ply => [ply, gameId + ":ply:" + ply])),
    lines: Object.fromEntries(Object.keys(slips).map(ply => [ply, { best: [best[+ply]!], reply: [uci[+ply + 1]!] }])),
  } };
}
const times = (n: number, make: (i: number) => OpeningGame) => Array.from({ length: n }, (_, i) => make(i));

const LONDON = "d4 d5 Bf4 Nf6 e3 e6 Nf3 Bd6 Bg3 O-O Bd3 c5 c3 Nc6 Nbd2 b6 O-O Bb7 Qe2 Re8";
const DUTCH = "d4 f5 Nf3 Nf6 g3 e6 Bg2 Be7 O-O O-O c4 d6 Nc3 Qe8 b3 a5 Bb2 Na6 Re1 c6";
const ENGLUND = "d4 e5 dxe5 Nc6 Nf3 Qe7 Bf4 Qb4+ Nc3 Qxf4 e3 Qxe5 Bd3 Qe7 O-O d6 Nd5 Qd8 c4 Nf6";
const FRENCH = "e4 e6 d4 d5 e5 c5 c3 Nc6 Nf3 Qb6 a3 Nh6 b4 cxd4 cxd4 Nf5 Bb2 Bd7 Be2 Rc8";

it("names a position and not a move order", () => {
  const family = (line: string) => {
    const board = new Chess(), keys = [positionOf(board.fen())];
    for (const san of line.split(" ")) { board.move(san); keys.push(positionOf(board.fen())); }
    return familyOf(namesOf(keys).at(-1)!.name);
  };
  expect(family("d4 e6 e4 d5 Nc3")).toBe("French Defense");
  expect(family("e4 e5 Bc4 Nc6 Nf3 Bc5")).toBe("Italian Game");
  expect(family("d4 e5 dxe5 Nc6")).toBe("Englund Gambit");
  expect(["d4 d5 Bf4", "d4 Nf6 Nf3 d6 Bf4", "d4 e6 e3 Nf6 Nf3 b6 c3 Bb7 Nbd2 d6 Bd3 Be7 Qe2"].map(family)).toEqual(["London System", "London System", "Colle System"]);
  expect(["d4 g6 c4 Bg7 Nc3 Nf6", "d4 d6 c4 Nf6 Nc3 g6", "d4 g6 c4 Bg7", "d4 Nf6 c4 g6 Nf3 d5"].map(family))
    .toEqual(["King's Indian Defense", "King's Indian Defense", "Modern Defense", "Grünfeld Defense"]);
});

it("finds the opening that goes wrong, the position, the move and a better one", () => {
  // 5.Nc3 leaves the bishop on f4 to the queen; 5.Bd2 keeps everything.
  const weak = times(7, i => game(ENGLUND, { result: i ? "loss" : "win", slips: i < 5 ? { 8: 35 } : { 14: 4 }, best: { 8: "f4d2" }, practice: i === 2 ? [8] : [] }));
  const report = openingReport([...weak, ...times(12, i => game(LONDON, { result: i % 2 ? "win" : "loss", slips: { [4 + i]: 3 + i % 5 } })),
    ...times(6, i => game(DUTCH, { result: i % 2 ? "win" : "loss", slips: { [6 + 2 * i]: 8 } })), { ...game(LONDON), trace: null }, game("d4 d5 Bf4")], "blitz");
  expect(report).toMatchObject({ games: 25, skipped: 2 });
  const [first, ...others] = report.openings;
  expect(first).toMatchObject({ name: "Englund Gambit: Main Line", color: "white", verdict: "weak", games: 7, wins: 1, losses: 6, expected: .5 });
  expect(first!.leaves).toBeLessThan(first!.usual);
  expect(first!.moves.map(m => m.san).join(" ")).toBe("d4 e5 dxe5 Nc6 Nf3 Qe7");
  expect(first!.leak).toMatchObject({ ply: 8, played: { san: "Nc3" }, better: { san: "Bd2", uci: "f4d2" }, reached: 7, times: 5, cost: 25,
    replyLine: ["Qxf4"], bestLine: ["Bd2"], gameId: weak[2]!.gameId, momentId: weak[2]!.gameId + ":ply:8" });
  expect(new Chess(first!.leak!.fen).moves()).toEqual(expect.arrayContaining(["Nc3", "Bd2"]));
  expect(first!.leak!.moves).toHaveLength(8);
  // One slip in one game of a fine opening is no news.
  expect(others.map(o => [o.name, o.verdict, o.leak])).toEqual([["Dutch Defense: Classical Variation", "fine", null], ["London System: 1...d5", "fine", null]]);
});

it("calls lost games after a normal opening unlucky, and says nothing about a few games", () => {
  const usual = (i: number) => ({ [4 + 2 * (i % 7)]: 5 + 3 * (i % 4) });
  const report = openingReport([...times(6, i => game(FRENCH, { result: i ? "loss" : "draw", slips: usual(i) })),
    ...times(12, i => game(LONDON, { result: i % 2 ? "win" : "loss", slips: usual(i) })), ...times(3, () => game(ENGLUND, { result: "loss", slips: { 8: 40 }, best: { 8: "f4d2" } }))], "blitz");
  expect(Object.fromEntries(report.openings.map(o => [familyOf(o.name), o.verdict]))).toEqual({ "French Defense": "unlucky", "London System": "fine", "Englund Gambit": "few" });
  // Clearly worse after ten moves although your own moves cost no more: not lost later, and no proof against the opening.
  const behind = openingReport([...times(6, i => game(FRENCH, { result: i ? "loss" : "draw", slips: usual(i), behind: 14 })),
    ...times(12, i => game(LONDON, { result: i % 2 ? "win" : "loss", slips: usual(i) }))], "blitz");
  expect(behind.openings.find(o => o.games === 6)).toMatchObject({ verdict: "few", losses: 5 });
});

it("keeps the address of an opening while games come in, and joins move orders", () => {
  const other = "d4 Nf6 Bf4 d5 e3 e6 Nf3 Bd6 Bg3 O-O Bd3 c5 c3 Nc6 Nbd2 b6 O-O Bb7 Qe2 Re8";
  const [before] = openingReport(times(4, () => game(LONDON)), "blitz").openings;
  const { openings: after } = openingReport([...times(4, () => game(LONDON)), ...times(3, () => game(other))], "blitz");
  expect(after).toHaveLength(1);
  expect(after[0]).toMatchObject({ id: before!.id, name: "London System", games: 7 });
  const black = openingReport(times(4, () => game(LONDON, { color: "black" })), "blitz").openings[0]!;
  expect(black.id).not.toBe(before!.id);
});

it("gives a reply of the opponent its own line only when it goes really differently", () => {
  const main = "e4 d6 d4 Nf6 Nc3 g6 Nf3 Bg7 Be2 O-O O-O Nc6 h3 e5 d5 Ne7 Be3 Nd7 Qd2 f5";
  const bishop = "e4 d6 Nf3 Nf6 Bc4 g6 e5 dxe5 Nxe5 e6 d4 Bg7 O-O O-O Nc3 Nbd7 Re1 Nxe5 dxe5 Nd7";
  const pirc = (cost: number) => openingReport([...times(12, i => game(main, { color: "black", slips: { [7 + 2 * (i % 5)]: 2 + i % 6 } })),
    ...times(7, i => game(bishop, { color: "black", slips: { 5: cost + i % 3 }, best: { 5: "f6e4" } }))], "blitz").openings;
  expect(pirc(4).map(o => o.name)).toEqual(["Pirc Defense"]);
  const split = pirc(30);
  expect(Object.fromEntries(split.map(o => [o.name, o.games]))).toEqual({ "Pirc Defense: 2.Nf3": 7, "Pirc Defense: Classical Variation": 12 });
  expect(split.find(o => o.games === 7)!.leak).toMatchObject({ played: { san: "g6" }, better: { san: "Nxe4" }, times: 7 });
});

it("does not blame a gambit for its price while the player scores with it", () => {
  const usual = (i: number) => ({ [7 + 2 * (i % 6)]: 5 + 3 * (i % 4) });
  const report = (wins: number) => openingReport([
    ...times(10, i => game(ENGLUND, { color: "black", result: i < wins ? "win" : "loss", slips: { 1: 16, ...usual(i) }, best: { 1: "d7d5" } })),
    ...times(14, i => game(DUTCH, { color: "black", result: i % 2 ? "win" : "loss", slips: usual(i) }))], "blitz").openings.find(o => o.name.startsWith("Englund"))!;
  expect(report(5)).toMatchObject({ verdict: "fine", price: 16, leak: null });
  // Who loses with it hears that the gambit itself is the problem.
  expect(report(0)).toMatchObject({ verdict: "weak", price: 16, leak: { played: { san: "e5" }, better: { san: "d5" }, times: 10 } });
});

it("judges the only opening of a colour by the games with the other colour", () => {
  const usual = (from: number) => (i: number) => ({ [from + 2 * (i % 7)]: 5 + 3 * (i % 4) });
  const larsen = "b3 e5 Bb2 Nc6 e3 d5 Bb5 Bd6 f4 Qe7 Nf3 f6 O-O e4 Nd4 Bd7 Nxc6 bxc6 Be2 Nh6";
  const report = (cost: number) => openingReport([...times(14, i => game(larsen, { result: i % 3 ? "loss" : "win", slips: { ...usual(4)(i), ...(i % 4 && { 8: cost }) }, best: { 8: "g1f3" } })),
    ...times(8, i => game(FRENCH, { color: "black", slips: usual(5)(i) })), ...times(8, i => game(DUTCH, { color: "black", slips: usual(5)(i) }))], "blitz")
    .openings.find(o => o.color === "white")!;
  expect(report(0)).toMatchObject({ name: "Nimzo-Larsen Attack: Modern Variation", games: 14 });
  expect(report(0).verdict).not.toBe("weak");
  expect(report(30)).toMatchObject({ verdict: "weak", leak: { played: { san: "f4" } } });
});

it("hardly ever blames an opening for noise, and finds a costly one", () => {
  const next = random(3);
  // Costs of real games: mostly small, sometimes a whole piece.
  const cost = () => 25 + 70 * next() ** 2 + 15 * next();
  const sizes = [12, 8, 6, 5, 4];
  const run = (extra: number, group: number) => {
    let called = 0, wrong = 0;
    for (let i = 0; i < 60; i++) {
      const { called: found } = verdicts(sizes.map((n, at) => Array.from({ length: n }, () => cost() + (at === group ? extra : 0))), 1);
      if (found.has(group)) called++;
      if ([...found].some(at => at !== group)) wrong++;
    }
    return { called: called / 60, wrong: wrong / 60 };
  };
  expect(run(0, -1).wrong).toBeLessThan(.07);
  const small = run(15, 1), large = run(40, 1);
  expect(large.called).toBeGreaterThan(.8);
  expect(large.called).toBeGreaterThan(small.called);
  expect(large.wrong).toBeLessThan(.05);
}, 60_000);

it("reads saved reviews, keeps them on disk and counts a new game", async () => {
  const sql = open(":memory:");
  const now = Date.parse("2026-12-10T12:00Z"), profileId = "stockfish";
  await migrateBankSchema(sql);
  const store = new BankStore(sql);
  const review = async (id: number, timeClass: "blitz" | "rapid" = "blitz") => {
    const board = new Chess();
    for (const san of LONDON.split(" ")) board.move(san);
    const pgn = board.pgn() + " { " + id + " }", moves = board.history({ verbose: true });
    const record = { gameId: "chesscom:live/" + id, provider: "chesscom", externalId: "live/" + id, pgn, pgnHash: hashPgn(pgn), playedAt: now / 1000 + id, color: "white",
      result: "win", termination: "resigned", rated: true, timeControl: "180", timeClass, myRating: 800, opponentRating: 800, opponent: "guest", opening: "", url: "" } as const;
    await store.importGame(record, profileId, now);
    await store.enqueueReview(record.gameId, profileId);
    const claim = await store.claimReviewSlice({ gameId: record.gameId, profileId, now, leaseMs: 1000 });
    const data = { ...claim!.review, totalSteps: moves.length + 1, leaseUntil: 0 };
    const pv = (fen: string) => [new Chess(fen).moves({ verbose: true })[0]!.lan];
    await store.checkpointReviewSlice({ ...data, nextCursor: moves.length + 1, evaluations: [moves[0]!.before, ...moves.map(m => m.after)].map((fen, ply) =>
      ({ stepKey: "ply:" + ply, fen, eval: { cp: 0, mate: false, pv: moves[ply] ? [moves[ply]!.lan] : pv(fen) }, evaluatedAt: now })) });
    expect(await store.commitReviewMoments({ ...data, moments: [], now })).toBe(true);
  };
  try {
    for (const id of [1, 2, 3, 4]) await review(id);
    await review(5, "rapid");
    let saved: unknown = null, writes = 0;
    const disk: OpeningCache = { readCached: async () => saved, storeCached: async (_, value) => { saved = JSON.parse(JSON.stringify(value)); writes++; } };
    const input = { playerId: "owner", profileId, selection: "blitz" };
    const ask = async (bank: object) => {
      for (;;) { const reply = await openings(sql, bank, input, disk); if (!("pending" in reply)) return reply; }
    };
    const bank = {}, [one, two] = await Promise.all([ask(bank), ask(bank)]);
    expect(one).toEqual(two);
    expect(one).toMatchObject({ selection: "blitz", games: 4, skipped: 0, openings: [{ name: "London System: 1...d5", games: 4, expected: .5, leaves: 50, usual: 50 }] });
    // A restart reads the file. Nothing is worked out twice.
    const before = writes;
    expect(await ask({})).toEqual(one);
    expect(writes).toBe(before);
    await review(6);
    expect(await ask(bank)).toMatchObject({ games: 5, openings: [{ id: one.openings[0]!.id, games: 5, gameIds: expect.arrayContaining(["chesscom:live/6"]) }] });
  } finally { await sql.close(); }
}, 20_000);
