import { createClient } from "rivetkit/client";
import { DEFAULT_PINNED_PROFILE, createEngineService } from "../engines/index.ts";
import { createChessRegistry, type ChessRegistry } from "../registry.ts";
import { startHttpServer } from "./http.ts";

const DEFAULT_PLAYER = process.env.CHESS_PLAYER ?? "nebleroni";
const HTTP_PORT = Number(process.env.PORT ?? 3001);
const HTTP_HOST = process.env.HOST ?? "127.0.0.1";
const ENGINE_PORT = Number(process.env.RIVET_ENGINE_PORT ?? 26420);
const POLL_INTERVAL_MS = Number(process.env.CHESS_POLL_INTERVAL_MS ?? 5 * 60_000);
const SLICE_SIZE = Number(process.env.CHESS_REVIEW_SLICE_SIZE ?? 12);

async function main() {
  const endpoint = process.env.RIVET_ENDPOINT || `http://127.0.0.1:${ENGINE_PORT}`;
  const startLocalEngine = !process.env.RIVET_ENDPOINT;

  const engine = createEngineService();

  const registry = createChessRegistry({
    ...(startLocalEngine
      ? {
          startEngine: true,
          startServices: false,
          engineHost: "127.0.0.1",
          enginePort: ENGINE_PORT,
        }
      : { endpoint }),
    noWelcome: true,
    bank: {
      engine,
      defaultPollIntervalMs: POLL_INTERVAL_MS,
      sliceSize: SLICE_SIZE,
      profile: {
        profileId: DEFAULT_PINNED_PROFILE.id,
        profileVersion: DEFAULT_PINNED_PROFILE.profileVersion,
        depth: 20,
        ...(DEFAULT_PINNED_PROFILE.nodes !== undefined
          ? { nodes: DEFAULT_PINNED_PROFILE.nodes }
          : {}),
      },
    },
  });

  await registry.startAndWait();

  const client = createClient<ChessRegistry>({ endpoint });

  // Ensure the default player's bank actor exists and its schedule is armed.
  await client.mistakeBank.getOrCreate([DEFAULT_PLAYER]).configure({
    account: DEFAULT_PLAYER,
    pollIntervalMs: POLL_INTERVAL_MS,
    profileId: DEFAULT_PINNED_PROFILE.id,
    autoReview: true,
  });

  const http = await startHttpServer(client, {
    host: HTTP_HOST,
    port: HTTP_PORT,
    defaultPlayerId: DEFAULT_PLAYER,
  });

  console.log(
    JSON.stringify({
      event: "chess-rivet.started",
      httpUrl: http.url,
      rivetEndpoint: endpoint,
      defaultPlayer: DEFAULT_PLAYER,
      pollIntervalMs: POLL_INTERVAL_MS,
      profileId: DEFAULT_PINNED_PROFILE.id,
    }),
  );

  let stopping = false;
  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    await http.close();
    await client.dispose();
    await registry.shutdown();
    await engine.close();
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}

void main().catch((err) => {
  console.error("chess-rivet server failed:", err);
  process.exit(1);
});
