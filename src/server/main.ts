import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { createClient } from "rivetkit/client";
import { readCached, storeCached } from "./analysis/game-cache.ts";
import { PRACTICE_VERSION } from "../actors/bank/practice.ts";
import { analysisEngine } from "./analysis/engine.ts";
import { createEngineService } from "../engines/index.ts";
import { stopChessEngineProcesses } from "../engines/processes.ts";
import { createChessComImporter } from "../import/chesscom.ts";
import { createChessRegistry, type ChessRegistry } from "../registry.ts";
import { canonicalizePlayerId, startHttpServer } from "./http.ts";

const execFileAsync = promisify(execFile);

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function sendSignal(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(pid, signal);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ESRCH") throw err;
  }
}

/**
 * Find embedded `rivet-engine` processes belonging to this server process
 * (by direct parent PID or matching RIVETKIT_STORAGE_PATH).
 */
export async function findEmbeddedRivetEnginePids(
  parentPid: number,
  storagePath?: string,
): Promise<number[]> {
  try {
    const { stdout } = await execFileAsync("ps", ["-axww", "-o", "pid=,ppid=,command="], {
      maxBuffer: 4 * 1024 * 1024,
    });
    const pids = new Set<number>();
    for (const line of stdout.split("\n")) {
      const match = /^\s*(\d+)\s+(\d+)\s+(?:\S*\/)?rivet-engine(?:\s|$)(.*)$/.exec(line);
      if (!match) continue;
      const pid = Number(match[1]);
      const ppid = Number(match[2]);
      const cmd = match[3] ?? "";
      if (ppid === parentPid || (storagePath && cmd.includes(`${storagePath}/`))) {
        pids.add(pid);
      }
    }
    return [...pids];
  } catch {
    return [];
  }
}

export async function stopEmbeddedRivetEngines(
  pids: ReadonlyArray<number>,
  graceMs = 3_000,
): Promise<void> {
  const unique = [...new Set(pids)].filter((p) => p > 0 && isAlive(p));
  if (unique.length === 0) return;

  for (const pid of unique) sendSignal(pid, "SIGTERM");
  const deadline = Date.now() + graceMs;
  while (Date.now() < deadline && unique.some(isAlive)) {
    await delay(50);
  }
  for (const pid of unique) {
    if (isAlive(pid)) sendSignal(pid, "SIGKILL");
  }
  const killDeadline = Date.now() + 1_500;
  while (Date.now() < killDeadline && unique.some(isAlive)) {
    await delay(50);
  }
  const survivors = unique.filter(isAlive);
  if (survivors.length > 0) {
    throw new Error(`rivet-engine processes did not exit: ${survivors.join(", ")}`);
  }
}

export interface ProductionServerOptions {
  readonly defaultPlayer?: string;
  readonly httpHost?: string;
  readonly httpPort?: number;
  readonly enginePort?: number;
  readonly rivetEndpoint?: string;
  readonly pollIntervalMs?: number;
  readonly sliceSize?: number;
  readonly ownerToken?: string;
  readonly internalToken?: string;
  readonly chessComBaseUrl?: string;
  readonly stockfishPath?: string;
  readonly registerSignalHandlers?: boolean;
}

export interface RunningProductionServer {
  readonly httpUrl: string;
  readonly rivetEndpoint: string;
  readonly defaultPlayer: string;
  readonly embeddedEnginePids: ReadonlyArray<number>;
  shutdown(): Promise<void>;
}

