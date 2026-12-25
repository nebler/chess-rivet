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
  const playerId = "pinned-owner";
  const nemesis = client.nemesis.getOrCreate([playerId]);
  const review = (gameId: string, playedAt: number) => nemesis.applyGame(gameId, "v1", [{
    gameId, momentId: gameId, ply: 2, moveNumber: 2, kind: "missed-threat", tags: ["missed-threat"],
    patternKey: "missed-threat:fork", beforeWin: 50, afterWin: 15, drop: 35,
    fen: "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2",
    playedUci: "a2a3", playedSan: "a3", bestUci: "g1f3", bestSan: "Nf3", opening: "King's Pawn",
    color: "white", result: "loss", playedAt, opponent: "rival",
  }], { authToken: "test-internal" });
  await review("first", 1);
  const { commitHash } = await review("second", 2);
  const match = client.match.getOrCreate([matchId]);
  const evidence = { patternKey: "fork", source: "commit", gamesSeen: 2 };
  const pinned = { nemesisCommit: commitHash, plan: { id: "fork", ...evidence } };
  expect(await match.start({ playerId, ownerColor: "white" })).toMatchObject(pinned);
  const latest = await review("third", 3);
  expect(latest.commitHash).not.toBe(commitHash);
  expect(await match.start({ playerId, ownerColor: "white" })).toMatchObject(pinned);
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
  expect(await resumed.get({ matchId })).toMatchObject(pinned);
  await harness.waitForEvent((event) => event.seed === "recovery:1" &&
    harness.events.indexOf(event) >= restartEventCursor, 15_000, "bot computation after restart");
  await expect.poll(async () => (await resumed.get({ matchId })).history.length, { timeout: 15_000 }).toBe(2);
  await resumed.recover();
  expect((await resumed.get({ matchId })).history[1]?.decision).toEqual({ planId: "fork", reason: "Test fork plan", ...evidence });
  expect((await resumed.move(input)).history.map(({ by }) => by)).toEqual(["owner", "bot"]);
  expect(harness.events.filter((event) => event.seed === "recovery:1")).toHaveLength(2);
  await resumed.resign({ matchId });
  await resumed.recover();
  await resumed.recover();
  const bank = client.mistakeBank.get([playerId]);
  const games = (await bank.listGames()).games.filter((game) => game.gameId === `rematch:${matchId}`);
  expect(games).toHaveLength(1);
  expect(games[0]).toMatchObject({ nemesisCommit: commitHash });
}, 60_000);

it("starts a Black owner's game and imports resignation without a read or a recovery alarm", async () => {
  const matchId = "resign-thinking";
  const playerId = "resign-owner";
  const match = client.match.getOrCreate([matchId]);
  await match.start({ playerId, ownerColor: "black" });
  await harness.waitForEvent(event => event.seed === "resign-thinking:0", 1_500, "first bot move");
  expect(await match.resign({ matchId })).toMatchObject({ status: "resigned", history: [] });
  // With a move of your own it is a game, also when Nemesis is still thinking.
  const second = client.match.getOrCreate(["resign-thinking-2"]);
  await second.start({ playerId, ownerColor: "white" });
  await second.move({ matchId: "resign-thinking-2", ply: 0, uci: "e2e4", clientMoveId: "own" });
  await harness.waitForEvent(event => event.seed === "resign-thinking-2:1", 1_500, "bot move");
  expect(await second.resign({ matchId: "resign-thinking-2" })).toMatchObject({ status: "resigned" });
  const bank = client.mistakeBank.get([playerId]);
  await expect.poll(async () => (await bank.listGames()).games.map(game => game.gameId),
    { timeout: 1_500 }).toEqual(["rematch:resign-thinking-2"]);
  // Without one there is nothing to learn from.
  expect((await match.get({ matchId })).importStatus).toEqual({ state: "imported" });
}, 20_000);

