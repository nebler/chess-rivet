import { chmod, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, describe, expect, it } from "vitest";
import type { EngineService as DomainEngineService } from "../../src/domain/types.ts";
import {
  DEFAULT_PINNED_PROFILE,
  DEFAULT_PINNED_PROFILE_HASH,
  EngineBusyError,
  EngineCrashError,
  EngineProtocolError,
  EngineProvenanceError,
  EngineTimeoutError,
  type EngineProfile,
  type SupervisedEngineService,
  computeProfileFingerprint,
  computeProfileHash,
  createEngineService,
  isRetryableEngineError,
  resolvePinnedBinaryPath,
} from "../../src/engines/index.ts";

// White to move, Rd8# is mate in 1.
const MATE_IN_1_FEN = "6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1";
// Balanced Italian/Ruy starting mid-opening.
const OPEN_GAME_FEN =
  "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3";
// Fool's mate: White is already checkmated (depth 0 score mate 0, bestmove (none)).
const CHECKMATED_FEN =
  "rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3";
// Stalemate: Black to move has no legal moves (depth 0 score cp 0, bestmove (none)).
const STALEMATE_FEN = "7k/5Q2/6K1/8/8/8/8/8 b - - 0 1";

const servicesToClose: SupervisedEngineService[] = [];
const tempDirsToRemove: string[] = [];

function makeService(
  options?: Parameters<typeof createEngineService>[0],
): SupervisedEngineService {
  const svc = createEngineService(options);
  servicesToClose.push(svc);
  return svc;
}

async function createFakeUciScript(body: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "chess-fake-uci-"));
  tempDirsToRemove.push(dir);
  const scriptPath = join(dir, "fake-stockfish.mjs");
  await writeFile(scriptPath, `#!/usr/bin/env node\n${body}\n`, "utf8");
  await chmod(scriptPath, 0o755);
  return scriptPath;
}

afterEach(async () => {
  while (servicesToClose.length > 0) {
    await servicesToClose.pop()!.close();
  }
  while (tempDirsToRemove.length > 0) {
    await rm(tempDirsToRemove.pop()!, { recursive: true, force: true });
  }
});

