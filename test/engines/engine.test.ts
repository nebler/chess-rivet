import { setTimeout as delay } from "node:timers/promises";
import { afterEach, describe, expect, it } from "vitest";
import type { EngineService as DomainEngineService } from "../../src/domain/types.ts";
import {
  DEFAULT_PINNED_PROFILE,
  DEFAULT_PINNED_PROFILE_HASH,
  EngineBusyError,
  EngineCrashError,
  EngineTimeoutError,
  type EngineProfile,
  type SupervisedEngineService,
  computeProfileHash,
  createEngineService,
  isRetryableEngineError,
} from "../../src/engines/index.ts";

// White to move, Rd8# is mate in 1.
const MATE_IN_1_FEN = "6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1";
// Balanced Italian/Ruy starting mid-opening.
const OPEN_GAME_FEN =
  "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3";

const servicesToClose: SupervisedEngineService[] = [];

function makeService(
  options?: Parameters<typeof createEngineService>[0],
): SupervisedEngineService {
  const svc = createEngineService(options);
  servicesToClose.push(svc);
  return svc;
}

afterEach(async () => {
  while (servicesToClose.length > 0) {
    await servicesToClose.pop()!.close();
  }
});

describe("engine profile & hashing", () => {
  it("pins Stockfish 19 with 1 thread, 64 MiB hash, and 100k node budget", () => {
    expect(DEFAULT_PINNED_PROFILE.engineName).toBe("Stockfish 19");
    expect(DEFAULT_PINNED_PROFILE.threads).toBe(1);
    expect(DEFAULT_PINNED_PROFILE.hashMb).toBe(64);
    expect(DEFAULT_PINNED_PROFILE.nodes).toBe(100_000);
    expect(DEFAULT_PINNED_PROFILE.resetHashPerEval).toBe(true);
    expect(DEFAULT_PINNED_PROFILE_HASH).toMatch(/^[0-9a-f]{64}$/);
  });

  it("computes deterministic profile hashes sensitive to every option", () => {
    const a = computeProfileHash(DEFAULT_PINNED_PROFILE);
    const reordered: EngineProfile = {
      profileVersion: DEFAULT_PINNED_PROFILE.profileVersion,
      scoreNormalization: DEFAULT_PINNED_PROFILE.scoreNormalization,
      resetHashPerEval: DEFAULT_PINNED_PROFILE.resetHashPerEval,
      multiPv: DEFAULT_PINNED_PROFILE.multiPv,
      nodes: DEFAULT_PINNED_PROFILE.nodes,
      hashMb: DEFAULT_PINNED_PROFILE.hashMb,
      threads: DEFAULT_PINNED_PROFILE.threads,
      engineName: DEFAULT_PINNED_PROFILE.engineName,
      id: DEFAULT_PINNED_PROFILE.id,
    };
    const b = computeProfileHash(reordered);
    const modified = computeProfileHash({
      ...DEFAULT_PINNED_PROFILE,
      nodes: 200_000,
    });

    expect(a).toBe(b);
    expect(modified).not.toBe(a);
  });
});

