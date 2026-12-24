import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Chess } from "chess.js";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { GameRecord } from "../../src/domain/types.ts";
import type { GameReviewResult, ReviewedMove } from "../../src/server/analysis/review-types.ts";

let cache: string;
beforeAll(async () => {
  cache = await mkdtemp(join(tmpdir(), "chess-wall-"));
  await mkdir(join(cache, "review"));
  vi.stubEnv("CHESS_RIVET_ANALYSIS_CACHE", cache);
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await rm(cache, { recursive: true, force: true });
});

const board = new Chess();
"e4 e5 Nf3 Nc6 Bb5 a6 Bxc6 dxc6 d3".split(" ").forEach(san => board.move(san));
const moves = board.history({ verbose: true }).map((m, ply) => ({
  ply, san: m.san, uci: m.lan, color: m.color === "w" ? "white" : "black", fenBefore: m.before, fenAfter: m.after,
  whiteBefore: 50, whiteAfter: 50, loss: 0, grade: "good", reply: null, material: null,
}) as unknown as ReviewedMove);
const entry = (id: string) => ({
  game: { gameId: id, playedAt: 1, opponent: "them", timeClass: "blitz" } as GameRecord,
  state: { state: "done" as const, result: { version: "test", gameId: id, ownerColor: "white", result: "win", moves, summary: { revision: id } } as unknown as GameReviewResult },
});

it("sends every board at once when saved checks are gone, and works out the rest afterwards", async () => {
  const { wallGame, wallIndex } = await import("../../src/server/analysis/wall.ts");
  const entries = ["a", "b", "c", "d"].map(entry);
  const whole = async (_: GameRecord, held: object) => held as GameReviewResult;
  const expected = entries.map(e => wallGame(e.game, e.state.result)!);
  expect(expected[0]!.checks.length).toBeGreaterThan(0);

  const now = vi.spyOn(performance, "now").mockReturnValueOnce(0).mockReturnValueOnce(100).mockReturnValue(300);
  const first = await wallIndex(entries, whole);
  now.mockRestore();
  expect(first.checking).toBe(3);
  expect(first.games[0]).toEqual(expected[0]);
  expect(first.games.map(g => ({ ...g, checks: [] }))).toEqual(expected.map(g => ({ ...g, checks: [] })));

  await expect.poll(() => readdir(join(cache, "review"))).toHaveLength(4);
  await expect.poll(() => wallIndex(entries, whole)).toEqual({ games: expected, total: 4 });
  // A restart finds them on disk.
  expect(await wallIndex(["a", "b", "c", "d"].map(entry), whole)).toEqual({ games: expected, total: 4 });
});
