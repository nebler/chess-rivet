import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { createClient } from "rivetkit/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ChessComRawGame } from "../../src/import/chesscom.ts";
import type { ChessRegistry } from "../../src/registry.ts";
import { withBankReview } from "../../src/server/analysis/game-cache.ts";
import {
  createLocalRivetHarness,
  waitUntil,
  type LocalRivetHarness,
} from "../bank/rivet-harness.ts";

const RUNNER_PATH = fileURLToPath(new URL("./review-runner.ts", import.meta.url));

// 16-ply (8-move) valid chess game -> 17 positions (takes 5 slices at sliceSize=4)
const TEST_PGN = `[Event "Live Chess"]
[Site "Chess.com"]
[White "nebleroni"]
[Black "tactician"]
[Result "0-1"]
[ECOUrl "https://www.chess.com/openings/Italian-Game"]

1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. d3 Nf6 5. O-O O-O 6. c3 d6 7. Bb3 a6 8. Nbd2 Ba7 0-1`;

const SAMPLE_GAME: ChessComRawGame = {
  url: "https://www.chess.com/game/live/777001",
  pgn: TEST_PGN,
  end_time: 1732950000,
  time_control: "600",
  time_class: "rapid",
  rated: true,
  rules: "chess",
  white: { username: "nebleroni", rating: 1520, result: "resigned" },
  black: { username: "tactician", rating: 1530, result: "win" },
};

