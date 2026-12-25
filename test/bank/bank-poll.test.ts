import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { createClient } from "rivetkit/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ChessComRawGame } from "../../src/import/chesscom.ts";
import type { ChessRegistry } from "../../src/registry.ts";
import { startHttpServer, type RunningHttpServer } from "../../src/server/http.ts";
import { createLocalRivetHarness, waitUntil, type LocalRivetHarness } from "./rivet-harness.ts";

const RUNNER_PATH = fileURLToPath(new URL("./bank-runner.ts", import.meta.url));

function makeGame(id: number, pgnMoves: string, endTime: number): ChessComRawGame {
  return {
    url: `https://www.chess.com/game/live/${id}`,
    pgn: `[Event "Live Chess"]\n[Site "Chess.com"]\n[White "nebleroni"]\n[Black "rival${id}"]\n[Result "1-0"]\n[ECOUrl "https://www.chess.com/openings/Italian-Game"]\n\n${pgnMoves} 1-0`,
    end_time: endTime,
    time_control: "600",
    time_class: "rapid",
    rated: true,
    rules: "chess",
    white: { username: "nebleroni", rating: 1500, result: "win" },
    black: { username: `rival${id}`, rating: 1490, result: "resigned" },
  };
}

describe("mistakeBank Step 1: idempotent polling, restart schedule re-arm, HTTP API", () => {
  let mockServer: Server;
  let mockBaseUrl: string;
  let harness: LocalRivetHarness;
  let client: ReturnType<typeof createClient<ChessRegistry>>;
  let http: RunningHttpServer;

  const OWNER_TOKEN = "test-http-owner-token";
  let currentEtag = '"v1"';
  let currentGames: ChessComRawGame[] = [
    makeGame(1001, "1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5", 1732900100),
    makeGame(1002, "1. d4 d5 2. c4 e6 3. Nc3 Nf6", 1732900200),
  ];
  let archiveRequests = 0;
  let conditional304Count = 0;

  beforeAll(async () => {
    mockServer = createServer((req, res) => {
      const url = req.url ?? "/";
      if (url.endsWith("/player/nebleroni/games/archives")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            archives: [`${mockBaseUrl}/player/nebleroni/games/2026/11`],
          }),
        );
        return;
      }
      if (url.endsWith("/games/2026/11")) {
        archiveRequests++;
        if (req.headers["if-none-match"] === currentEtag) {
          conditional304Count++;
          res.writeHead(304, { etag: currentEtag });
          res.end();
          return;
        }
        res.writeHead(200, {
          "content-type": "application/json",
          etag: currentEtag,
        });
        res.end(JSON.stringify({ games: currentGames }));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => mockServer.listen(0, "127.0.0.1", resolve));
    const addr = mockServer.address() as AddressInfo;
    mockBaseUrl = `http://127.0.0.1:${addr.port}`;

    harness = await createLocalRivetHarness(RUNNER_PATH, {
      TEST_CHESSCOM_BASE_URL: mockBaseUrl,
      TEST_POLL_INTERVAL_MS: "60000",
      TEST_OVERDUE_GRACE_MS: "200",
    });
    await harness.start();
    client = createClient<ChessRegistry>({ endpoint: harness.endpoint });
    http = await startHttpServer(client, {
      port: 0,
      defaultPlayerId: "nebleroni",
      ownerToken: OWNER_TOKEN,
    });
  }, 60_000);

  afterAll(async () => {
    await http?.close();
    await client?.dispose();
    await harness?.close();
    if (mockServer) {
      mockServer.closeAllConnections();
      await new Promise<void>((resolve) => mockServer.close(() => resolve()));
    }
  }, 30_000);

  it("asks once about a name Chess.com does not know, and again only on request", async () => {
    const bank = client.mistakeBank.getOrCreate(["nobody-here"]);
    const first = await bank.pollArchives({ force: true });
    expect(first.indexError).toMatch(/^404/);
    expect(first.nextPollAt).toBeNull();
    const again = await bank.pollArchives({ force: true });
    expect(again.nextPollAt).toBeNull();
  });

  it("double poll inserts each game once and sends ETag for 304 on repeat", async () => {
    const bank = client.mistakeBank.getOrCreate(["nebleroni"]);

    const first = await bank.pollArchives({ force: true });
    expect(first.imported).toBe(2);
    expect(first.skipped).toBe(0);
    expect(first.totalGames).toBe(2);

    // Second poll with unchanged ETag -> 304 Not Modified, 0 duplicates
    const second = await bank.pollArchives({ force: true });
    expect(second.imported).toBe(0);
    expect(second.totalGames).toBe(2);
    expect(conditional304Count).toBeGreaterThanOrEqual(1);

    // Even if ETag changes and Chess.com sends the same games again -> dedup skips both
    currentEtag = '"v2"';
    const third = await bank.pollArchives({ force: true });
    expect(third.imported).toBe(0);
    expect(third.skipped).toBe(2);
    expect(third.totalGames).toBe(2);

    // Revised PGN for existing game updates the row without creating a duplicate game row
    currentEtag = '"v3"';
    currentGames = [
      makeGame(1001, "1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. c3", 1732900100),
      makeGame(1002, "1. d4 d5 2. c4 e6 3. Nc3 Nf6", 1732900200),
    ];
    const fourth = await bank.pollArchives({ force: true });
    expect(fourth.imported).toBe(0);
    expect(fourth.revised).toBe(1);
    expect(fourth.skipped).toBe(1);
    expect(fourth.totalGames).toBe(2);

    const status = await bank.getStatus();
    expect(status.counts.games).toBe(2);
    expect(status.scheduledPollCount).toBe(1);
    expect(status.lastPollAt).not.toBeNull();
    expect(status.nextPollAt).not.toBeNull();
    expect(status.timeline.some((t) => t.step === "poll")).toBe(true);
  }, 30_000);

  it("serves GET /api/players/:id/games and /status over HTTP behind owner auth", async () => {
    const authHeaders = { authorization: `Bearer ${OWNER_TOKEN}` };
    const gamesRes = await fetch(`${http.url}/api/players/nebleroni/games`, {
      headers: authHeaders,
    });
    expect(gamesRes.status).toBe(200);
    const gamesBody = (await gamesRes.json()) as {
      playerId: string;
      count: number;
      games: Array<{ gameId: string; opening: string }>;
    };
    expect(gamesBody.playerId).toBe("nebleroni");
    expect(gamesBody.count).toBe(2);
    expect(gamesBody.games.map((g) => g.gameId)).toEqual([
      "chesscom:live/1002",
      "chesscom:live/1001",
    ]);

    const statusRes = await fetch(`${http.url}/api/players/nebleroni/status`, {
      headers: authHeaders,
    });
    expect(statusRes.status).toBe(200);
    const statusBody = (await statusRes.json()) as {
      playerId: string;
      lastPollAt: number | null;
      counts: { games: number };
      scheduledPollCount: number;
    };
    expect(statusBody.playerId).toBe("nebleroni");
    expect(statusBody.lastPollAt).not.toBeNull();
    expect(statusBody.counts.games).toBe(2);
    expect(statusBody.scheduledPollCount).toBe(1);

    const rootStatusRes = await fetch(`${http.url}/status`, { headers: authHeaders });
    expect(rootStatusRes.status).toBe(200);
  }, 20_000);

  it("rejects unsupported profileId in configure and enqueueReview without arming work alarms", async () => {
    const bank = client.mistakeBank.getOrCreate(["nebleroni"]);

    await expect(
      bank.configure({ profileId: "unsupported-sf-v999" }),
    ).rejects.toThrow(/Unsupported analysis profile/i);

    await expect(
      bank.enqueueReview({
        gameId: "chesscom:live/1001",
        profileId: "unsupported-sf-v999",
      }),
    ).rejects.toThrow(/Unsupported analysis profile/i);

    const status = await bank.getStatus();
    expect(status.scheduledWorkCount).toBe(0);
  }, 20_000);

  it("survives SIGKILL restart, re-arms schedule from SQLite without duplicates, and wakes to poll", async () => {
    const bankBefore = client.mistakeBank.getOrCreate(["nebleroni"]);
    // Configure a short poll interval (1.5s) and persist nextPollAt in SQLite
    await bankBefore.configure({ pollIntervalMs: 1_500 });
    const statusBefore = await bankBefore.getStatus();
    expect(statusBefore.scheduledPollCount).toBe(1);

    // Add a 3rd game on the mock server while the runner is killed
    currentEtag = '"v4"';
    currentGames = [
      ...currentGames,
      makeGame(1003, "1. c4 e5 2. Nc3 Nf6", 1732900300),
    ];

    const pollCountBeforeRestart = archiveRequests;

    // Hard-kill runner + embedded Rivet engine and restart on the same storage dir
    await http.close();
    await client.dispose();
    await harness.restart();
    client = createClient<ChessRegistry>({ endpoint: harness.endpoint });
    http = await startHttpServer(client, {
      port: 0,
      defaultPlayerId: "nebleroni",
      ownerToken: OWNER_TOKEN,
    });

    const bankAfter = client.mistakeBank.getOrCreate(["nebleroni"]);
    // Wake the actor (also triggers onWake schedule reconciliation from SQLite)
    const statusAfterWake = await bankAfter.getStatus();
    expect(statusAfterWake.scheduledPollCount).toBe(1);
    expect(statusAfterWake.counts.games).toBeGreaterThanOrEqual(2);

    // Wait for the re-armed scheduled alarm to fire and import game 1003 automatically
    await waitUntil(
      async () => {
        const s = await bankAfter.getStatus();
        return s.counts.games === 3 && archiveRequests > pollCountBeforeRestart;
      },
      15_000,
      "re-armed poll schedule to fire after restart and import game 1003",
      async () => {
        const s = await bankAfter.getStatus();
        return JSON.stringify({
          games: s.counts.games,
          archiveRequests,
          pollCountBeforeRestart,
          scheduledPollCount: s.scheduledPollCount,
          alarms: s.scheduledAlarms,
        });
      },
    );

    // Verify still exactly one poll alarm armed and zero duplicate games
    const finalStatus = await bankAfter.getStatus();
    expect(finalStatus.counts.games).toBe(3);
    expect(finalStatus.scheduledPollCount).toBe(1);

    // Restore a longer interval so background polls don't churn during teardown
    await bankAfter.configure({ pollIntervalMs: 60_000 });
  }, 60_000);
});
