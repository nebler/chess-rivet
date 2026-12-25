import { execFile } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { availableParallelism, homedir } from "node:os";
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
import { ENGINE_LOG_BYTES, engineOnPort, freeBytes, keepEngine } from "./keep-engine.ts";

const execFileAsync = promisify(execFile);
const CERTIFICATES = "/etc/ssl/cert.pem";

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

/** A server that was killed leaves its engine running. After a change of the owner token that one would refuse us. */
async function stopEngineWithOtherKey(endpoint: string, port: number, token: string) {
  const pid = await engineOnPort(port);
  if (!pid) return;
  const answer = await fetch(endpoint + "/actors?namespace=default&name=mistakeBank&limit=1", {
    headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(3_000),
  }).catch(() => null);
  if (answer?.status === 401) await stopEmbeddedRivetEngines([pid]);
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
  if (!isLoopbackHost(httpHost) && !options.defaultPlayer && !process.env.CHESS_PLAYER) {
    throw new Error("Set CHESS_PLAYER to your Chess.com name, or this server collects somebody else's games");
  }
  // Strangers can try keys all day. A long random one can't be guessed, so nobody needs a limit on tries.
  if (!isLoopbackHost(httpHost) && ownerToken.length < 24) {
    throw new Error("CHESS_OWNER_TOKEN is too short for a server others can reach. Make one with: openssl rand -hex 32");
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
  // RivetKit's own key for a local engine is the word "default", and the engine answers every web page that asks.
  // With that key any site open in a browser on this machine could read and change every player. This one stays
  // the same across restarts, so an engine left over from a killed server is still ours.
  const engineToken = startLocalEngine ? createHmac("sha256", ownerToken).update("rivet-engine").digest("hex") : undefined;

  const reviewWorkers = process.env.CHESS_REVIEW_WORKERS ? Number(process.env.CHESS_REVIEW_WORKERS) : undefined;
  const engine = createEngineService({
    // A process only starts when an answer needs it, so one player still uses two.
    lanes: {
      judge: { concurrency: Math.max(2, Math.min(4, availableParallelism())) },
      // How many processor cores checking imported games may use. Unset: all but one, at most four.
      ...(reviewWorkers !== undefined && { background: { concurrency: reviewWorkers } }),
    },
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
          token: engineToken!,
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
      // Many players share one line to Chess.com: whoever stays away is asked about less, after a month not at all.
      ...(!isLoopbackHost(httpHost) && { idlePoll: { afterMs: 3_600_000, everyMs: 6 * 3_600_000, stopAfterMs: 30 * 86_400_000 } }),
      sliceSize,
      profile: {
        profileId: effectiveProfile.id,
        profileVersion: effectiveProfile.profileVersion,
        profileFingerprint: engine.defaultProfileFingerprint,
        ...(effectiveProfile.nodes !== undefined ? { nodes: effectiveProfile.nodes } : {}),
      },
    },
  });

  const engineHealth = async () => {
    const response = await fetch(endpoint + "/health", { signal: AbortSignal.timeout(1500), redirect: "error" });
    const health = await response.json() as { runtime?: string; status?: string };
    return response.ok && health.runtime === "engine" && health.status === "ok";
  };
  const client = createClient<ChessRegistry>({ endpoint, ...(engineToken && { token: engineToken }) });
  const booted = Promise.withResolvers<void>();
  booted.promise.catch(() => {}); // Reported by the start below.
  let keeper: Awaited<ReturnType<typeof keepEngine>> | undefined;

  // Mount owner API + read-only Nemesis Git smart-HTTP endpoint on the production server.
  // It listens first: the engine needs seconds to start, and a page opened meanwhile waits for its data
  // instead of finding nothing there.
  const http = await startHttpServer(client, {
    host: httpHost,
    port: httpPort,
    defaultPlayerId: defaultPlayer,
    ownerToken,
    localAutoLogin,
    enableNemesisGit: true,
    whenReady: async () => {
      await booted.promise;
      return keeper ? keeper.ready() : true;
    },
    ...(startLocalEngine && {
      // A busy computer answers late. Only a refused connection or a bad answer means the engine is gone.
      engineReady: () => engineHealth().catch(error => error instanceof Error && error.name === "TimeoutError"),
    }),
  });

  let initialEnginePids: number[] = [];
  try {
    if (startLocalEngine) {
      const free = freeBytes(storagePath ?? homedir());
      // RivetKit would wait a minute and then report something else.
      if (free < ENGINE_LOG_BYTES) throw new Error(`Only ${(free / 1024 ** 3).toFixed(1)} GB is free on this disk. The Rivet engine needs 4 GB to start.`);
    }
    if (startLocalEngine) await stopEngineWithOtherKey(endpoint, enginePort, engineToken!);
    // The engine loads the trusted certificates at its start. Out of the Mac's keychain that takes longer than
    // the rest of the start; the system's own file has them too. Certificates are still checked. Only the
    // engine gets this: the app takes it back once the engine runs.
    const fromFile = startLocalEngine && process.platform === "darwin" && !process.env.SSL_CERT_FILE && existsSync(CERTIFICATES);
    if (fromFile) process.env.SSL_CERT_FILE = CERTIFICATES;
    if (engineToken) process.env.RIVET__AUTH__ADMIN_TOKEN = engineToken;
    // The engine sends its own errors to its maker (Sentry) unless it is told not to.
    if (startLocalEngine) process.env.RIVET__TELEMETRY__ENABLED = "false";
    await registry.startAndWait().finally(() => {
      if (fromFile) delete process.env.SSL_CERT_FILE;
      delete process.env.RIVET__AUTH__ADMIN_TOKEN;
      delete process.env.RIVET__TELEMETRY__ENABLED;
    });
    if (startLocalEngine) {
      initialEnginePids = await findEmbeddedRivetEnginePids(process.pid, storagePath);
      if (!initialEnginePids.length) {
        const leftover = await engineOnPort(enginePort);
        if (leftover) initialEnginePids = [leftover];
      }
      const [pid] = initialEnginePids;
      if (!pid) console.warn("chess-rivet: found no Rivet engine process, so it will not be started again after a sleep.");
      else {
        keeper = await keepEngine(pid, enginePort, () => engineHealth().catch(() => false)).catch((error) => {
          console.warn("chess-rivet: the Rivet engine will not be started again after a sleep:", error);
          return undefined;
        });
      }
    }
    // Ensure the default player's bank actor exists and its schedule is armed.
    await client.mistakeBank.getOrCreate([defaultPlayer]).configure({
      account: defaultPlayer,
      pollIntervalMs,
      profileId: effectiveProfile.id,
      autoReview: true,
    });
    booted.resolve();
  } catch (error) {
    booted.reject(error);
    keeper?.stop();
    await http.close().catch(() => {});
    throw error;
  }

  let shutdownPromise: Promise<void> | null = null;
  const shutdown = (): Promise<void> => {
    if (shutdownPromise) return shutdownPromise;
    shutdownPromise = (async () => {
      keeper?.stop();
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
  // Rivet's default folder (~/.rivetkit) is shared by every Rivet project on the computer. A project with
  // a newer Rivet rewrites the records there, and this app can't read them any more.
  if (!process.env.RIVETKIT_STORAGE_PATH && !process.env.RIVET_ENDPOINT) {
    process.env.CHESS_STUDY_DIR ??= join(".data", "studies");
    process.env.RIVETKIT_STORAGE_PATH = join(homedir(), ".local/share/chess-rivet/rivet");
    mkdirSync(process.env.RIVETKIT_STORAGE_PATH, { recursive: true });
  }
  // Without the human-move models Nemesis quietly plays a limited Stockfish instead.
  const models = join(homedir(), ".local/share/chess-rivet/maia");
  if (!process.env.MAIA_WEIGHTS_PATH && existsSync(models)) process.env.MAIA_WEIGHTS_DIR ??= models;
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
