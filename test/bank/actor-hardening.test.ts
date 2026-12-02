import { Chess } from "chess.js";
import { fileURLToPath } from "node:url";
import { createClient } from "rivetkit/client";
import { afterAll, beforeAll, expect, it } from "vitest";
import { hashPgn } from "../../src/domain/game-identity.ts";
import type { ChessRegistry } from "../../src/registry.ts";
import { createLocalRivetHarness, type LocalRivetHarness } from "./rivet-harness.ts";

let harness: LocalRivetHarness;
let client: ReturnType<typeof createClient<ChessRegistry>>;
let base: string;
const headers = { authorization: "Bearer test-owner", "content-type": "application/json" };

beforeAll(async () => {
  harness = await createLocalRivetHarness(fileURLToPath(new URL("./actor-hardening-runner.ts", import.meta.url)));
  await harness.start({ TEST_LEGACY_NEMESIS: "1" });
  await harness.restart();
  client = createClient<ChessRegistry>({ endpoint: harness.endpoint });
  base = `${harness.events.find(({ event }) => event === "http")!.url}/api/players`;
}, 90_000);

afterAll(async () => {
  await client?.dispose();
  await harness?.close();
}, 30_000);

it("opens a populated legacy grove repository through the current actor lifecycle", async () => {
  const { commit } = harness.events.find(({ event }) => event === "legacy-seeded")!;
  const nemesis = client.nemesis.get(["upgraded"]);
  expect((await nemesis.log(1)).map(({ oid }) => oid)).toEqual([commit]);
  expect(await nemesis.readFile("legacy.txt")).toBe("original\n");
  expect(await nemesis.applyGame("legacy-game", "v1", [], { authToken: "test-internal" }))
    .toMatchObject({ commitHash: commit, alreadyApplied: true });
  const added = await nemesis.applyGame("new-game", "v1", [], { authToken: "test-internal" });
  expect((await nemesis.log(10)).map(({ oid }) => oid)).toEqual([added.commitHash, commit]);
  expect(await nemesis.applyGame("new-game", "v1", [], { authToken: "test-internal" }))
    .toMatchObject({ commitHash: added.commitHash, alreadyApplied: true });
}, 45_000);

async function importReview(playerId: string, externalId: string) {
  const bank = client.mistakeBank.getOrCreate([playerId]);
  await bank.configure({ autoReview: false });
  const gameId = `rematch:${externalId}`;
  const pgn = `[White "${playerId}"]\n[Black "rival"]\n[Result "1-0"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 1-0`;
  await bank.importRematch({
    gameId, externalId, provider: "rematch", pgn, pgnHash: hashPgn(pgn), playedAt: Math.floor(Date.now() / 1000),
    color: "white", result: "win", termination: "resigned", rated: false, timeControl: "-",
    timeClass: null, myRating: 1200, opponentRating: 1325, opponent: "rival", opening: "", url: "",
  }, "test-internal");
  return { bank, gameId };
}

it("checkpoints a slow engine at the bank action deadline and resumes without replaying the checkpoint", async () => {
  const { bank, gameId } = await importReview("slow-player", "slow-review");
  const first = await bank.processWork({ gameId, sliceSize: 12, maxSlices: 5, rearmNext: false });
  expect(first).toMatchObject({ slicesRun: 1, outcomes: [{ status: "progressed", yielded: true, cursor: 1 }] });
  const slice = harness.events.find((event) => event.event === "slice" && event.gameId === gameId);
  expect(slice).toMatchObject({ deadlineAt: expect.any(Number), signal: true });
  const evaluations = () => harness.events.filter(({ event, key }) =>
    event === "evaluation" && String(key).startsWith(`${gameId}:`));
  expect(evaluations()).toHaveLength(2);
  expect(evaluations().map(({ deadlineMs }) => deadlineMs)).toEqual([
    expect.any(Number), expect.any(Number),
  ]);
  expect(evaluations()[1]!.deadlineMs).toBeLessThanOrEqual(1_000);
  expect(await bank.getReview({ gameId })).toMatchObject({
    review: { cursor: 1, leaseUntil: 0, phase: "scanning" }, evaluationCount: 1,
  });

  await bank.processWork({ gameId, sliceSize: 12, maxSlices: 5, rearmNext: false });
  expect(await bank.getReview({ gameId })).toMatchObject({ review: { phase: "completed" }, evaluationCount: 7 });
  expect(evaluations().filter(({ key }) => String(key).endsWith(":ply:0"))).toHaveLength(1);
  expect((await bank.getTimeline({ gameId })).map(({ step }) => step)).toEqual(["reviewCommitted", "nemesisCommit"]);
  expect(await client.nemesis.get(["slow-player"]).log(10)).toHaveLength(1);
  const progress = await fetch(`${base}/slow-player/progress`, { headers });
  expect(progress.status).toBe(200);
  await expect(progress.json()).resolves.toMatchObject({
    totals: { gamesReviewed: 1, moments: 0 },
    lastGames: { gamesReviewed: 1, moments: 0 },
  });
}, 20_000);