describe("engine profile & hashing", () => {
  it("pins Stockfish 19 with NNUE EvalFile, 1 thread, 64 MiB hash, and 100k node budget", () => {
    expect(DEFAULT_PINNED_PROFILE.engineName).toBe("Stockfish 19");
    expect(DEFAULT_PINNED_PROFILE.evalFile).toBe("nn-1a298aa575a0.nnue");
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
      evalFile: DEFAULT_PINNED_PROFILE.evalFile,
      engineName: DEFAULT_PINNED_PROFILE.engineName,
      id: DEFAULT_PINNED_PROFILE.id,
    };
    const b = computeProfileHash(reordered);
    const modifiedNodes = computeProfileHash({
      ...DEFAULT_PINNED_PROFILE,
      nodes: 200_000,
    });
    const modifiedNet = computeProfileHash({
      ...DEFAULT_PINNED_PROFILE,
      evalFile: "nn-other.nnue",
    });

    expect(a).toBe(b);
    expect(modifiedNodes).not.toBe(a);
    expect(modifiedNet).not.toBe(a);
  });

  it("pins binary paths to realpath and hashes effective options into profileFingerprint", async () => {
    const realBinary = resolvePinnedBinaryPath();
    expect(isAbsolute(realBinary)).toBe(true);

    // Symlink to the real binary resolves to the exact same canonical pinned path.
    const dir = await mkdtemp(join(tmpdir(), "chess-sf-link-"));
    tempDirsToRemove.push(dir);
    const linkPath = join(dir, "sf-symlink");
    await symlink(realBinary, linkPath);
    expect(resolvePinnedBinaryPath(linkPath)).toBe(realBinary);

    // Missing binary fails immediately with non-retryable EngineProvenanceError.
    let missingErr: unknown;
    try {
      resolvePinnedBinaryPath(join(dir, "does-not-exist"));
    } catch (err) {
      missingErr = err;
    }
    expect(missingErr).toBeInstanceOf(EngineProvenanceError);
    expect(isRetryableEngineError(missingErr)).toBe(false);

    // Fingerprint changes when binary path, depth override, or NNUE network changes.
    const fpBase = computeProfileFingerprint(DEFAULT_PINNED_PROFILE, {
      binaryPath: "/usr/local/bin/sf-19",
    });
    const fpOtherBin = computeProfileFingerprint(DEFAULT_PINNED_PROFILE, {
      binaryPath: "/opt/other/sf-19",
    });
    const fpDepth20 = computeProfileFingerprint(
      { ...DEFAULT_PINNED_PROFILE, depth: 20 },
      { binaryPath: "/usr/local/bin/sf-19" },
    );
    const fpOtherNet = computeProfileFingerprint(DEFAULT_PINNED_PROFILE, {
      binaryPath: "/usr/local/bin/sf-19",
      evalFile: "nn-different.nnue",
    });

    expect(fpOtherBin).not.toBe(fpBase);
    expect(fpDepth20).not.toBe(fpBase);
    expect(fpOtherNet).not.toBe(fpBase);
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
      // The restart and full search share this deadline. Other suites may
      // run Stockfish at the same time.
      deadline: Date.now() + 60_000,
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
  }, 90_000);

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

  it("takes a newcomer's first games before games that wait longer, also when the line is full", async () => {
    const engine = makeService({ lanes: { background: { concurrency: 1, maxQueue: 2 } } });
    const order: string[] = [];
    const ask = (name: string, first?: boolean) => engine.evaluate({
      fen: OPEN_GAME_FEN, profile: { ...DEFAULT_PINNED_PROFILE, nodes: 60_000 }, deadline: Date.now() + 60_000, lane: "background", first,
    }).then(() => order.push(name));
    const all = [ask("running"), ask("old 1"), ask("old 2"), ask("new 1", true), ask("new 2", true)];
    await expect(ask("old 3")).rejects.toBeInstanceOf(EngineBusyError);
    await Promise.all(all);
    expect(order).toEqual(["running", "new 1", "new 2", "old 1", "old 2"]);
  }, 60_000);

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
      deadline: Date.now() + 60_000,
      lane: "background",
    });
    const bg2 = engine.evaluate({
      fen: OPEN_GAME_FEN,
      profile: heavyProfile,
      deadline: Date.now() + 60_000,
      lane: "background",
    });

    // 3rd request on background overflows maxQueue=1 -> immediate retryable EngineBusyError.
    let overflowErr: unknown;
    try {
      await engine.evaluate({
        fen: OPEN_GAME_FEN,
        profile: heavyProfile,
        deadline: Date.now() + 60_000,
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
  }, 120_000);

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

  it("verifies real Stockfish provenance, validates persisted fingerprints on resume, and handles terminal mate/stalemate positions", async () => {
    const engine = makeService();
    const provenance = await engine.getProvenance(10_000);
    expect(isAbsolute(provenance.binaryPath)).toBe(true);
    expect(provenance.engineName).toBe("Stockfish 19");
    expect(provenance.evalFile).toBe("nn-1a298aa575a0.nnue");

    const analysisProfile = engine.toAnalysisProfile({ depth: 10, nodes: 50_000 });
    expect(analysisProfile.profileFingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(analysisProfile.profileFingerprint).not.toBe(
      engine.defaultProfileFingerprint,
    );

    // Matching persisted fingerprint succeeds on resume.
    const okRes = await engine.evaluate({
      fen: MATE_IN_1_FEN,
      depth: 10,
      nodes: 50_000,
      expectedProfileFingerprint: analysisProfile.profileFingerprint,
      deadline: Date.now() + 10_000,
      lane: "judge",
    });
    expect(okRes.profileFingerprint).toBe(analysisProfile.profileFingerprint);
    expect(okRes.provenance).toEqual(provenance);

    // Drifted option (depth 12 instead of 10) rejects before mixing evaluations.
    await expect(
      engine.evaluate({
        fen: MATE_IN_1_FEN,
        depth: 12,
        nodes: 50_000,
        expectedProfileFingerprint: analysisProfile.profileFingerprint,
        deadline: Date.now() + 10_000,
        lane: "judge",
      }),
    ).rejects.toThrow(EngineProvenanceError);

    expect(() =>
      engine.validateFingerprint(analysisProfile.profileFingerprint!, {
        depth: 12,
        nodes: 50_000,
      }),
    ).toThrow(EngineProvenanceError);

    // Terminal positions still produce exact scores (mate 0 / cp 0) and succeed.
    const checkmated = await engine.evaluate({
      fen: CHECKMATED_FEN,
      profile: { ...DEFAULT_PINNED_PROFILE, nodes: 1_000 },
      deadline: Date.now() + 10_000,
      lane: "judge",
    });
    expect(checkmated.mate).toBe(true);
    expect(checkmated.mateIn).toBe(0);
    expect(checkmated.cp).toBe(-10000);

    const stalemate = await engine.evaluate({
      fen: STALEMATE_FEN,
      profile: { ...DEFAULT_PINNED_PROFILE, nodes: 1_000 },
      deadline: Date.now() + 10_000,
      lane: "judge",
    });
    expect(stalemate.mate).toBe(false);
    expect(stalemate.cp).toBe(0);
  }, 30_000);

  it("rejects UCI handshake when engine id or NNUE EvalFile does not match the pinned profile", async () => {
    const wrongIdScript = await createFakeUciScript(`
      import readline from "node:readline";
      const rl = readline.createInterface({ input: process.stdin });
      rl.on("line", (line) => {
        if (line === "uci") {
          console.log("id name Stockfish 17");
          console.log("option name EvalFile type string default nn-1a298aa575a0.nnue");
          console.log("uciok");
        } else if (line === "isready") {
          console.log("readyok");
        } else if (line === "quit") {
          process.exit(0);
        }
      });
    `);

    const wrongIdEngine = makeService({ binaryPath: wrongIdScript });
    let idErr: unknown;
    try {
      await wrongIdEngine.evaluate({
        fen: OPEN_GAME_FEN,
        deadline: Date.now() + 5_000,
      });
    } catch (err) {
      idErr = err;
    }
    expect(idErr).toBeInstanceOf(EngineProvenanceError);
    expect(isRetryableEngineError(idErr)).toBe(false);
    expect((idErr as Error).message).toContain("Engine id mismatch");

    const wrongNetScript = await createFakeUciScript(`
      import readline from "node:readline";
      const rl = readline.createInterface({ input: process.stdin });
      rl.on("line", (line) => {
        if (line === "uci") {
          console.log("id name Stockfish 19");
          console.log("option name EvalFile type string default nn-wrong-network.nnue");
          console.log("uciok");
        } else if (line === "isready") {
          console.log("readyok");
        } else if (line === "quit") {
          process.exit(0);
        }
      });
    `);

    const wrongNetEngine = makeService({ binaryPath: wrongNetScript });
    let netErr: unknown;
    try {
      await wrongNetEngine.evaluate({
        fen: OPEN_GAME_FEN,
        deadline: Date.now() + 5_000,
      });
    } catch (err) {
      netErr = err;
    }
    expect(netErr).toBeInstanceOf(EngineProvenanceError);
    expect(isRetryableEngineError(netErr)).toBe(false);
    expect((netErr as Error).message).toContain("NNUE EvalFile mismatch");
  }, 15_000);

  it("rejects searches that emit bestmove with no score or only bound scores instead of defaulting to 0.00", async () => {
    const noScoreScript = await createFakeUciScript(`
      import readline from "node:readline";
      const rl = readline.createInterface({ input: process.stdin });
      rl.on("line", (line) => {
        if (line === "uci") {
          console.log("id name Stockfish 19");
          console.log("option name EvalFile type string default nn-1a298aa575a0.nnue");
          console.log("uciok");
        } else if (line === "isready") {
          console.log("readyok");
        } else if (line.startsWith("go ")) {
          console.log("info depth 1 nodes 42");
          console.log("bestmove e2e4");
        } else if (line === "quit") {
          process.exit(0);
        }
      });
    `);

    const noScoreEngine = makeService({ binaryPath: noScoreScript });
    await expect(
      noScoreEngine.evaluate({
        fen: OPEN_GAME_FEN,
        deadline: Date.now() + 5_000,
      }),
    ).rejects.toThrow(EngineProtocolError);

    const boundOnlyScript = await createFakeUciScript(`
      import readline from "node:readline";
      const rl = readline.createInterface({ input: process.stdin });
      rl.on("line", (line) => {
        if (line === "uci") {
          console.log("id name Stockfish 19");
          console.log("option name EvalFile type string default nn-1a298aa575a0.nnue");
          console.log("uciok");
        } else if (line === "isready") {
          console.log("readyok");
        } else if (line.startsWith("go ")) {
          console.log("info depth 10 score cp 125 lowerbound nodes 500 pv e2e4");
          console.log("info depth 11 score cp -80 upperbound nodes 900 pv d2d4");
          console.log("bestmove e2e4");
        } else if (line === "quit") {
          process.exit(0);
        }
      });
    `);

    const boundOnlyEngine = makeService({ binaryPath: boundOnlyScript });
    await expect(
      boundOnlyEngine.evaluate({
        fen: OPEN_GAME_FEN,
        deadline: Date.now() + 5_000,
      }),
    ).rejects.toThrow(EngineProtocolError);
  }, 15_000);
});

