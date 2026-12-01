import { execFile, fork, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createClient } from "rivetkit/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  type NemesisOpenings,
  type NemesisStyle,
  type NemesisWeaknesses,
  startNemesisGitServer,
  type createNemesisActor,
  type NemesisGitServer,
} from "../../src/actors/nemesis/index.ts";
import type { MomentSummary } from "../../src/domain/types.ts";
import type { setup } from "rivetkit";

const execFileAsync = promisify(execFile);

type TestRegistry = ReturnType<
  typeof setup<{ nemesis: ReturnType<typeof createNemesisActor> }>
>;

async function freePort(): Promise<number> {
  const srv = createServer().listen(0, "127.0.0.1");
  await once(srv, "listening");
  const addr = srv.address();
  await new Promise<void>((resolve) => srv.close(() => resolve()));
  if (!addr || typeof addr === "string") throw new Error("Failed to allocate port");
  return addr.port;
}

function killPid(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(pid, signal);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
  }
}

async function enginePidsFor(storage: string): Promise<number[]> {
  const { stdout } = await execFileAsync("ps", ["-axww", "-o", "pid=,command="], {
    maxBuffer: 4 * 1024 * 1024,
  });
  return stdout.split("\n").flatMap((line) => {
    const match = /^\s*(\d+)\s+\S*\brivet-engine(?:\s|$)(.*)$/.exec(line);
    return match && match[2]?.includes(`${storage}/`) ? [Number(match[1])] : [];
  });
}

async function startLocalNemesisEngine(ownerToken: string) {
  const storage = await mkdtemp(join(tmpdir(), "chess-nemesis-rivet-"));
  const port = await freePort();
  const endpoint = `http://127.0.0.1:${port}`;
  let child: ChildProcess | undefined;

  async function stop() {
    const current = child;
    if (current?.pid) {
      killPid(-current.pid, "SIGTERM");
      if (current.exitCode === null && current.signalCode === null) {
        try {
          await once(current, "exit", { signal: AbortSignal.timeout(5_000) });
        } catch {
          killPid(-current.pid, "SIGKILL");
          await once(current, "exit", { signal: AbortSignal.timeout(2_000) }).catch(() => {});
        }
      }
    }
    for (const pid of await enginePidsFor(storage)) killPid(pid, "SIGTERM");
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
      if ((await enginePidsFor(storage)).length === 0) break;
      await delay(50);
    }
    for (const pid of await enginePidsFor(storage)) killPid(pid, "SIGKILL");
    child = undefined;
  }

  let output = "";
  const runnerPath = fileURLToPath(new URL("./runner.ts", import.meta.url));
  child = fork(runnerPath, [], {
    detached: true,
    execArgv: ["--import", "tsx"],
    stdio: ["ignore", "pipe", "pipe", "ipc"],
    env: {
      ...process.env,
      RIVETKIT_STORAGE_PATH: storage,
      RIVET_LOG_LEVEL: process.env.RIVET_LOG_LEVEL ?? "warn",
      NEMESIS_TEST_PORT: String(port),
      NEMESIS_TEST_OWNER_TOKEN: ownerToken,
    },
  });
  const current = child;
  const capture = (chunk: Buffer) => {
    output = (output + chunk.toString()).slice(-16_000);
  };
  current.stdout?.on("data", capture);
  current.stderr?.on("data", capture);

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(
      () => finish(new Error(`Nemesis Rivet runner timed out:\n${output}`)),
      20_000,
    );
    const onExit = (code: number | null, signal: string | null) =>
      finish(new Error(`Nemesis Rivet runner exited (${code ?? signal}):\n${output}`));
    const onMessage = (msg: { ready?: boolean }) => {
      if (msg.ready) finish();
    };
    const finish = (err?: Error) => {
      clearTimeout(timer);
      current.off("message", onMessage);
      current.off("exit", onExit);
      if (err) reject(err);
      else resolve();
    };
    current.on("message", onMessage);
    current.once("exit", onExit);
  });

  return {
    endpoint,
    async close() {
      await stop();
      await rm(storage, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    },
  };
}