it("starts from a chosen opening, keeps it, and saves the game with the moves that were set up", async () => {
  const matchId = "opening";
  const playerId = "opening-owner";
  const match = client.match.getOrCreate([matchId]);
  const opening = ["d2d4", "e7e5", "d4e5", "b8c6"];
  const started = await match.start({ playerId, ownerColor: "white", opening });
  expect(started).toMatchObject({ status: "ongoing", botThinking: false, opening: { moves: opening, name: expect.stringContaining("Englund") } });
  expect(started.history.map(({ uci, by }) => [uci, by])).toEqual([["d2d4", "owner"], ["e7e5", "bot"], ["d4e5", "owner"], ["b8c6", "bot"]]);
  await match.move({ matchId, ply: 4, uci: "g1f3", clientMoveId: "own" });
  await expect.poll(async () => (await match.get({ matchId })).history.length, { timeout: 8_000 }).toBe(6);
  await match.resign({ matchId });
  const games = async (id: string) => (await client.mistakeBank.getOrCreate([id]).listGames()).games;
  await expect.poll(async () => (await games(playerId)).length, { timeout: 8_000 }).toBe(1);
  expect((await games(playerId))[0]!.pgn).toMatch(/\[OpeningPlies "4"\][\s\S]*1\. d4 e5 2\. dxe5 Nc6 3\. Nf3/);

  // Nemesis to move after the opening: it answers on its own. Given up before a move of your own, nothing is saved.
  const black = client.match.getOrCreate(["opening-black"]);
  await black.start({ playerId: "opening-black-owner", ownerColor: "black", opening: ["e2e4", "c7c5"] });
  await expect.poll(async () => (await black.get({ matchId: "opening-black" })).history.length, { timeout: 8_000 }).toBe(3);
  await black.resign({ matchId: "opening-black" });
  await expect.poll(async () => (await black.get({ matchId: "opening-black" })).importStatus?.state, { timeout: 8_000 }).toBe("imported");
  expect(await games("opening-black-owner")).toEqual([]);

  for (const [i, bad] of [["e2e5"], ["e2e4", "e2e4"], ["nonsense"], []].entries()) {
    await expect(client.match.getOrCreate(["opening-bad-" + i]).start({ playerId, ownerColor: "white", opening: bad }))
      .rejects.toThrow("can’t be played");
  }
  // This one is named after its mate, so the player gets to give it.
  const mate = ["f2f3", "e7e5", "g2g4", "d8h4"], fool = client.match.getOrCreate(["opening-mate"]);
  expect(await fool.start({ playerId, ownerColor: "black", opening: mate }))
    .toMatchObject({ status: "ongoing", botThinking: false, opening: { moves: mate.slice(0, 3), name: "Barnes Opening: Fool's Mate" } });
}, 40_000);

it("backs off failed bot turns across reads and recovery calls, then replies autonomously", async () => {
  const matchId = "retry";
  const match = client.match.getOrCreate([matchId]);
  const attempts = () => harness.events.filter(event => event.seed === "retry:0");
  await match.start({ playerId: "retry-owner", ownerColor: "black" });
  for (const failures of [1, 2]) {
    await expect.poll(async () => (await match.get({ matchId })).botRetry?.failures,
      { timeout: 8_000 }).toBe(failures);
    const { botRetry, botThinking } = await match.get({ matchId });
    expect(botThinking).toBe(true);
    expect(botRetry!.retryAt - Number(attempts()[failures - 1]!.at)).toBeGreaterThanOrEqual(failures * 2_000);
    await match.recover();
    expect((await match.get({ matchId })).botRetry).toEqual(botRetry);
    expect(attempts()).toHaveLength(failures);
    await expect.poll(() => attempts().length, { timeout: 9_000 }).toBe(failures + 1);
    expect(Number(attempts()[failures]!.at)).toBeGreaterThanOrEqual(botRetry!.retryAt);
  }
  await expect.poll(async () => (await match.get({ matchId })).history.length).toBe(1);
  expect((await match.get({ matchId })).botRetry).toBeUndefined();
  expect(attempts()).toHaveLength(3);
}, 25_000);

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