it("forwards the registry action timeout to the active review slice", async () => {
  const { bank, gameId } = await importReview("cancel-player", "cancel-review");
  const work = bank.processWork({ gameId, rearmNext: false });
  await expect(work).rejects.toMatchObject({ code: "action_timed_out" });
  await harness.waitForEvent(({ event }) => event === "slice-aborted", 5_000, "review abort");
  await expect.poll(() => bank.getReview({ gameId })).toMatchObject({
    review: { cursor: 1, leaseUntil: 0 }, evaluationCount: 1,
  });
}, 20_000);

it.each(["grade", "defer"] as const)("uses the review's tablebase probe to %s an own puzzle", async (action) => {
  const playerId = `tablebase-${action}`;
  const bank = client.mistakeBank.getOrCreate([playerId]);
  await bank.configure({ autoReview: false });
  const board = new Chess("k7/8/2K5/2Q5/8/8/8/8 w - - 0 1");
  board.setHeader("Result", "1/2-1/2");
  board.move("Qb6");
  const pgn = board.pgn();
  const gameId = `rematch:${playerId}`;
  await bank.importRematch({
    gameId, externalId: playerId, provider: "rematch", pgn, pgnHash: hashPgn(pgn),
    playedAt: Math.floor(Date.now() / 1000), color: "white", result: "draw", termination: "stalemate",
    rated: false, timeControl: "-", timeClass: null, myRating: 1200, opponentRating: 1200,
    opponent: "rival", opening: "", url: "",
  }, "test-internal");
  await bank.processWork({ gameId, sliceSize: 12, maxSlices: 5, rearmNext: false });
  expect(await bank.getReview({ gameId })).toMatchObject({
    moments: [{ kind: "thrown-win", evidence: { conversion: { source: "tablebase" } } }],
  });

  const queue = await bank.nextDrill();
  expect(queue.assignment).toMatchObject({ source: "own", kind: "thrown-win" });
  const assignmentId = queue.assignment!.id;
  const post = async (input: object) => {
    const response = await fetch(`${base}/${playerId}/drills/attempts`, {
      method: "POST", headers, body: JSON.stringify({ assignmentId, ...input }),
    });
    expect(response.status).toBe(200);
    return response.json();
  };

  if (action === "grade") {
    expect(await post({ attemptId: "exact-grade", move: "c5a5", square: null }))
      .toMatchObject({ status: "graded", movePassed: true, clean: true });
    expect(harness.events.some(({ event, key }) => event === "evaluation" && String(key).startsWith("exact-grade:")))
      .toBe(false);
  } else {
    expect(await post({ attemptId: "exact-unavailable", move: "c5c4", square: null }))
      .toEqual({ status: "indeterminate" });
    expect(await post({ day: queue.day, defer: true })).toEqual({ status: "deferred" });
    expect(await bank.nextDrill()).toMatchObject({ due: queue.due, completed: 0, clean: 0, streak: 0 });
    const progress = await fetch(`${base}/${playerId}/progress`, { headers });
    await expect(progress.json()).resolves.toMatchObject({ practiceByTheme: [] });
  }
}, 20_000);

it("authenticates progress, validates its windows and returns an empty bank", async () => {
  const path = `${base}/Progress-Empty/progress`;
  expect((await fetch(path)).status).toBe(401);
  expect((await fetch(`${path}?games=0`, { headers })).status).toBe(400);
  expect((await fetch(`${path}?weeks=105`, { headers })).status).toBe(400);
  const response = await fetch(`${path}?games=8&weeks=2`, { headers });
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  await expect(response.json()).resolves.toMatchObject({
    playerId: "progress-empty", totals: { gamesReviewed: 0, moments: 0 },
    lastGames: { gamesReviewed: 0, limit: 8 }, weekly: [], practiceByTheme: [],
  });
});

it("returns JSON client errors for unknown games and oversized streamed bodies", async () => {
  const path = `${base}/missing/review`;
  expect((await fetch(`${path}?gameId=unknown`, { headers })).status).toBe(404);
  const unknown = await fetch(path, { method: "POST", headers, body: JSON.stringify({ gameId: "unknown" }) });
  expect(unknown.status).toBe(404);
  await expect(unknown.json()).resolves.toEqual({ error: "Game not found" });
  const streamed = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{"gameId":"'));
      controller.enqueue(new TextEncoder().encode("a".repeat(512)));
      controller.enqueue(new TextEncoder().encode('"}'));
      controller.close();
    },
  });
  const oversized = await fetch(path, { method: "POST", headers, body: streamed, duplex: "half" } as RequestInit);
  expect(oversized.status).toBe(413);
  await expect(oversized.json()).resolves.toEqual({ error: "Request body exceeds limit of 256 bytes" });
});