describe("Step 3: resumable review, crash/restart mid-review, and nemesis commit", () => {
  let mockServer: Server;
  let mockBaseUrl: string;
  let harness: LocalRivetHarness;
  let client: ReturnType<typeof createClient<ChessRegistry>>;

  beforeAll(async () => {
    mockServer = createServer((req, res) => {
      const url = req.url ?? "/";
      if (url.endsWith("/games/archives")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            archives: [`${mockBaseUrl}/player/nebleroni/games/2026/11`],
          }),
        );
        return;
      }
      if (url.endsWith("/games/2026/11")) {
        res.writeHead(200, { "content-type": "application/json", etag: '"rev-test-1"' });
        res.end(JSON.stringify({ games: [SAMPLE_GAME] }));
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
      TEST_SLICE_SIZE: "4",
      TEST_LEASE_MS: "2500",
      TEST_EVAL_DELAY_MS: "5",
      TEST_CRASH_AFTER_NEMESIS_PLAYER: "crash-after-nemesis",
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

  it("kill/restart mid-review resumes from checkpoint and completes once with identical moments and 1 nemesis commit", async () => {
    // 1. Run an uninterrupted baseline review for player "baseline-player"
    const baselineBank = client.mistakeBank.getOrCreate(["baseline-player"]);
    await baselineBank.configure({ account: "nebleroni", autoReview: false, pollIntervalMs: 600_000 });
    const basePoll = await baselineBank.pollArchives({ force: true });
    expect(basePoll.imported).toBe(1);

    // Run all slices uninterrupted in one call (sliceSize=4, 17 positions -> 5 slices)
    const baseWork = await baselineBank.processWork({ maxSlices: 10, sliceSize: 4, rearmNext: false });
    expect(baseWork.slicesRun).toBe(5);
    expect(baseWork.outcomes.at(-1)?.status).toBe("completed");

    const gameId = "chesscom:live/777001";
    const baselineReview = await baselineBank.getReview({ gameId });
    expect(baselineReview).not.toBeNull();
    expect(baselineReview!.review?.phase).toBe("completed");
    expect(baselineReview!.moments.length).toBe(2);
    expect(baselineReview!.review?.nemesisCommitHash).toBeTruthy();

    // 2. Now run player "crash-player", advance 2 slices (8 of 17 positions), then SIGKILL mid-review!
    const crashBank = client.mistakeBank.getOrCreate(["crash-player"]);
    await crashBank.configure({ account: "nebleroni", autoReview: false, pollIntervalMs: 600_000 });
    await crashBank.pollArchives({ force: true });

    const partial = await crashBank.processWork({ maxSlices: 2, sliceSize: 4, rearmNext: false });
    expect(partial.slicesRun).toBe(2);
    expect(partial.outcomes[0]?.status).toBe("progressed");
    expect(partial.outcomes[1]?.status).toBe("progressed");
    expect(partial.outcomes[1]?.cursor).toBe(8);
    expect(partial.outcomes[1]?.totalSteps).toBe(17);

    const midReview = await crashBank.getReview({ gameId });
    expect(midReview!.review?.phase).toBe("scanning");
    expect(midReview!.review?.cursor).toBe(8);
    expect(midReview!.evaluationCount).toBe(8);
    expect(midReview!.moments).toHaveLength(0);
    expect(await crashBank.getReviewRevision({ gameId }), "an unfinished review has no revision").toBeNull();

    // Turn autoReview on right before killing so onWake resumes automatically after restart!
    await crashBank.configure({ autoReview: true, pollIntervalMs: 600_000 });

    // Hard SIGKILL of runner + embedded Rivet engine mid-review!
    await client.dispose();
    await harness.restart();
    client = createClient<ChessRegistry>({ endpoint: harness.endpoint });

    const resumedBank = client.mistakeBank.getOrCreate(["crash-player"]);
    // Wake the actor (onWake re-arms work schedule from SQLite)
    await resumedBank.getStatus();

    // Wait until the resumed review reaches phase === "completed"
    await waitUntil(
      async () => {
        const r = await resumedBank.getReview({ gameId });
        return r?.review?.phase === "completed";
      },
      20_000,
      "resumed review to finish after SIGKILL restart",
      async () => {
        const [r, s] = await Promise.all([
          resumedBank.getReview({ gameId }),
          resumedBank.getStatus(),
        ]);
        return JSON.stringify({
          phase: r?.review?.phase,
          cursor: r?.review?.cursor,
          error: r?.review?.error,
          scheduledWorkCount: s.scheduledWorkCount,
          alarms: s.scheduledAlarms,
        });
      },
    );

    const completedReview = await resumedBank.getReview({ gameId });
    expect(completedReview).not.toBeNull();
    expect(completedReview!.review?.phase).toBe("completed");
    expect(completedReview!.review?.cursor).toBe(17);
    expect(completedReview!.evaluationCount).toBe(17);
    // The short answer names the same review, down to the scores, as the game read in full.
    const full = withBankReview((await resumedBank.getReview({ gameId, includeScan: true }))!);
    expect(full.bankState).toBe("ready");
    expect(await resumedBank.getReviewRevision({ gameId })).toBe(full.bank!.revision);
    expect(completedReview!.review?.nemesisCommitHash).toBeTruthy();

    // Exact same moments as the uninterrupted baseline run!
    expect(completedReview!.moments).toEqual(baselineReview!.moments);

    // Timeline has exactly 1 reviewCommitted and 1 nemesisCommit row for the game
    const reviewCommittedRows = completedReview!.timeline.filter((t) => t.step === "reviewCommitted");
    const nemesisCommitRows = completedReview!.timeline.filter((t) => t.step === "nemesisCommit");
    expect(reviewCommittedRows).toHaveLength(1);
    expect(nemesisCommitRows).toHaveLength(1);
    expect(nemesisCommitRows[0]!.ref).toBe(completedReview!.review!.nemesisCommitHash);

    // Real grove nemesis actor has exactly 1 commit for this game
    const nemesis = client.nemesis.getOrCreate(["crash-player"]);
    const commits = await nemesis.log(10);
    expect(commits).toHaveLength(1);
    expect(commits[0]!.oid).toBe(completedReview!.review!.nemesisCommitHash);

    // Extra processWork call is an idempotent no-op
    const extra = await resumedBank.processWork({ maxSlices: 3 });
    expect(extra.outcomes[0]?.status).toBe("idle");
    const commitsAfter = await nemesis.log(10);
    expect(commitsAfter).toHaveLength(1);
  }, 60_000);

  it("P1-6: kill after nemesis commit before bank records reply recovers with 1 grove commit and 1 timeline row", async () => {
    const playerId = "crash-after-nemesis";
    const gameId = "chesscom:live/777001";

    const bank = client.mistakeBank.getOrCreate([playerId]);
    await bank.configure({
      account: "nebleroni",
      autoReview: true,
      pollIntervalMs: 600_000,
    });
    await bank.pollArchives({ force: true });

    // Kick off review processing; review-runner pauses at an explicit barrier right
    // after nemesis.applyGame commits to grove and before bank records the receipt!
    const inFlightWork = bank
      .processWork({ maxSlices: 10, sliceSize: 4, rearmNext: false })
      .catch(() => undefined);

    const barrierEvent = await harness.waitForEvent(
      (ev) =>
        ev.event === "afterNemesisBeforeBankRecord" &&
        ev.playerId === playerId &&
        ev.gameId === gameId,
      20_000,
      "nemesis.applyGame to commit before bank records receipt",
    );
    const committedOid = String(barrierEvent.commitHash);
    expect(committedOid.length).toBeGreaterThan(0);

    // Hard SIGKILL first so the in-flight RPC aborts immediately, then restart cleanly!
    await harness.kill();
    await Promise.race([inFlightWork, new Promise((r) => setTimeout(r, 1_000))]);
    await client.dispose();
    await harness.start({ TEST_CRASH_AFTER_NEMESIS_PLAYER: "" });
    client = createClient<ChessRegistry>({ endpoint: harness.endpoint });

    const resumedBank = client.mistakeBank.getOrCreate([playerId]);
    // Verify bank was still in nemesis_pending before recovery finishes (or wait for completion)
    await resumedBank.getStatus();

    await waitUntil(
      async () => {
        const r = await resumedBank.getReview({ gameId });
        return r?.review?.phase === "completed";
      },
      20_000,
      "nemesis_pending review to recover and record receipt after restart",
      async () => {
        const [r, s] = await Promise.all([
          resumedBank.getReview({ gameId }),
          resumedBank.getStatus(),
        ]);
        return JSON.stringify({
          phase: r?.review?.phase,
          attempts: r?.review?.attempts,
          error: r?.review?.error,
          scheduledWorkCount: s.scheduledWorkCount,
          alarms: s.scheduledAlarms,
        });
      },
    );

    const finalReview = await resumedBank.getReview({ gameId });
    expect(finalReview?.review?.phase).toBe("completed");
    expect(finalReview?.review?.nemesisCommitHash).toBe(committedOid);

    const reviewCommittedRows = finalReview!.timeline.filter(
      (t) => t.step === "reviewCommitted",
    );
    const nemesisCommitRows = finalReview!.timeline.filter(
      (t) => t.step === "nemesisCommit",
    );
    expect(reviewCommittedRows).toHaveLength(1);
    expect(nemesisCommitRows).toHaveLength(1);
    expect(nemesisCommitRows[0]!.ref).toBe(committedOid);

    // Exactly ONE grove commit in nemesis despite crash & replay!
    const nemesis = client.nemesis.getOrCreate([playerId]);
    const commits = await nemesis.log(10);
    expect(commits).toHaveLength(1);
    expect(commits[0]!.oid).toBe(committedOid);
  }, 60_000);
});