it("streams only new Nemesis commits for the subscribed player", async () => {
  const url = harness.events.findLast((event) => event.event === "http")!.url;
  const path = `${url}/api/players/profile-owner/nemesis/events`;
  expect((await fetch(path)).status).toBe(401);
  const controller = new AbortController();
  try {
    const response = await fetch(path, {
      headers: { authorization: "Bearer test-owner-token" },
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]),
    });
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    async function nextEvent() {
      while (!buffer.includes("\n\n")) {
        const { done, value } = await reader.read();
        if (done) throw new Error("Profile stream closed early");
        buffer += decoder.decode(value, { stream: true });
      }
      const end = buffer.indexOf("\n\n");
      const [event, data] = buffer.slice(0, end).split("\n");
      buffer = buffer.slice(end + 2);
      return [event, JSON.parse(data!.slice("data: ".length))];
    }
    expect(await nextEvent()).toEqual(["event: ready", {}]);
    const profile = client.nemesis.getOrCreate(["profile-owner"]);
    const meta = { authToken: "test-internal" };
    await client.nemesis.getOrCreate(["other-profile"]).applyGame("other", "v1", [], meta);
    const first = await profile.applyGame("first", "v1", [], meta);
    expect(await nextEvent()).toEqual(["event: profileUpdated", { gameId: "first", commitHash: first.commitHash }]);
    expect((await profile.applyGame("first", "v1", [], meta)).alreadyApplied).toBe(true);
    const second = await profile.applyGame("second", "v1", [], meta);
    expect(await nextEvent()).toEqual(["event: profileUpdated", { gameId: "second", commitHash: second.commitHash }]);
  } finally {
    controller.abort();
  }
}, 15_000);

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

it("returns JSON client errors for invalid match inputs and preserves the move receipt", async () => {
  const url = harness.events.findLast((event) => event.event === "http")!.url;
  const base = `${url}/api/players/validation/matches`;
  const headers = { authorization: "Bearer test-owner-token", "content-type": "application/json" };
  const post = (url: string, body: unknown) =>
    fetch(url, { method: "POST", headers, body: JSON.stringify(body) });

  for (const body of [{ initialFen: "bad fen" }, { initialFen: null }, { ownerColor: 1 }, []]) {
    const response = await post(base, body);
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toHaveProperty("error");
  }

  expect((await post(base, { initialFen: "x".repeat(65_536) })).status).toBe(413);
  const started = await post(base, { ownerColor: "white" });
  expect(started.status).toBe(201);
  const { matchId, nemesisCommit } = await started.json();
  expect(nemesisCommit).toBeNull();

  const moves = `${base}/${matchId}/moves`;
  const move = { ply: 0, uci: "e2e4", clientMoveId: "one" };
  expect((await post(moves, { ...move, ply: -1 })).status).toBe(400);
  expect((await post(moves, { ...move, uci: "e2e5" })).status).toBe(400);
  expect((await post(moves, { ...move, ply: 1 })).status).toBe(409);
  expect((await post(`${base}/00000000-0000-0000-0000-000000000000/moves`, move)).status).toBe(404);

  for (let retry = 0; retry < 2; retry++) {
    const accepted = await post(moves, move);
    expect(accepted.status).toBe(200);
    const { history } = await accepted.json();
    expect(history.filter(({ by }: { by: string }) => by === "owner")).toEqual([
      expect.objectContaining({ uci: "e2e4", by: "owner" }),
    ]);
  }
  expect((await post(moves, { ...move, uci: "d2d4" })).status).toBe(409);
}, 15_000);

it("stops importing an invalid game without exposing bank errors", async () => {
  const matchId = "import-invalid";
  const match = client.match.getOrCreate([matchId]);
  await match.start({ playerId: "invalid-owner", ownerColor: "white" });
  await match.move({ matchId, ply: 0, uci: "e2e4", clientMoveId: "own" });
  await match.resign({ matchId });
  await match.recover();
  expect((await match.get({ matchId })).importStatus).toEqual({ state: "failed" });
  await match.recover();
  expect(harness.events.filter(event => event.event === "importAttempt" && event.id === matchId)).toHaveLength(1);
}, 15_000);