function sampleMoment(overrides: Partial<MomentSummary> = {}): MomentSummary {
  return {
    momentId: overrides.momentId ?? "m-1",
    gameId: overrides.gameId ?? "game-1",
    ply: overrides.ply ?? 19,
    moveNumber: overrides.moveNumber ?? 10,
    kind: overrides.kind ?? "missed-threat",
    tags: overrides.tags ?? [overrides.kind ?? "missed-threat"],
    patternKey: overrides.patternKey ?? "knight-fork",
    beforeWin: overrides.beforeWin ?? 62,
    afterWin: overrides.afterWin ?? 20,
    drop: overrides.drop ?? 42,
    fen:
      overrides.fen ??
      "r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4",
    playedUci: overrides.playedUci ?? "d2d3",
    playedSan: overrides.playedSan ?? "d3",
    bestUci: overrides.bestUci ?? "b1c3",
    bestSan: overrides.bestSan ?? "Nc3",
    opening: overrides.opening ?? "Italian Game",
    color: overrides.color ?? "white",
    result: overrides.result ?? "loss",
    playedAt: overrides.playedAt ?? 1_700_000_000,
    opponent: overrides.opponent ?? "opponent-1",
  };
}

async function git(args: string[], cwd?: string): Promise<string> {
  const { stdout } = await execFileAsync("git", args, {
    cwd,
    encoding: "utf8",
    timeout: 20_000,
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: "0",
    },
  });
  return stdout;
}