it("reuses normalized cold scan positions without conflating clocks, search limits, or history", async () => {
  const engine = makeService();
  const fen = OPEN_GAME_FEN.replace(/ \d+$/, " 1");
  const samePosition = fen.replace(/ 1$/, " 32");
  const clockChanged = fen.replace(/ \d+ 1$/, " 12 1");

  const first = await engine.evaluate({ fen, searchNodes: 1_000 });
  await expect(engine.evaluate({ fen: samePosition, searchNodes: 1_000 })).resolves.toEqual(first);
  await engine.evaluate({ fen: clockChanged, searchNodes: 1_000 });
  await engine.evaluate({ fen, searchNodes: 2_000 });
  await engine.evaluate({ fen: "startpos", history: ["e2e4"], searchNodes: 1_000 });
  expect(engine.evaluationStats()).toEqual({ hits: 1, cached: 3, submitted: 4 });
  await engine.close();
  await expect(engine.evaluate({ fen, searchNodes: 1_000 })).rejects.toThrow();
}, 30_000);

it("reports exact ranked lines for a restricted MultiPV search and keeps the primary score", async () => {
  const engine = makeService();
  const searchMoves = ["e2e4", "d2d4", "g1f3"];
  const opts = { multiPv: searchMoves.length };
  const expectedProfileFingerprint = engine.fingerprintFor(opts);
  const result = await engine.evaluate({
    fen: "startpos", searchMoves, ...opts, expectedProfileFingerprint, searchNodes: 10_000,
  });
  expect(result.profileFingerprint).toBe(expectedProfileFingerprint);
  expect(result.profileFingerprint).not.toBe(engine.defaultProfileFingerprint);
  expect(result.variations?.map((variation) => variation.pv[0]).sort()).toEqual([...searchMoves].sort());
  expect(result.variations?.[0]).toMatchObject({ cp: result.cp, pv: result.pv });
  expect(engine.evaluationStats().cached).toBe(0);
  const single = await engine.evaluate({ fen: "startpos", searchNodes: 1_000 });
  expect(single.variations).toBeUndefined();
  await expect(engine.evaluate({ fen: "startpos", searchMoves: [] })).rejects.toThrow("Invalid UCI root moves");
}, 30_000);