it("keeps one game and its pinned profile when the bank accepts an import but the acknowledgement is lost", async () => {
  const matchId = "import-lost-ack";
  const playerId = "lost-ack-owner";
  const profile = client.nemesis.getOrCreate([playerId]);
  const { commitHash } = await profile.applyGame("original", "v1", [], { authToken: "test-internal" });
  const match = client.match.getOrCreate([matchId]);
  await match.start({ playerId, ownerColor: "white", initialFen: "7k/5Q2/6K1/8/8/8/8/8 w - - 0 1" });
  await match.move({ matchId, ply: 0, uci: "f7g7", clientMoveId: "mate" });
  await expect.poll(async () => (await match.get({ matchId })).importStatus, { timeout: 5_000 })
    .toMatchObject({ state: "retrying", failures: 1 });
  const bank = client.mistakeBank.get([playerId]);
  const first = (await bank.listGames()).games;
  expect(first).toMatchObject([{ gameId: `rematch:${matchId}`, nemesisCommit: commitHash }]);
  const { pgnHash, importedAt } = first[0]!;
  await profile.applyGame("newer", "v1", [], { authToken: "test-internal" });
  await harness.waitForEvent(event => event.event === "imported" && event.id === matchId, 10_000, "acknowledged retry");
  await match.recover();
  expect(await match.get({ matchId })).toMatchObject({ importStatus: { state: "imported" }, nemesisCommit: commitHash });
  const receipt = { pgnHash, nemesisCommit: commitHash };
  const attempts = harness.events.filter(event => event.event === "importAttempt" && event.id === matchId);
  expect(attempts).toMatchObject([receipt, receipt]);
  expect((await bank.listGames()).games).toMatchObject([{ ...receipt, importedAt, gameId: `rematch:${matchId}` }]);
}, 20_000);

it("backs off imports and publishes exactly once after a restart without client activity", async () => {
  const matchId = "import-retry";
  const playerId = "retry-import-owner";
  const match = client.match.getOrCreate([matchId]);
  const attempts = () => harness.events.filter(event => event.event === "importAttempt" && event.id === matchId);
  await match.start({ playerId, ownerColor: "white" });
  await match.move({ matchId, ply: 0, uci: "e2e4", clientMoveId: "own" });
  expect((await match.resign({ matchId })).importStatus).toEqual({ state: "pending" });
  let deadline = 0;
  for (const failures of [1, 2]) {
    await expect.poll(async () => (await match.get({ matchId })).importStatus,
      { timeout: 8_000 }).toMatchObject({ state: "retrying", failures });
    const { importStatus } = await match.get({ matchId });
    if (importStatus?.state !== "retrying") throw new Error("Missing retry deadline");
    const at = Number(attempts()[failures - 1]!.at);
    expect(at).toBeGreaterThanOrEqual(deadline);
    deadline = importStatus.retryAt;
    expect(deadline - at).toBeGreaterThanOrEqual(2_000 * failures);
    await match.recover();
    expect((await match.get({ matchId })).importStatus).toEqual({ state: "retrying", failures, retryAt: deadline });
    expect(attempts()).toHaveLength(failures);
  }
  await client.dispose();
  await harness.restart({ TEST_IMPORT_RECOVERED: "1" });
  await harness.waitForEvent(event => event.event === "imported" && event.id === matchId,
    30_000, "scheduled rematch import after restart");
  client = createClient<ChessRegistry>({ endpoint: harness.endpoint });
  const resumed = client.match.get([matchId]);
  await resumed.recover();
  expect((await resumed.get({ matchId })).importStatus).toEqual({ state: "imported" });
  expect(attempts()).toHaveLength(3);
  expect(Number(attempts()[2]!.at)).toBeGreaterThanOrEqual(deadline);
  const games = (await client.mistakeBank.get([playerId]).listGames()).games;
  expect(games.map(game => game.gameId)).toEqual([`rematch:${matchId}`]);
}, 75_000);