describe("nemesis actor (grove in Rivet SQLite)", () => {
  const OWNER_TOKEN = "secret-nemesis-token-42";
  let engine: Awaited<ReturnType<typeof startLocalNemesisEngine>>;
  let client: ReturnType<typeof createClient<TestRegistry>>;
  let gitServer: NemesisGitServer;
  let workDir: string;

  beforeAll(async () => {
    workDir = await mkdtemp(join(tmpdir(), "chess-nemesis-git-"));
    engine = await startLocalNemesisEngine(OWNER_TOKEN);
    client = createClient<TestRegistry>({
      endpoint: engine.endpoint,
      encoding: "json",
    });
    gitServer = await startNemesisGitServer((playerId) =>
      client.nemesis.get([playerId]),
    );
  }, 30_000);

  afterAll(async () => {
    await gitServer?.close().catch(() => {});
    await client?.dispose().catch(() => {});
    await engine?.close().catch(() => {});
    if (workDir) {
      await rm(workDir, { recursive: true, force: true });
    }
  }, 20_000);

  it("applies the same game twice idempotently, producing exactly one commit", async () => {
    const actor = client.nemesis.getOrCreate(["player-idem"]);
    const moments = [
      sampleMoment({ momentId: "m-1", gameId: "game-dup", patternKey: "back-rank" }),
    ];

    const first = await actor.applyGame("game-dup", "v1", moments);
    expect(first.alreadyApplied).toBe(false);
    expect(first.commitHash).toMatch(/^[0-9a-f]{40}$/);

    const replay = await actor.applyGame("game-dup", "v1", moments);
    expect(replay.alreadyApplied).toBe(true);
    expect(replay.commitHash).toBe(first.commitHash);

    const commits = await actor.log();
    expect(commits).toHaveLength(1);
    expect(commits[0]?.oid).toBe(first.commitHash);

    const weaknessesRaw = await actor.readFile("weaknesses.json");
    expect(weaknessesRaw).not.toBeNull();
    const weaknesses = JSON.parse(weaknessesRaw!) as NemesisWeaknesses;
    expect(weaknesses.gamesAnalyzed).toBe(1);
    expect(weaknesses.countsByKind["missed-threat"]).toBe(1);
  }, 20_000);

  it("commits two different games with accurate diffs, style promotion at >=2 games, and historical readFile", async () => {
    const actor = client.nemesis.getOrCreate(["player-diff"]);

    // Game 1: introduces knight-fork (seen in 1 game -> style unchanged at gen 0)
    const c1 = await actor.applyGame("game-1", "v1", [
      sampleMoment({
        momentId: "m-1",
        gameId: "game-1",
        kind: "missed-threat",
        patternKey: "knight-fork",
      }),
    ]);

    // Game 2: introduces a different pattern (each seen in 1 game -> style.json byte-identical)
    const c2 = await actor.applyGame("game-2", "v1", [
      sampleMoment({
        momentId: "m-2",
        gameId: "game-2",
        kind: "thrown-win",
        patternKey: "rook-endgame",
        opening: "Caro-Kann",
        color: "black",
        result: "draw",
      }),
    ]);

    // Game 3: repeats knight-fork (now seen in 2 games -> style.json changes!)
    const c3 = await actor.applyGame("game-3", "v1", [
      sampleMoment({
        momentId: "m-3",
        gameId: "game-3",
        kind: "missed-threat",
        patternKey: "knight-fork",
        opening: "Italian Game",
        color: "white",
        result: "loss",
      }),
    ]);

    expect(c1.commitHash).not.toBe(c2.commitHash);
    expect(c2.commitHash).not.toBe(c3.commitHash);

    const commits = await actor.log();
    expect(commits.map((c) => c.oid)).toEqual([
      c3.commitHash,
      c2.commitHash,
      c1.commitHash,
    ]);

    // Diff c1 -> c2: style.json did NOT change because no pattern reached >=2 games
    const diff12 = await actor.diff(c1.commitHash, c2.commitHash);
    expect(diff12).toEqual([
      { path: "README.md", status: "modified" },
      { path: "openings.json", status: "modified" },
      { path: "weaknesses.json", status: "modified" },
    ]);

    // Diff c2 -> c3: style.json DID change because knight-fork reached 2 games
    const diff23 = await actor.diff(c2.commitHash, c3.commitHash);
    expect(diff23).toEqual([
      { path: "README.md", status: "modified" },
      { path: "openings.json", status: "modified" },
      { path: "style.json", status: "modified" },
      { path: "weaknesses.json", status: "modified" },
    ]);

    // Historical readFile at c1 vs main
    const styleAtC1 = JSON.parse((await actor.readFile("style.json", c1.commitHash))!) as NemesisStyle;
    const styleAtTip = JSON.parse((await actor.readFile("style.json"))!) as NemesisStyle;
    expect(styleAtC1.generation).toBe(0);
    expect(styleAtC1.targetPatterns).toEqual([]);
    expect(styleAtTip.generation).toBe(1);
    expect(styleAtTip.targetPatterns[0]?.patternKey).toBe("knight-fork");
    expect(styleAtTip.targetPatterns[0]?.gamesSeen).toBe(2);

    const openingsTip = JSON.parse((await actor.readFile("openings.json"))!) as NemesisOpenings;
    expect(openingsTip.white["Italian Game"]?.games).toBe(2);
    expect(openingsTip.black["Caro-Kann"]?.games).toBe(1);
  }, 20_000);

  it("clones over read-only smart HTTP behind owner token with real git and rejects unauthenticated or write requests", async () => {
    const playerId = "player-clone";
    const actor = client.nemesis.getOrCreate([playerId]);

    const c1 = await actor.applyGame("g-101", "v1", [
      sampleMoment({ momentId: "m-101", gameId: "g-101", patternKey: "pin-tactic" }),
    ]);
    const c2 = await actor.applyGame("g-102", "v1", [
      sampleMoment({ momentId: "m-102", gameId: "g-102", patternKey: "pin-tactic" }),
    ]);

    // Unauthenticated clone fails (401)
    const noAuthDir = join(workDir, "clone-no-auth");
    await expect(
      git(["clone", `${gitServer.url}/nemesis/${playerId}.git`, noAuthDir]),
    ).rejects.toThrow();

    // Wrong token fails (401)
    const badAuthDir = join(workDir, "clone-bad-auth");
    await expect(
      git(["clone", `http://x:wrong-token@127.0.0.1:${gitServer.port}/nemesis/${playerId}.git`, badAuthDir]),
    ).rejects.toThrow();

    // Correct owner token succeeds!
    const cloneDir = join(workDir, "clone-ok");
    const cloneUrl = `http://x:${OWNER_TOKEN}@127.0.0.1:${gitServer.port}/nemesis/${playerId}.git`;
    await git(["clone", "--quiet", cloneUrl, cloneDir]);

    const gitLog = (await git(["-C", cloneDir, "log", "--format=%H %s"])).trim().split("\n");
    expect(gitLog).toHaveLength(2);
    expect(gitLog[0]).toContain(c2.commitHash);
    expect(gitLog[0]).toContain("game g-102 (v1)");
    expect(gitLog[1]).toContain(c1.commitHash);
    expect(gitLog[1]).toContain("game g-101 (v1)");

    // Cloned files match actor readFile
    const clonedStyle = readFileSync(join(cloneDir, "style.json"), "utf8");
    expect(clonedStyle).toBe(await actor.readFile("style.json"));

    // Repo passes git fsck --strict
    await git(["-C", cloneDir, "fsck", "--strict", "--no-progress"]);

    // Pushing is refused (read-only smart-HTTP)
    await git(["-C", cloneDir, "config", "user.name", "tester"]);
    await git(["-C", cloneDir, "config", "user.email", "tester@example.com"]);
    await git(["-C", cloneDir, "commit", "--allow-empty", "-m", "unauthorized push"]);
    await expect(git(["-C", cloneDir, "push", "origin", "HEAD:main"])).rejects.toThrow();
  }, 30_000);

  it("serializes concurrent applyGame calls for the same game without conflict or duplicate commits", async () => {
    const actor = client.nemesis.getOrCreate(["player-race"]);
    const moments = [sampleMoment({ momentId: "m-race", gameId: "game-race" })];

    const [a, b, c] = await Promise.all([
      actor.applyGame("game-race", "v1", moments),
      actor.applyGame("game-race", "v1", moments),
      actor.applyGame("game-race", "v1", moments),
    ]);

    expect(a.commitHash).toBe(b.commitHash);
    expect(b.commitHash).toBe(c.commitHash);
    expect([a.alreadyApplied, b.alreadyApplied, c.alreadyApplied].filter((x) => !x)).toHaveLength(1);
    expect(await actor.log()).toHaveLength(1);
  }, 20_000);

  it("supports per-player ownerToken stored in settings table", async () => {
    const playerId = "player-custom-token";
    const actor = client.nemesis.getOrCreate([playerId]);
    await actor.setOwnerToken("per-player-secret-99");
    await actor.applyGame("g-custom", "v1", [
      sampleMoment({ momentId: "m-custom", gameId: "g-custom" }),
    ]);

    // Default fallback token should now be rejected for this player
    await expect(
      git([
        "clone",
        `http://x:${OWNER_TOKEN}@127.0.0.1:${gitServer.port}/nemesis/${playerId}.git`,
        join(workDir, "clone-old-token"),
      ]),
    ).rejects.toThrow();

    // Per-player token stored in SQLite settings succeeds
    const cloneDir = join(workDir, "clone-custom-token");
    await git([
      "clone",
      "--quiet",
      `http://x:per-player-secret-99@127.0.0.1:${gitServer.port}/nemesis/${playerId}.git`,
      cloneDir,
    ]);
    const gitLog = (await git(["-C", cloneDir, "log", "--format=%s"])).trim().split("\n");
    expect(gitLog).toHaveLength(1);
    expect(gitLog[0]).toContain("game g-custom (v1)");
  }, 20_000);
});