it("reuses exact judge searches and separates history, forced moves and budgets", async () => {
  const engine = makeService();
  const request = { fen: "startpos", lane: "judge" as const, searchNodes: 1_000 };
  const first = await engine.evaluate(request);
  expect(await engine.evaluate({ ...request, requestKey: "retry" })).toEqual(first);
  const forced = { ...request, searchMove: "e2e4" };
  expect((await engine.evaluate(forced)).pv[0]).toBe("e2e4");
  await engine.evaluate(forced);
  await engine.evaluate({ ...request, searchMove: "d2d4" });
  await engine.evaluate({ ...request, history: ["e2e4"] });
  await engine.evaluate({ ...request, searchNodes: 2_000 });
  expect(engine.evaluationStats()).toEqual({ hits: 2, cached: 5, submitted: 5 });
});

it("joins an identical judge search that is running, and searches again if that one fails", async () => {
  const engine = makeService();
  const request = { fen: "startpos", searchNodes: 60_000 };
  const ahead = engine.evaluateAhead(request);
  const [spare, answer] = await Promise.all([ahead, engine.evaluate({ ...request, lane: "judge" })]);
  expect(answer).toBe(spare);
  expect(engine.evaluationStats()).toEqual({ hits: 1, cached: 1, submitted: 1 });
  // A judge worker was started for the answer that follows, next to the spare one.
  expect(engine.getWorkerPids()).toHaveLength(2);

  const long = { fen: OPEN_GAME_FEN, searchNodes: 50_000_000 };
  const cut = engine.evaluateAhead({ ...long, deadlineMs: 400 });
  const joined = engine.evaluate({ ...long, lane: "judge", deadlineMs: 900 });
  await expect(cut).rejects.toThrow("deadline");
  await expect(joined).rejects.toThrow("deadline");
  expect(engine.evaluationStats().submitted).toBe(3);
  await engine.close();
  await expect(engine.evaluateAhead(request)).rejects.toThrow();
}, 30_000);

it("stops idle processes, keeps the answers, and starts again for the next search", async () => {
  const engine = makeService({ lanes: { judge: { concurrency: 2, idleMs: 300 } } });
  const request = { fen: "startpos", lane: "judge" as const, searchNodes: 1_000 };
  const first = await engine.evaluate(request);
  const long = engine.evaluate({ ...request, searchNodes: 400_000 });
  // A search that takes longer than the idle time is never cut off.
  expect((await long).nodes).toBeGreaterThan(300_000);
  expect(engine.getWorkerPids("judge")).toHaveLength(1);
  await expect.poll(() => engine.getWorkerPids("judge"), { timeout: 3_000 }).toEqual([]);
  expect(await engine.evaluate(request)).toBe(first);
  expect(engine.getWorkerPids("judge")).toEqual([]);
  expect((await engine.evaluate({ ...request, history: ["e2e4"] })).nodes).toBeGreaterThan(0);
  expect(engine.stats().judge.restarts).toBe(0);
}, 30_000);
