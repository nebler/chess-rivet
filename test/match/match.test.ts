import { fileURLToPath } from "node:url";
import { createClient } from "rivetkit/client";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { ChessRegistry } from "../../src/registry.ts";
import { createLocalRivetHarness, type LocalRivetHarness } from "../bank/rivet-harness.ts";

let harness: LocalRivetHarness;
let client: ReturnType<typeof createClient<ChessRegistry>>;

beforeAll(async () => {
  harness = await createLocalRivetHarness(fileURLToPath(new URL("./runner.ts", import.meta.url)));
  await harness.start({ TEST_PAUSE_REPLY: "1" });
  client = createClient<ChessRegistry>({ endpoint: harness.endpoint });
}, 60_000);

afterAll(async () => {
  await client?.dispose();
  await harness?.close();
}, 30_000);

it("deduplicates owner moves and recovers exactly one bot reply after a runner kill", async () => {
  const matchId = "recovery";
  const match = client.match.getOrCreate([matchId]);
  await match.start({ playerId: "owner", ownerColor: "white" });
  const input = { matchId, ply: 0, uci: "e2e4", clientMoveId: "first" };
  await expect(match.move({ ...input, uci: "e2e4q" })).rejects.toThrow("Illegal promotion");
  expect(await match.move(input)).toMatchObject({ botThinking: true, history: [{ uci: "e2e4" }] });
  expect((await match.move(input)).history).toHaveLength(1);
  await expect(match.move({ ...input, uci: "d2d4" })).rejects.toThrow("Move ID already used");
  await expect(match.move({ ...input, clientMoveId: "stale" })).rejects.toThrow("current turn");
  await harness.waitForEvent((event) => event.seed === "recovery:1", 10_000, "bot computation");
  await client.dispose();
  const restartEventCursor = harness.events.length;
  await harness.restart({ TEST_PAUSE_REPLY: "0" });
  client = createClient<ChessRegistry>({ endpoint: harness.endpoint });
  const resumed = client.match.get([matchId]);
  await resumed.get({ matchId });
  await harness.waitForEvent((event) => event.seed === "recovery:1" &&
    harness.events.indexOf(event) >= restartEventCursor, 15_000, "bot computation after restart");
  await expect.poll(async () => (await resumed.get({ matchId })).history.length, { timeout: 15_000 }).toBe(2);
  await resumed.recover();
  expect((await resumed.move(input)).history.map(({ by }) => by)).toEqual(["owner", "bot"]);
  expect(harness.events.filter((event) => event.seed === "recovery:1")).toHaveLength(2);
}, 60_000);

it("publishes checkmate to the mistake bank and completes its review", async () => {
  const matchId = "mate";
  const playerId = "owner";
  const match = client.match.getOrCreate([matchId]);
  await match.start({ playerId, ownerColor: "white", initialFen: "7k/5Q2/6K1/8/8/8/8/8 w - - 0 1" });
  expect(await match.move({ matchId, ply: 0, uci: "f7g7", clientMoveId: "mate" }))
    .toMatchObject({ status: "checkmate", result: "1-0", botThinking: false });
  const bank = client.mistakeBank.get([playerId]);
  await expect.poll(async () => (await bank.listGames()).games.find(({ gameId }) => gameId === "rematch:mate"),
    { timeout: 15_000 }).toMatchObject({ provider: "rematch", reviewPhase: "completed" });
}, 25_000);

it.each([
  ["stalemate", "7k/5Q2/6K1/8/8/8/8/8 b - - 0 1", "stalemate"],
  ["material", "7k/8/6K1/8/8/8/8/8 w - - 0 1", "draw"],
  ["fifty", "7k/8/6K1/8/8/8/Q7/8 w - - 100 51", "draw"],
] as const)("detects %s at the starting position", async (id, initialFen, status) => {
  expect(await client.match.getOrCreate([id]).start({ playerId: "owner", ownerColor: "white", initialFen }))
    .toMatchObject({ status, result: "1/2-1/2", botThinking: false });
});

it("authenticates match routes and streams live match events", async () => {
  const url = harness.events.findLast((event) => event.event === "http")!.url;
  const base = `${url}/api/players/web-owner/matches`;
  const headers = { authorization: "Bearer test-owner-token", "content-type": "application/json" };
  expect((await fetch(base, { method: "POST" })).status).toBe(401);
  const started = await fetch(base, { method: "POST", headers, body: JSON.stringify({ ownerColor: "white" }) });
  expect(started.status).toBe(201);
  const { matchId } = await started.json();
  const path = `${base}/${matchId}`;
  expect((await fetch(`${base}/00000000-0000-0000-0000-000000000000`, { headers })).status).toBe(404);
  expect((await fetch(path.replace("web-owner", "other-owner"), { headers })).status).toBe(404);
  const controller = new AbortController();
  try {
    const events = await fetch(`${path}/events`, { headers, signal: controller.signal });
    expect(events.headers.get("content-type")).toContain("text/event-stream");
    const reader = events.body!.getReader();
    const decoder = new TextDecoder();
    let received = "";
    async function readUntil(match: RegExp) {
      while (!match.test(received)) {
        const { done, value } = await reader.read();
        if (done) throw new Error(`Event stream closed before ${match}`);
        received += decoder.decode(value, { stream: true });
      }
    }
    await readUntil(/event: state/);
    const input = { ply: 0, uci: "e2e4", clientMoveId: "first" };
    const move = await fetch(`${path}/moves`, { method: "POST", headers, body: JSON.stringify(input) });
    expect(move.status).toBe(200);
    expect((await fetch(`${path}/moves`, {
      method: "POST", headers, body: JSON.stringify({ ...input, clientMoveId: "stale" }),
    })).status).toBe(409);
    await readUntil(/event: movePlayed\ndata: [^\n]*"by":"bot"/);
    expect((await fetch(`${path}/resign`, { method: "POST", headers })).status).toBe(200);
    await readUntil(/event: finished/);
  } finally {
    controller.abort();
  }
}, 15_000);

it("detects threefold repetition from persisted move history", async () => {
  const matchId = "repetition";
  const match = client.match.getOrCreate([matchId]);
  await match.start({ playerId: "owner", ownerColor: "white" });
  for (const [turn, uci] of ["g1f3", "f3g1", "g1f3", "f3g1"].entries()) {
    await match.move({ matchId, ply: turn * 2, uci, clientMoveId: String(turn) });
    await match.recover();
    await expect.poll(async () => (await match.get({ matchId })).history.length).toBe(turn * 2 + 2);
  }
  expect(await match.get({ matchId })).toMatchObject({ status: "draw", result: "1/2-1/2" });
}, 20_000);
