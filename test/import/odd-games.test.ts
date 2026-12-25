import { Chess } from "chess.js";
import { expect, it } from "vitest";
import { migrateBankSchema } from "../../src/actors/bank/schema.ts";
import { BankStore } from "../../src/actors/bank/store.ts";
import { gamePractice } from "../../src/actors/bank/practice.ts";
import { todayPlan } from "../../src/actors/bank/today.ts";
import type { ImportedGame } from "../../src/domain/types.ts";
import { createChessComImporter, parseChessComGame, whyLeftOut, type ChessComRawGame } from "../../src/import/chesscom.ts";
import { getImportProgress } from "../../src/progress/import.ts";
import { openings } from "../../src/progress/openings.ts";
import { getPlayerProgress } from "../../src/progress/query.ts";
import { playedKinds, playerRating } from "../../src/progress/rating.ts";
import { createResumableReviewRunner } from "../../src/review/index.ts";
import { reviewGame } from "../../src/server/analysis/review-game.ts";
import { withBankReview, sheetOf } from "../../src/server/analysis/game-cache.ts";
import { open } from "../drill/sqlite.ts";
import { oddGames, rawGame } from "./odd-games.ts";

const player = "Odd_One-2", month = "https://api.test/player/odd_one-2/games/2026/11";
const now = Date.parse("2026-12-10T12:00Z");

async function pollWith(games: unknown[]) {
  const importer = createChessComImporter({ now: () => now, fetch: (async (url: string) =>
    Response.json(String(url).endsWith("archives") ? { archives: [month] } : { games })) as typeof fetch });
  return (await importer.poll(player, new Map())).months[0]!;
}

/** Counts pieces, and always wants the first capture or the first move. Enough for a whole review without an engine. */
const engine = {
  backgroundConcurrency: 1,
  evaluate: async ({ fen, history = [], searchMove }: { fen: string; history?: readonly string[]; searchMove?: string }) => {
    const board = new Chess(fen);
    for (const move of history) board.move(move);
    const value = { p: 100, n: 300, b: 300, r: 500, q: 900, k: 0 }, me = board.turn();
    const cp = board.board().flat().reduce((sum, piece) => sum + (piece ? value[piece.type] * (piece.color === me ? 1 : -1) : 0), 0);
    const moves = board.moves({ verbose: true }), best = moves.find(m => m.captured) ?? moves[0]!;
    return { cp: searchMove && searchMove !== best.lan ? cp - 300 : cp, mate: false, pv: [searchMove ?? best.lan] };
  },
};

async function bankOf(games: readonly ImportedGame[]) {
  const sql = open(":memory:");
  await migrateBankSchema(sql);
  const store = new BankStore(sql);
  for (const game of games) await store.importGame(game, "p", now);
  return { sql, store };
}

it("brings in every normal game, however it ended, and counts the ones of other kinds", async () => {
  const all = oddGames(player), broken = [{}, null, { ...all[0]!.raw, url: undefined }, { ...all[0]!.raw, white: undefined }, { ...all[0]!.raw, pgn: undefined }];
  const { status, games, leftOut } = await pollWith([...all.map(g => g.raw), ...broken]);
  expect(status).toBe("ok");
  expect(games).toHaveLength(all.filter(g => !g.left).length);
  expect(leftOut).toEqual({ chess960: 3, crazyhouse: 1, kingofthehill: 1, threecheck: 1, bughouse: 1, unplayed: 1, unreadable: 5 });
  for (const { what, raw, left } of all) expect(whyLeftOut(player, raw), what).toBe(left ?? null);
  const of = (what: string) => parseChessComGame(player, all.find(g => g.what === what)!.raw)!;
  expect(of("no ratings")).toMatchObject({ myRating: 0, opponentRating: 0, result: "win" });
  expect(of("timeout against a bare king")).toMatchObject({ result: "draw", termination: "timevsinsufficient" });
  expect(of("daily, one day a move")).toMatchObject({ timeClass: "daily", result: "win", termination: "timeout" });
  expect(of("odd name").opponent).toContain("UNDERSCORES");
  // Somebody else's game must not be taken for a game with Black.
  expect(parseChessComGame("nobody", all[0]!.raw)).toBeNull();
}, 30_000);

