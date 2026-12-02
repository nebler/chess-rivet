import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { createClient } from "rivetkit/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ChessComRawGame } from "../../src/import/chesscom.ts";
import type { ChessRegistry } from "../../src/registry.ts";
import {
  createLocalRivetHarness,
  type LocalRivetHarness,
} from "./rivet-harness.ts";

const RUNNER_PATH = fileURLToPath(new URL("./bank-runner.ts", import.meta.url));

function makeGame(id: number, account = "nebleroni"): ChessComRawGame {
  return {
    url: `https://www.chess.com/game/live/${id}`,
    pgn: `[Event "Live Chess"]\n[White "${account}"]\n[Black "opp${id}"]\n[Result "1-0"]\n\n1. e4 e5 2. Nf3 Nc6 1-0`,
    end_time: 1732900000 + id,
    time_control: "600",
    time_class: "rapid",
    rated: true,
    rules: "chess",
    white: { username: account, rating: 1500, result: "win" },
    black: { username: `opp${id}`, rating: 1490, result: "resigned" },
  };
}

describe("P1-3 coalescing, P1-4 lost-alarm recovery & natural sleep, P1-7 persisted actor backoff", () => {
  let mockServer: Server;
  let mockBaseUrl: string;
  let harness: LocalRivetHarness;
  let client: ReturnType<typeof createClient<ChessRegistry>>;

  let gamesByPlayer = new Map<string, ChessComRawGame[]>();
  let indexRequestsByPlayer = new Map<string, number>();
  let index429Players = new Set<string>();
  let slowIndexPlayer: string | null = null;
  let slowIndexStartedResolve: (() => void) | null = null;
  let slowIndexReleaseResolve: (() => void) | null = null;

  beforeAll(async () => {
    mockServer = createServer(async (req, res) => {
      const url = req.url ?? "/";
      const idxMatch = /^\/player\/([^/]+)\/games\/archives$/.exec(url);
      if (idxMatch) {
        const player = decodeURIComponent(idxMatch[1]!).toLowerCase();
        indexRequestsByPlayer.set(player, (indexRequestsByPlayer.get(player) ?? 0) + 1);

        if (slowIndexPlayer === player) {
          slowIndexStartedResolve?.();
          slowIndexStartedResolve = null;
          await new Promise<void>((resolve) => {
            slowIndexReleaseResolve = resolve;
          });
        }

        if (index429Players.has(player)) {
          res.writeHead(429, { "retry-after": "60" });
          res.end("Too Many Requests");
          return;
        }

        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            archives: [`${mockBaseUrl}/player/${player}/games/2026/11`],
          }),
        );
        return;
      }

      const monthMatch = /^\/player\/([^/]+)\/games\/2026\/11$/.exec(url);
      if (monthMatch) {
        const player = decodeURIComponent(monthMatch[1]!).toLowerCase();
        const games = gamesByPlayer.get(player) ?? [];
        res.writeHead(200, {
          "content-type": "application/json",
          etag: `"${player}-${games.length}"`,
        });
        res.end(JSON.stringify({ games }));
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
      TEST_OVERDUE_GRACE_MS: "150",
      TEST_RECOVERY_WAKE_DELAY_MS: "400",
      TEST_SLEEP_TIMEOUT_MS: "700",
      TEST_CRASH_AFTER_COMMIT_OP: "configure",
      TEST_CRASH_AFTER_COMMIT_PLAYER: "lost-alarm-player",
    });
    await harness.start();
    client = createClient<ChessRegistry>({ endpoint: harness.endpoint });
  }, 60_000);

  afterAll(async () => {
    await client?.dispose();
    await harness?.close();
    if (mockServer) {
      mockServer.closeAllConnections();
      await new Promise<void>((resolve) => mockServer.close(() => resolve()));
    }
  }, 30_000);

  it("re-sending an unchanged configuration (as on every server start) keeps the persisted poll deadline", async () => {
    const player = "restart-config-player";
    gamesByPlayer.set(player, []);
    const bank = client.mistakeBank.getOrCreate([player]);
    await bank.configure({ account: player, pollIntervalMs: 60_000 });
    const before = await bank.getStatus();
    await new Promise((r) => setTimeout(r, 50));
    await bank.configure({ account: player, pollIntervalMs: 60_000 });
    const after = await bank.getStatus();
    expect(after.nextPollAt).toBe(before.nextPollAt);
    // A real change still moves the deadline.
    await bank.configure({ account: player, pollIntervalMs: 90_000 });
    const changed = await bank.getStatus();
    expect(changed.nextPollAt).not.toBe(before.nextPollAt);
  }, 30_000);

  it("P1-3: coalesces concurrent timer and manual pollArchives calls into 1 upstream fetch and serializes schedule reconciliation", async () => {
    const player = "coalesce-player";
    gamesByPlayer.set(player, [makeGame(3001, player)]);
    slowIndexPlayer = player;
    const fetchStarted = new Promise<void>((resolve) => {
      slowIndexStartedResolve = resolve;
    });

    const bank = client.mistakeBank.getOrCreate([player]);
    await bank.configure({ account: player, pollIntervalMs: 60_000 });

    // Launch manual poll + simulated timer poll concurrently while index fetch is in flight.
    const manualPoll = bank.pollArchives({ force: true });
    await fetchStarted;
    const timerPoll = bank.pollArchives({ force: false });

    // Release the single upstream fetch.
    slowIndexPlayer = null;
    slowIndexReleaseResolve?.();
    slowIndexReleaseResolve = null;

    const [r1, r2] = await Promise.all([manualPoll, timerPoll]);
    expect(indexRequestsByPlayer.get(player)).toBe(1);
    expect([r1.coalesced, r2.coalesced]).toContain(true);
    expect(r1.totalGames).toBe(1);
    expect(r2.totalGames).toBe(1);

    // Concurrent schedule reconciliations via configure leave exactly 1 poll alarm.
    await Promise.all([
      bank.configure({ pollIntervalMs: 61_000 }),
      bank.configure({ pollIntervalMs: 62_000 }),
      bank.configure({ pollIntervalMs: 63_000 }),
    ]);
    const status = await bank.getStatus();
    expect(status.scheduledPollCount).toBe(1);
    expect(status.scheduledRecoveryCount).toBe(0);
  }, 30_000);

  it("P1-4 (natural sleep): actor sleeps naturally (onSleep barrier) and wakes on its scheduled alarm with zero RPCs", async () => {
    const player = "sleep-natural";
    gamesByPlayer.set(player, [makeGame(4001, player)]);

    const bank = client.mistakeBank.getOrCreate([player]);
    await bank.configure({ account: player, pollIntervalMs: 1_800 });
    await bank.pollArchives({ force: true });

    const beforeSleepIdx = harness.events.length;
    // Wait for explicit onSleep barrier (proves actor genuinely went to sleep, no fixed wait!).
    await harness.waitForEvent(
      (ev) => ev.event === "onSleep" && ev.playerId === player && harness.events.indexOf(ev) >= beforeSleepIdx,
      15_000,
      "actor to sleep naturally past sleepTimeoutMs",
    );

    // Add a second game while the actor is asleep; send ZERO RPCs!
    gamesByPlayer.set(player, [makeGame(4001, player), makeGame(4002, player)]);
    const afterSleepIdx = harness.events.length;

    // Actor MUST wake from natural sleep via its scheduled alarm and import game 4002.
    await harness.waitForEvent(
      (ev) =>
        ev.event === "onWake" &&
        ev.playerId === player &&
        harness.events.indexOf(ev) >= afterSleepIdx,
      15_000,
      "sleeping actor to wake on its poll alarm without any RPC",
    );
    await harness.waitForEvent(
      (ev) =>
        ev.event === "afterPoll" &&
        ev.playerId === player &&
        ev.totalGames === 2 &&
        harness.events.indexOf(ev) >= afterSleepIdx,
      15_000,
      "woken actor to import game 4002 automatically",
    );

    // Restore long poll interval to avoid background churn.
    await bank.configure({ pollIntervalMs: 60_000 });
  }, 40_000);

  it("P1-4 (lost-alarm recovery): SIGKILL right after SQLite commit and BEFORE schedule registration recovers automatically with ZERO RPCs afterwards", async () => {
    const player = "lost-alarm-player";
    gamesByPlayer.set(player, [makeGame(5001, player)]);

    const bank = client.mistakeBank.getOrCreate([player]);

    // Trigger configure({ pollIntervalMs: 800 }) — commits nextPollAt to SQLite, then pauses
    // BEFORE post-commit reconcilePollSchedule runs!
    let killed = false;
    let earlyConfigErr: unknown = null;
    const inFlightConfig = bank
      .configure({ account: player, pollIntervalMs: 800 })
      .catch((err) => {
        if (!killed) earlyConfigErr = err;
        return undefined;
      });

    await Promise.race([
      harness.waitForEvent(
        (ev) =>
          ev.event === "afterSqliteCommitBeforeSchedule" &&
          ev.playerId === player &&
          ev.operation === "configure",
        20_000,
        "configure SQLite commit barrier before schedule registration",
      ),
      inFlightConfig.then(() => {
        if (!killed) {
          throw new Error(
            `configure() finished/rejected before hitting barrier: ${String(earlyConfigErr)}`,
          );
        }
      }),
    ]);

    // Hard SIGKILL right after SQLite commit and BEFORE schedule registration!
    killed = true;
    await harness.kill();
    await Promise.race([inFlightConfig, new Promise((r) => setTimeout(r, 500))]);
    await client.dispose();

    // Restart cleanly on the same storage dir and send ZERO RPCs to the actor!
    const restartEventCursor = harness.events.length;
    await harness.start({
      TEST_CRASH_AFTER_COMMIT_OP: "",
      TEST_CRASH_AFTER_COMMIT_PLAYER: "",
    });

    // Durable pre-commit recovery wake MUST fire on its own, reconcile pollArchives from
    // SQLite, and automatically import game 5001 — with ZERO RPCs sent after restart!
    await harness.waitForEvent(
      (ev) =>
        ev.event === "afterPoll" &&
        ev.playerId === player &&
        ev.totalGames === 1 &&
        harness.events.indexOf(ev) >= restartEventCursor,
      30_000,
      "durable recovery wake to reconcile lost poll alarm and import game 5001 with zero RPCs",
    );

    // Only AFTER proving automatic recovery do we reconnect to verify final state & quiet interval.
    client = createClient<ChessRegistry>({ endpoint: harness.endpoint });
    const recoveredBank = client.mistakeBank.getOrCreate([player]);
    const status = await recoveredBank.getStatus();
    expect(status.counts.games).toBe(1);
    expect(status.scheduledPollCount).toBe(1);
    expect(status.scheduledRecoveryCount).toBe(0);

    await recoveredBank.configure({ pollIntervalMs: 60_000 });
  }, 60_000);
  it("P1-7: actor persists index 429 Retry-After in SQLite and makes 0 upstream requests while backed off", async () => {
    const player = "backoff-actor";
    index429Players.add(player);

    const bank = client.mistakeBank.getOrCreate([player]);
    await bank.configure({ account: player, pollIntervalMs: 600_000 });

    // 1. First poll hits 429 with Retry-After: 60s
    const first = await bank.pollArchives({ force: true });
    expect(first.rateLimited).toBe(true);
    expect(first.indexStatus).toBe("rate_limited");
    expect(indexRequestsByPlayer.get(player)).toBe(1);

    const status = await bank.getStatus();
    expect(status.config.indexFailures).toBe(1);
    expect(status.config.indexNextPollAt).toBeGreaterThan(Date.now());

    // Restart and verify both the actor deadline and the shared origin cooldown survive.
    await client.dispose();
    await harness.restart();
    client = createClient<ChessRegistry>({ endpoint: harness.endpoint });
    const restarted = client.mistakeBank.getOrCreate([player]);
    const second = await restarted.pollArchives({ force: true });
    expect(second.backedOff).toBe(true);
    expect(second.indexStatus).toBe("backed_off");
    expect(indexRequestsByPlayer.get(player)).toBe(1);

    const other = client.mistakeBank.getOrCreate(["other-after-restart"]);
    expect(await other.pollArchives({ force: true })).toMatchObject({ indexStatus: "backed_off" });
    expect(indexRequestsByPlayer.get("other-after-restart")).toBeUndefined();
  }, 50_000);
});