describe("SupervisedEngineService", () => {
  it("evaluates a known mate-in-1 FEN and a position with UCI move history", async () => {
    const engine = makeService();
    // Compile-time check that SupervisedEngineService satisfies the shared domain EngineService contract.
    const domainEngine: DomainEngineService = engine;

    const mateRes = await engine.evaluate({
      fen: MATE_IN_1_FEN,
      profile: DEFAULT_PINNED_PROFILE,
      deadline: Date.now() + 15_000,
      lane: "judge",
    });

    expect(mateRes.mate).toBe(true);
    expect(mateRes.mateIn).toBe(1);
    expect(mateRes.cp).toBe(9999);
    expect(mateRes.pv[0]).toBe("d1d8");
    expect(mateRes.nodes).toBeGreaterThan(0);
    expect(mateRes.depth).toBeGreaterThanOrEqual(1);
    expect(mateRes.profileHash).toBe(DEFAULT_PINNED_PROFILE_HASH);

    const historyRes = await engine.evaluate({
      fen: "startpos",
      history: ["e2e4", "e7e5", "g1f3", "b8c6"],
      profile: DEFAULT_PINNED_PROFILE,
      deadline: Date.now() + 15_000,
      lane: "background",
    });

    expect(historyRes.mate).toBe(false);
    expect(historyRes.mateIn).toBeNull();
    expect(Math.abs(historyRes.cp)).toBeLessThan(200);
    expect(historyRes.pv.length).toBeGreaterThan(0);
    expect(historyRes.nodes).toBeGreaterThan(0);
    expect(historyRes.depth).toBeGreaterThanOrEqual(1);

    // Also verify compatibility with Builder A's EngineEvalRequest shape.
    const compatRes = await domainEngine.evaluate({
      requestKey: "compat-1",
      fen: MATE_IN_1_FEN,
      depth: 8,
      deadlineMs: 10_000,
    });
    expect(compatRes.mate).toBe(true);
    expect(compatRes.pv[0]).toBe("d1d8");
  }, 30_000);

  it("survives killing the Stockfish child mid-search by transparently restarting and retrying", async () => {
    const engine = makeService({ maxCrashRetries: 1 });

    // Warm up the background worker so we know its initial PID.
    await engine.evaluate({
      fen: MATE_IN_1_FEN,
      profile: { ...DEFAULT_PINNED_PROFILE, nodes: 10_000 },
      deadline: Date.now() + 10_000,
      lane: "background",
    });

    const [pidBefore] = engine.getWorkerPids("background");
    expect(pidBefore).toBeTypeOf("number");

    // Start a heavier search and SIGKILL the child mid-search.
    const searchPromise = engine.evaluate({
      fen: OPEN_GAME_FEN,
      profile: { ...DEFAULT_PINNED_PROFILE, nodes: 1_500_000 },
      deadline: Date.now() + 20_000,
      lane: "background",
    });

    await delay(40);
    process.kill(pidBefore!, "SIGKILL");

    const result = await searchPromise;
    expect(result.pv.length).toBeGreaterThan(0);
    expect(result.nodes).toBeGreaterThan(0);
    expect(result.depth).toBeGreaterThanOrEqual(1);

    const [pidAfter] = engine.getWorkerPids("background");
    expect(pidAfter).toBeTypeOf("number");
    expect(pidAfter).not.toBe(pidBefore);
    expect(engine.stats().background.restarts).toBeGreaterThanOrEqual(1);

    // Subsequent call on the restarted child also succeeds cleanly.
    const followUp = await engine.evaluate({
      fen: MATE_IN_1_FEN,
      profile: { ...DEFAULT_PINNED_PROFILE, nodes: 20_000 },
      deadline: Date.now() + 10_000,
      lane: "background",
    });
    expect(followUp.mate).toBe(true);
    expect(followUp.pv[0]).toBe("d1d8");
  }, 30_000);

  it("surfaces retryable EngineCrashError when maxCrashRetries is 0 and recovers on the next call", async () => {
    const engine = makeService({ maxCrashRetries: 0 });

    await engine.evaluate({
      fen: MATE_IN_1_FEN,
      profile: { ...DEFAULT_PINNED_PROFILE, nodes: 10_000 },
      deadline: Date.now() + 10_000,
      lane: "background",
    });

    const [pidBefore] = engine.getWorkerPids("background");
    expect(pidBefore).toBeTypeOf("number");

    const searchPromise = engine.evaluate({
      fen: OPEN_GAME_FEN,
      profile: { ...DEFAULT_PINNED_PROFILE, nodes: 3_000_000 },
      deadline: Date.now() + 20_000,
      lane: "background",
    });

    await delay(40);
    process.kill(pidBefore!, "SIGKILL");

    let caught: unknown;
    try {
      await searchPromise;
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(EngineCrashError);
    expect(isRetryableEngineError(caught)).toBe(true);

    // Next call spawns a fresh Stockfish process and succeeds.
    const recovered = await engine.evaluate({
      fen: MATE_IN_1_FEN,
      profile: { ...DEFAULT_PINNED_PROFILE, nodes: 20_000 },
      deadline: Date.now() + 10_000,
      lane: "background",
    });
    expect(recovered.mate).toBe(true);
    expect(recovered.pv[0]).toBe("d1d8");
    const [pidAfter] = engine.getWorkerPids("background");
    expect(pidAfter).not.toBe(pidBefore);
  }, 30_000);

  it("enforces bounded per-lane queues with retryable EngineBusyError and isolates judge from background", async () => {
    const engine = makeService({
      lanes: {
        background: { concurrency: 1, maxQueue: 1 },
        judge: { concurrency: 1, maxQueue: 1 },
      },
    });

    const heavyProfile: EngineProfile = {
      ...DEFAULT_PINNED_PROFILE,
      nodes: 1_500_000,
    };

    // 1st fills the single background worker; 2nd fills the single queue slot.
    const bg1 = engine.evaluate({
      fen: OPEN_GAME_FEN,
      profile: heavyProfile,
      deadline: Date.now() + 20_000,
      lane: "background",
    });
    const bg2 = engine.evaluate({
      fen: OPEN_GAME_FEN,
      profile: heavyProfile,
      deadline: Date.now() + 20_000,
      lane: "background",
    });

    // 3rd request on background overflows maxQueue=1 -> immediate retryable EngineBusyError.
    let overflowErr: unknown;
    try {
      await engine.evaluate({
        fen: OPEN_GAME_FEN,
        profile: heavyProfile,
        deadline: Date.now() + 20_000,
        lane: "background",
      });
    } catch (err) {
      overflowErr = err;
    }

    expect(overflowErr).toBeInstanceOf(EngineBusyError);
    expect(isRetryableEngineError(overflowErr)).toBe(true);
    expect((overflowErr as EngineBusyError).lane).toBe("background");
    expect((overflowErr as EngineBusyError).maxQueue).toBe(1);

    // Judge lane remains completely responsive while background is saturated!
    const judgeRes = await engine.evaluate({
      fen: MATE_IN_1_FEN,
      profile: { ...DEFAULT_PINNED_PROFILE, nodes: 20_000 },
      deadline: Date.now() + 10_000,
      lane: "judge",
    });
    expect(judgeRes.mate).toBe(true);
    expect(judgeRes.pv[0]).toBe("d1d8");

    const [res1, res2] = await Promise.all([bg1, bg2]);
    expect(res1.pv.length).toBeGreaterThan(0);
    expect(res2.pv.length).toBeGreaterThan(0);
  }, 30_000);

  it("enforces deadlines and recovers cleanly after a mid-search timeout", async () => {
    const engine = makeService();

    // Warm up judge worker so the tight deadline interrupts an active search.
    await engine.evaluate({
      fen: MATE_IN_1_FEN,
      profile: { ...DEFAULT_PINNED_PROFILE, nodes: 10_000 },
      deadline: Date.now() + 10_000,
      lane: "judge",
    });

    // Already-expired deadline fails immediately.
    await expect(
      engine.evaluate({
        fen: MATE_IN_1_FEN,
        profile: DEFAULT_PINNED_PROFILE,
        deadline: Date.now() - 10,
        lane: "judge",
      }),
    ).rejects.toThrow(EngineTimeoutError);

    // Tight mid-search deadline discards the timed-out child.
    let timeoutErr: unknown;
    try {
      await engine.evaluate({
        fen: OPEN_GAME_FEN,
        profile: { ...DEFAULT_PINNED_PROFILE, nodes: 50_000_000 },
        deadline: Date.now() + 80,
        lane: "judge",
      });
    } catch (err) {
      timeoutErr = err;
    }
    expect(timeoutErr).toBeInstanceOf(EngineTimeoutError);
    expect(isRetryableEngineError(timeoutErr)).toBe(true);

    // Subsequent call works on a fresh child without interference from the discarded child's exit.
    const next = await engine.evaluate({
      fen: MATE_IN_1_FEN,
      profile: { ...DEFAULT_PINNED_PROFILE, nodes: 20_000 },
      deadline: Date.now() + 10_000,
      lane: "judge",
    });
    expect(next.mate).toBe(true);
    expect(next.pv[0]).toBe("d1d8");
  }, 30_000);
});
