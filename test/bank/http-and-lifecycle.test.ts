import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import type { Client } from "rivetkit";
import { describe, expect, it } from "vitest";
import type { ChessRegistry } from "../../src/registry.ts";
import { canonicalizePlayerId, startHttpServer } from "../../src/server/http.ts";
import { findEmbeddedRivetEnginePids } from "../../src/server/main.ts";
import { freePort, waitUntil } from "./rivet-harness.ts";

const execFileAsync = promisify(execFile);
const MAIN_PATH = fileURLToPath(new URL("../../src/server/main.ts", import.meta.url));

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function childStockfishPids(parentPid: number): Promise<number[]> {
  const { stdout } = await execFileAsync("ps", ["-axww", "-o", "pid=,ppid=,command="], {
    maxBuffer: 4 * 1024 * 1024,
  });
  return stdout.split("\n").flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (!match) return [];
    const pid = Number(match[1]);
    const ppid = Number(match[2]);
    const cmd = match[3] ?? "";
    return ppid === parentPid && /stockfish/i.test(cmd) ? [pid] : [];
  });
}

describe("P1-9 HTTP hardening & production server lifecycle", () => {
  it("P1-9: authenticates owner routes, validates/canonicalizes player keys, and caps bodies & params BEFORE actor lookup", async () => {
    const lookups: Array<{ kind: string; key: string[] }> = [];
    const fakeClient = {
      mistakeBank: {
        getOrCreate(key: string[]) {
          lookups.push({ kind: "mistakeBank.getOrCreate", key });
          return {
            getStatus: async () => ({ playerId: key[0], ok: true }),
            listGames: async (opts: unknown) => ({ playerId: key[0], opts, games: [] }),
            pollArchives: async () => ({ imported: 0 }),
            getTimeline: async () => [],
            getReview: async () => null,
            processWork: async (opts: unknown) => ({ slicesRun: 0, opts }),
          };
        },
      },
      nemesis: {
        get(key: string[]) {
          lookups.push({ kind: "nemesis.get", key });
          return {
            fetch: async () => new Response("Unauthorized", { status: 401 }),
          };
        },
      },
    } as unknown as Client<ChessRegistry>;

    expect(canonicalizePlayerId("Nebleroni")).toBe("nebleroni");
    expect(canonicalizePlayerId("..")).toBeNull();
    expect(canonicalizePlayerId("a..b")).toBeNull();
    expect(canonicalizePlayerId("bad player")).toBeNull();
    expect(canonicalizePlayerId("a".repeat(65))).toBeNull();

    // Fail-closed when ownerToken is missing
    const savedChessTok = process.env.CHESS_OWNER_TOKEN;
    const savedNemTok = process.env.NEMESIS_OWNER_TOKEN;
    delete process.env.CHESS_OWNER_TOKEN;
    delete process.env.NEMESIS_OWNER_TOKEN;
    const unconfigured = await startHttpServer(fakeClient, { port: 0, ownerToken: "" });
    try {
      const res503 = await fetch(`${unconfigured.url}/status`);
      expect(res503.status).toBe(503);
      expect(lookups).toHaveLength(0);
    } finally {
      await unconfigured.close();
      if (savedChessTok !== undefined) process.env.CHESS_OWNER_TOKEN = savedChessTok;
      if (savedNemTok !== undefined) process.env.NEMESIS_OWNER_TOKEN = savedNemTok;
    }

    const OWNER_TOKEN = "http-hardening-secret-123";
    const srv = await startHttpServer(fakeClient, {
      port: 0,
      ownerToken: OWNER_TOKEN,
      maxBodyBytes: 256,
    });

    try {
      // 1. /health is public and touches zero actors
      const health = await fetch(`${srv.url}/health`);
      expect(health.status).toBe(200);
      expect(lookups).toHaveLength(0);

      // 2. Unauthenticated and wrong-token requests rejected BEFORE any actor lookup
      for (const path of [
        "/status",
        "/api/players/nebleroni/status",
        "/api/players/nebleroni/games",
        "/api/players/nebleroni/timeline",
      ]) {
        const noAuth = await fetch(`${srv.url}${path}`);
        expect(noAuth.status).toBe(401);
        const badAuth = await fetch(`${srv.url}${path}`, {
          headers: { authorization: "Bearer wrong-token" },
        });
        expect(badAuth.status).toBe(401);
      }
      expect(lookups).toHaveLength(0);

      const authHeaders = {
        authorization: `Bearer ${OWNER_TOKEN}`,
        "content-type": "application/json",
      };

      // 3. Invalid player keys rejected BEFORE actor lookup
      for (const badPath of [
        "/status?player=..%2Fsecret",
        "/api/players/bad%20space/games",
        `/api/players/${"a".repeat(65)}/games`,
      ]) {
        const res = await fetch(`${srv.url}${badPath}`, { headers: authHeaders });
        expect(res.status).toBe(400);
      }
      expect(lookups).toHaveLength(0);

      // 4. Out-of-bounds work & list params rejected BEFORE actor lookup
      expect(
        (await fetch(`${srv.url}/api/players/nebleroni/games?limit=9999`, { headers: authHeaders }))
          .status,
      ).toBe(400);
      expect(
        (await fetch(`${srv.url}/api/players/nebleroni/games?offset=-1`, { headers: authHeaders }))
          .status,
      ).toBe(400);
      expect(
        (
          await fetch(`${srv.url}/api/players/nebleroni/review`, {
            method: "POST",
            headers: authHeaders,
            body: JSON.stringify({ maxSlices: 999 }),
          })
        ).status,
      ).toBe(400);
      expect(
        (
          await fetch(`${srv.url}/api/players/nebleroni/review`, {
            method: "POST",
            headers: authHeaders,
            body: JSON.stringify({ sliceSize: 500 }),
          })
        ).status,
      ).toBe(400);
      expect(lookups).toHaveLength(0);

      // 5. Oversized JSON body -> 413 BEFORE actor lookup
      const bigBody = await fetch(`${srv.url}/api/players/nebleroni/review`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ gameId: "x".repeat(512) }),
      });
      expect(bigBody.status).toBe(413);
      expect(lookups).toHaveLength(0);

      // 6. Actor endpoints are NOT exposed via HTTP
      const rawActorRes = await fetch(`${srv.url}/registry/actors/mistakeBank`, {
        headers: authHeaders,
      });
      expect(rawActorRes.status).toBe(404);
      expect(lookups).toHaveLength(0);

      // 7. Valid authorized request canonicalizes playerId before lookup
      const okRes = await fetch(`${srv.url}/api/players/Nebleroni/games?limit=10&offset=0`, {
        headers: authHeaders,
      });
      expect(okRes.status).toBe(200);
      expect(lookups).toEqual([{ kind: "mistakeBank.getOrCreate", key: ["nebleroni"] }]);
    } finally {
      await srv.close();
    }
  });

  it("reports an unavailable embedded engine before puzzle requests can hang", async () => {
    let ready = false;
    const client = {
      mistakeBank: { getOrCreate: () => ({ nextBlitzRound: async () => [] }) },
    } as unknown as Client<ChessRegistry>;
    const server = await startHttpServer(client, {
      port: 0, ownerToken: "test-owner", enableNemesisGit: false, engineReady: async () => ready,
    });
    try {
      const health = await fetch(server.url + "/health");
      expect(health.status).toBe(503);
      expect(await health.json()).toEqual({ ok: false });
      const drills = server.url + "/api/players/owner/drills/";
      const headers = { authorization: "Bearer test-owner" };
      for (const route of ["next", "blitz", "attempts"]) {
        const method = route === "attempts" ? "POST" : "GET";
        expect((await fetch(drills + route, { headers, method })).status).toBe(503);
      }
      ready = true;
      expect((await fetch(server.url + "/health")).status).toBe(200);
      expect((await fetch(drills + "blitz", { headers })).status).toBe(200);
    } finally { await server.close(); }
  });

  it("validates puzzle submissions before lookup and forwards hints, steps, and deferrals", async () => {
    const submissions: unknown[] = [];
    let lookups = 0;
    const fakeClient = {
      mistakeBank: {
        getOrCreate() {
          lookups++;
          return {
            checkBlitzMove: async () => ({ accepted: true }),
            submitAttempt: async (input: unknown) => {
              submissions.push(input);
              return { status: "expired" };
            },
          };
        },
      },
    } as unknown as Client<ChessRegistry>;
    const server = await startHttpServer(fakeClient, { port: 0, ownerToken: "test-owner", enableNemesisGit: false });
    try {
      for (const answers of [[], [{ puzzleId: "../x", clean: true }], [{ puzzleId: "abc", clean: 1 }]]) {
        const bad = await fetch(`${server.url}/api/players/owner/drills/blitz`, {
          method: "POST", headers: { authorization: "Bearer test-owner", "content-type": "application/json" },
          body: JSON.stringify({ round: "one", answers }),
        });
        expect(bad.status).toBe(400);
      }
      const noKind = await fetch(`${server.url}/api/players/owner/openings?selection=correspondence`, { headers: { authorization: "Bearer test-owner" } });
      expect(noKind.status).toBe(400);
      const check = (move: string) => fetch(`${server.url}/api/players/owner/drills/blitz/check`, {
        method: "POST",
        headers: { authorization: "Bearer test-owner", "content-type": "application/json" },
        body: JSON.stringify({ fen: "7k/5Q2/6K1/8/8/8/8/8 w - - 0 1", solution: "f7g7", move }),
      });
      expect((await check("a2a3")).status).toBe(400);
      expect(lookups).toBe(0);
      const body = { assignmentId: "assignment", attemptId: "attempt", move: "e2e4", square: null };
      const post = (body: object) => fetch(`${server.url}/api/players/owner/drills/attempts`, {
        method: "POST",
        headers: { authorization: "Bearer test-owner", "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      for (const fields of [{ step: -1 }, { step: 0.5 }, { hinted: "false" }, { assignmentId: "?" }]) {
        expect((await post({ ...body, ...fields })).status).toBe(400);
      }
      expect((await post({ assignmentId: "assignment", defer: true, day: "today" })).status).toBe(400);
      expect((await post({ assignmentId: "assignment", defer: false, day: "2026-12-02" })).status).toBe(400);
      expect(lookups).toBe(0);
      const deferral = { assignmentId: "assignment", defer: true, day: "2026-12-02" };
      expect((await post(deferral)).status).toBe(200);
      expect((await post({ ...body, step: 0, hinted: false })).status).toBe(200);
      expect(submissions).toEqual([deferral, { ...body, step: 0, hinted: false }]);
      expect(await (await check("f7f8")).json()).toEqual({ accepted: true });
    } finally {
      await server.close();
    }
  });

  it("production main.ts mounts nemesis git endpoint and stops embedded Rivet engine, Stockfish, and active lc0 on SIGTERM", async () => {
    const storage = await mkdtemp(join(tmpdir(), "chess-main-lifecycle-"));
    const workDir = await mkdtemp(join(tmpdir(), "chess-main-git-"));
    const enginePort = await freePort();
    const OWNER_TOKEN = "prod-lifecycle-secret-77";

    // Tiny 4-ply real chess game for fast Stockfish evaluation
    const tinyGame = {
      url: "https://www.chess.com/game/live/919191",
      pgn: `[Event "Live Chess"]
[White "nebleroni"]
[Black "rival"]
[Result "0-1"]
[ECOUrl "https://www.chess.com/openings/Fools-Mate"]

1. f3 e5 2. g4 Qh4# 0-1`,
      end_time: 1732960000,
      time_control: "600",
      time_class: "rapid",
      rated: true,
      rules: "chess",
      white: { username: "nebleroni", rating: 1400, result: "checkmated" },
      black: { username: "rival", rating: 1410, result: "win" },
    };

    let mockBaseUrl = "";
    const mockChessCom: Server = createServer((req, res) => {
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
        res.writeHead(200, { "content-type": "application/json", etag: '"main-v1"' });
        res.end(JSON.stringify({ games: [tinyGame] }));
        return;
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((resolve) => mockChessCom.listen(0, "127.0.0.1", resolve));
    mockBaseUrl = `http://127.0.0.1:${(mockChessCom.address() as AddressInfo).port}`;

    const fakeLc0 = join(workDir, "lc0");
    const lc0PidFile = join(workDir, "lc0.pid");
    await writeFile(fakeLc0, [
      "#!/bin/sh",
      'printf "%s\\n" "$$" > "$TEST_LC0_PID_PATH"',
      'kill -TERM "$PPID"',
      "exec sleep 30",
      "",
    ].join("\n"), { mode: 0o755 });

    const cleanEnv: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (v === undefined) continue;
      if (
        k === "RIVET_ENDPOINT" ||
        k === "RIVET_ENGINE" ||
        k === "RIVET_RUN_ENGINE_PORT" ||
        k === "RIVET_RUN_ENGINE_HOST"
      ) {
        continue;
      }
      cleanEnv[k] = v;
    }

    const child = spawn(process.execPath, ["--import", "tsx", MAIN_PATH], {
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...cleanEnv,
        PORT: "0",
        HOST: "127.0.0.1",
        CHESS_PLAYER: "nebleroni",
        CHESS_OWNER_TOKEN: OWNER_TOKEN,
        CHESS_POLL_INTERVAL_MS: "600000",
        CHESSCOM_BASE_URL: mockBaseUrl,
        RIVET_ENGINE_PORT: String(enginePort),
        RIVETKIT_STORAGE_PATH: storage,
        RIVET_LOG_LEVEL: "error",
        LC0_PATH: fakeLc0,
        MAIA_WEIGHTS_PATH: join(workDir, "unused-maia-weights.pb.gz"),
        TEST_LC0_PID_PATH: lc0PidFile,
      },
    });

    let stdout = "";
    let stderr = "";
    let startedPayload: { httpUrl: string; nemesisGitMounted?: boolean } | null = null;

    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
      for (const line of stdout.split("\n")) {
        if (!startedPayload && line.includes("chess-rivet.started")) {
          try {
            const parsed = JSON.parse(line);
            if (parsed.event === "chess-rivet.started") startedPayload = parsed;
          } catch {
            // partial line
          }
        }
      }
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });

    try {
      await waitUntil(
        () => startedPayload !== null || child.exitCode !== null,
        25_000,
        "main.ts to emit chess-rivet.started",
        () => `exitCode=${child.exitCode}\nstdout=${stdout}\nstderr=${stderr}`,
      );
      expect(startedPayload).not.toBeNull();
      expect(startedPayload!.nemesisGitMounted).toBe(true);
      const httpUrl = startedPayload!.httpUrl;
      const httpPort = new URL(httpUrl).port;
      expect((await fetch(httpUrl + "/health")).status).toBe(200);
      // The engine answers any web page open on this machine, so RivetKit's well-known key must not open it.
      const logs = join(storage, ".rivetkit/var/logs/rivet-engine");
      const engineLog = (await Promise.all((await readdir(logs)).map((name) => readFile(join(logs, name), "utf8")))).join("");
      expect(engineLog).toContain("Telemetry { enabled: false }");
      for (const key of ["default", "", OWNER_TOKEN]) {
        const list = await fetch(`http://127.0.0.1:${enginePort}/actors?namespace=default&name=mistakeBank`, {
          headers: { authorization: `Bearer ${key}`, origin: "https://elsewhere.example" },
        });
        expect(list.status).toBe(401);
      }
      const authHeaders = {
        authorization: `Bearer ${OWNER_TOKEN}`,
        "content-type": "application/json",
      };

      // 1. Poll & review the tiny game using REAL Stockfish -> creates a REAL nemesis commit!
      const pollRes = await fetch(`${httpUrl}/api/players/nebleroni/poll`, {
        method: "POST",
        headers: authHeaders,
      });
      expect(pollRes.status).toBe(200);

      const reviewRes = await fetch(`${httpUrl}/api/players/nebleroni/review`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ maxSlices: 5, sliceSize: 10 }),
      });
      expect(reviewRes.status).toBe(200);

      // Wait for review completion (in case autoReview scheduled work ran concurrently).
      await waitUntil(
        async () => {
          const r = await fetch(
            `${httpUrl}/api/players/nebleroni/review?gameId=${encodeURIComponent("chesscom:live/919191")}`,
            { headers: authHeaders },
          );
          if (r.status !== 200) return false;
          const body = (await r.json()) as { review?: { phase?: string } };
          return body.review?.phase === "completed";
        },
        20_000,
        "real Stockfish review to complete and commit to nemesis",
      );

      const round = await fetch(`${httpUrl}/api/players/nebleroni/drills/blitz`, { headers: authHeaders });
      expect(round.status).toBe(200);
      expect(await round.json()).toHaveLength(10);

      // 2. Verify mounted nemesis git endpoint on the production HTTP server!
      const unauthGit = await fetch(
        `${httpUrl}/nemesis/nebleroni.git/info/refs?service=git-upload-pack`,
      );
      expect(unauthGit.status).toBe(401);

      const cloneDir = join(workDir, "prod-clone");
      await execFileAsync(
        "git",
        [
          "clone",
          "--quiet",
          `http://x:${OWNER_TOKEN}@127.0.0.1:${httpPort}/nemesis/nebleroni.git`,
          cloneDir,
        ],
        { env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } },
      );
      const { stdout: gitLog } = await execFileAsync("git", ["-C", cloneDir, "log", "--format=%s"]);
      expect(gitLog).toContain("chesscom:live/919191");

      // 3. Record live embedded rivet-engine & Stockfish child PIDs before SIGTERM.
      const serverPid = child.pid!;
      const enginePidsBefore = await findEmbeddedRivetEnginePids(serverPid, storage);
      const stockfishPidsBefore = await childStockfishPids(serverPid);
      expect(enginePidsBefore.length).toBeGreaterThanOrEqual(1);
      expect(stockfishPidsBefore.length).toBeGreaterThanOrEqual(1);

      // The lc0 fixture signals its parent as it starts, so shutdown overlaps the bot turn.
      const exited = once(child, "exit");
      const match = await fetch(`${httpUrl}/api/players/nebleroni/matches`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ ownerColor: "black" }),
      });
      expect(match.status).toBe(201);
      const { matchId } = await match.json() as { matchId: string };
      void fetch(`${httpUrl}/api/players/nebleroni/matches/${matchId}`, { headers: authHeaders }).catch(() => {});

      let lc0Pid = 0;
      await waitUntil(async () => {
        lc0Pid = Number(await readFile(lc0PidFile, "utf8").catch(() => ""));
        return lc0Pid > 0;
      }, 30_000, "lc0 to start", () => stderr);
      await delay(50);
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
      const [code, signal] = await Promise.race([
        exited,
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error(`main.ts did not exit on SIGTERM\n${stderr}`)), 8_000).unref(),
        ),
      ]);
      expect([code, signal]).toEqual([143, null]);
      expect(await findEmbeddedRivetEnginePids(serverPid, storage)).toEqual([]);
      expect([...enginePidsBefore, ...stockfishPidsBefore, lc0Pid].filter(isAlive)).toEqual([]);
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGKILL");
      }
      const leftover = await findEmbeddedRivetEnginePids(child.pid ?? -1, storage);
      for (const pid of leftover) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          // already dead
        }
      }
      mockChessCom.closeAllConnections();
      await new Promise<void>((resolve) => mockChessCom.close(() => resolve()));
      await rm(storage, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      await rm(workDir, { recursive: true, force: true });
    }
  }, 90_000);
});