export async function startProductionServer(
  options: ProductionServerOptions = {},
): Promise<RunningProductionServer> {
  const rawPlayer = options.defaultPlayer ?? process.env.CHESS_PLAYER ?? "nebleroni";
  const defaultPlayer = canonicalizePlayerId(rawPlayer);
  if (!defaultPlayer) {
    throw new Error(`Invalid CHESS_PLAYER "${rawPlayer}"`);
  }

  const httpPort = options.httpPort ?? Number(process.env.PORT ?? 3001);
  const httpHost = options.httpHost ?? process.env.HOST ?? "127.0.0.1";
  const enginePort = options.enginePort ?? Number(process.env.RIVET_ENGINE_PORT ?? 26420);
  const pollIntervalMs =
    options.pollIntervalMs ?? Number(process.env.CHESS_POLL_INTERVAL_MS ?? 5 * 60_000);
  const sliceSize = options.sliceSize ?? Number(process.env.CHESS_REVIEW_SLICE_SIZE ?? 12);

  const ownerToken =
    options.ownerToken?.trim() ||
    process.env.CHESS_OWNER_TOKEN?.trim() ||
    process.env.NEMESIS_OWNER_TOKEN?.trim() ||
    (isLoopbackHost(httpHost) ? localOwnerToken() : "");
  if (!ownerToken) {
    throw new Error(
      "CHESS_OWNER_TOKEN (or NEMESIS_OWNER_TOKEN) must be set when the server listens beyond this machine",
    );
  }
  // On this machine the browser signs in by itself; set CHESS_REQUIRE_LOGIN=1 to keep the login form.
  const localAutoLogin = isLoopbackHost(httpHost) && process.env.CHESS_REQUIRE_LOGIN !== "1";

  const internalToken =
    options.internalToken?.trim() ||
    process.env.NEMESIS_INTERNAL_TOKEN?.trim() ||
    randomBytes(32).toString("hex");

  const externalEndpoint = options.rivetEndpoint ?? process.env.RIVET_ENDPOINT;
  const endpoint = externalEndpoint || `http://127.0.0.1:${enginePort}`;
  const startLocalEngine = !externalEndpoint;
  const storagePath = process.env.RIVETKIT_STORAGE_PATH || undefined;

  const engine = createEngineService({
    lanes: { judge: { concurrency: 2 } },
    ...(options.stockfishPath ? { binaryPath: options.stockfishPath } : {}),
  });
  const effectiveProfile = engine.defaultProfile;
  const chessComBaseUrl = options.chessComBaseUrl ?? process.env.CHESSCOM_BASE_URL;
  const importer = createChessComImporter({
    ...(chessComBaseUrl ? { baseUrl: chessComBaseUrl } : {}),
  });

  const registry = createChessRegistry({
    ...(startLocalEngine
      ? {
          startEngine: true,
          startServices: false,
          // Keep the Rivet actor endpoint private on loopback only (P1-9).
          engineHost: "127.0.0.1",
          enginePort,
        }
      : { endpoint }),
    noWelcome: true,
    // Own SIGINT/SIGTERM in this module so Stockfish and the embedded Rivet engine
    // are both stopped deterministically before exit.
    shutdown: { disableSignalHandlers: true, gracePeriodMs: 2_000 },
    nemesis: {
      ownerToken,
      internalToken,
    },
    bank: {
      practiceCache: { readCached, storeCached, version: PRACTICE_VERSION },
      importer,
      engine,
      nemesisAuthToken: internalToken,
      defaultPollIntervalMs: pollIntervalMs,
      sliceSize,
      profile: {
        profileId: effectiveProfile.id,
        profileVersion: effectiveProfile.profileVersion,
        profileFingerprint: engine.defaultProfileFingerprint,
        ...(effectiveProfile.nodes !== undefined ? { nodes: effectiveProfile.nodes } : {}),
      },
    },
  });

  await registry.startAndWait();

  const initialEnginePids = startLocalEngine
    ? await findEmbeddedRivetEnginePids(process.pid, storagePath)
    : [];

  const client = createClient<ChessRegistry>({ endpoint });

  // Ensure the default player's bank actor exists and its schedule is armed.
  await client.mistakeBank.getOrCreate([defaultPlayer]).configure({
    account: defaultPlayer,
    pollIntervalMs,
    profileId: effectiveProfile.id,
    autoReview: true,
  });

  // Mount owner API + read-only Nemesis Git smart-HTTP endpoint on the production server.
  const http = await startHttpServer(client, {
    host: httpHost,
    port: httpPort,
    defaultPlayerId: defaultPlayer,
    ownerToken,
    localAutoLogin,
    enableNemesisGit: true,
    ...(startLocalEngine && {
      engineReady: async () => {
        try {
          const response = await fetch(endpoint + "/health", { signal: AbortSignal.timeout(1500), redirect: "error" });
          const health = await response.json() as { runtime?: string; status?: string };
          return response.ok && health.runtime === "engine" && health.status === "ok";
        } catch { return false; }
      },
    }),
  });

  let shutdownPromise: Promise<void> | null = null;
  const shutdown = (): Promise<void> => {
    if (shutdownPromise) return shutdownPromise;
    shutdownPromise = (async () => {
      const currentEnginePids = startLocalEngine
        ? [
            ...initialEnginePids,
            ...(await findEmbeddedRivetEnginePids(process.pid, storagePath)),
          ]
        : [];
      await http.close().catch(() => {});
      await client.dispose().catch(() => {});
      try {
        await registry.shutdown();
      } finally {
        await analysisEngine.close().catch(() => {});
        await engine.close().catch(() => {});
        try {
          if (startLocalEngine) {
            const trailingEnginePids = await findEmbeddedRivetEnginePids(process.pid, storagePath);
            await stopEmbeddedRivetEngines([...currentEnginePids, ...trailingEnginePids]);
          }
        } finally {
          await stopChessEngineProcesses();
        }
      }
    })();
    return shutdownPromise;
  };

  if (options.registerSignalHandlers !== false) {
    let exiting = false;
    const onSignal = (signal: NodeJS.Signals) => {
      if (exiting) return;
      exiting = true;
      void shutdown().then(
        () => process.exit(signal === "SIGINT" ? 130 : 143),
        (error) => {
          console.error("chess-rivet shutdown failed:", error);
          process.exit(1);
        },
      );
    };
    // A second signal can arrive while the registry is draining.
    process.on("SIGINT", onSignal);
    process.on("SIGTERM", onSignal);
  }

  console.log(
    JSON.stringify({
      event: "chess-rivet.started",
      httpUrl: http.url,
      rivetEndpoint: endpoint,
      defaultPlayer,
      pollIntervalMs,
      profileId: effectiveProfile.id,
      nemesisGitMounted: true,
    }),
  );

  return {
    httpUrl: http.url,
    rivetEndpoint: endpoint,
    defaultPlayer,
    embeddedEnginePids: initialEnginePids,
    shutdown,
  };
}

const isEntrypoint =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isEntrypoint) {
  void startProductionServer().catch((err) => {
    console.error("chess-rivet server failed:", err);
    process.exit(1);
  });
}

function isLoopbackHost(host: string): boolean {
  return host === "127.0.0.1" || host === "localhost" || host === "::1";
}

/**
 * A stable owner token for local use, kept in a private file so the nemesis actor
 * (which stores the token it was created with) keeps accepting it across restarts.
 */
function localOwnerToken(): string {
  const file = process.env.CHESS_OWNER_TOKEN_FILE ?? join(homedir(), ".local/share/chess-rivet/owner-token");
  if (existsSync(file)) {
    const stored = readFileSync(file, "utf8").trim();
    if (stored) return stored;
  }
  const token = randomBytes(32).toString("hex");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${token}\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
  return token;
}