it("checks every one of them, and no page breaks on any", async () => {
  const all = oddGames(player), games = all.flatMap(g => parseChessComGame(player, g.raw) ?? []);
  const { sql, store } = await bankOf(games);
  try {
    const runner = createResumableReviewRunner({ confirmationProfile: { nodes: 1, recheckNodes: 1 } });
    for (let i = 0; i < 2000; i++) {
      const slice = await runner.runSlice({ playerId: "odd", store, engine: engine as never, profile: { profileId: "p", profileVersion: "1" } as never,
        sliceSize: 25, leaseMs: 60_000, now: () => now, applyToNemesis: async () => ({ commitHash: "x" }) as never });
      if (!slice.hasMoreWork) break;
    }
    const rows = await sql.execute("SELECT game_id, phase, error FROM reviews WHERE phase<>'completed'");
    expect(rows).toEqual([]);
    for (const { gameId } of games) {
      const game = (await store.getGame(gameId, "p"))!, review = (await store.getReviewForGame(gameId, "p"))!;
      await gamePractice(sql, gameId, "p");
      const read = withBankReview({ game, review, moments: await store.getMomentsForReview(gameId, game.pgnHash, "p"),
        scan: Object.fromEntries(await store.getEvaluations(gameId, game.pgnHash, "p", "scan")) } as never);
      const sheet = sheetOf(read)!;
      const result = await reviewGame(read, sheet, { onlyMoves: new Map() });
      expect(result.moves, gameId).toHaveLength(sheet.moves.length);
    }
    const bank = {}, input = { playerId: "odd", profileId: "p", now };
    const unrated = games.filter(g => !g.rated).length;
    expect(unrated).toBe(3);
    for (const selection of ["blitz", "rapid", "bullet", "daily"] as const) {
      const rated = games.filter(g => g.rated && g.timeClass === selection).length;
      expect((await getPlayerProgress(sql, { ...input, games: 30, weeks: 1, selection }, bank)).totals.gamesReviewed, selection).toBe(rated);
      expect(await openings(sql, bank, { ...input, selection })).not.toHaveProperty("pending");
      expect(await todayPlan(sql, bank, { ...input, selection, since: 0 })).toMatchObject({ pending: false, selection, kinds: ["blitz", "rapid", "bullet", "daily"] });
    }
    // The end of a long game counts too, and nothing is left waiting.
    expect(await getImportProgress(sql, { ...input, archivesFound: 1, discoveryStarted: true, indexFailure: null, backfillPending: false, autoReview: true }))
      .toMatchObject({ gamesFound: games.length, gamesReviewed: games.length, gamesFailed: 0, discoveryStatus: "complete" });
  } finally { await sql.close(); }
}, 120_000);

const kindGame = (id: number, timeClass: string, rating: number, o: Partial<Parameters<typeof rawGame>[1]> = {}): ChessComRawGame =>
  rawGame(player, { id: String(id), moves: "e4 e5 Nf3 Nc6", mine: "resigned", theirs: "win", timeClass, ratings: [rating, rating], daysAgo: id, ...o });

it("takes the rating of the kind that is played most, not of the last game", async () => {
  const raws = [kindGame(0, "daily", 2050), ...[1, 2, 3].map(i => kindGame(i, "bullet", 900)), kindGame(5, "rapid", 1600), kindGame(6, "blitz", 1200, { rated: false })];
  const { sql } = await bankOf(raws.map(raw => parseChessComGame(player, raw)!));
  try {
    expect(await playedKinds(sql)).toEqual(["bullet", "daily", "rapid"]);
    expect(await Promise.all([undefined, "rapid", "daily", "blitz"].map(kind => playerRating(sql, kind)))).toEqual([900, 1600, 2050, 900]);
    // Nobody who plays bullet lands on empty blitz pages, and a kind without games is not kept.
    const plan = (selection?: "blitz" | "daily") => todayPlan(sql, {}, { playerId: "odd", profileId: "p", since: 0, now, ...(selection && { selection }) });
    expect(await plan()).toMatchObject({ selection: "bullet", warm: { rating: 900 } });
    expect(await plan("blitz")).toMatchObject({ selection: "bullet" });
    expect(await plan("daily")).toMatchObject({ selection: "daily", warm: { rating: 2050 } });
  } finally { await sql.close(); }
});

it("has something for a player without a rated game", async () => {
  const { sql } = await bankOf([1, 2].map(i => parseChessComGame(player, kindGame(i, "blitz", 900, { rated: false }))!));
  try {
    expect(await playedKinds(sql)).toEqual([]);
    expect(await playerRating(sql)).toBeNull();
    expect(await todayPlan(sql, {}, { playerId: "odd", profileId: "p", since: 0, now })).toMatchObject({ selection: null, kinds: [], pending: false });
  } finally { await sql.close(); }
});
