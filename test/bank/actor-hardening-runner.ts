import { Repository, type Sql } from "grove-store";
import { actor, setup } from "rivetkit";
import { createClient } from "rivetkit/client";
import { db } from "rivetkit/db";
import { createResumableReviewRunner } from "../../src/review/index.ts";
import { createChessRegistry, type ChessRegistry } from "../../src/registry.ts";
import { startHttpServer } from "../../src/server/http.ts";

const enginePort = Number(process.env.TEST_ENGINE_PORT);
const options = { startEngine: true, startServices: false, enginePort, engineHost: "127.0.0.1", noWelcome: true };

if (process.env.TEST_LEGACY_NEMESIS === "1") {
  const legacyNemesis = actor({
    db: db({ onMigrate: async (sql) => {
      await new Repository(sql as unknown as Sql).migrate();
      await sql.execute(`CREATE TABLE IF NOT EXISTS applied (
        gameId TEXT NOT NULL, profileVersion TEXT NOT NULL, commitHash TEXT NOT NULL,
        appliedAt INTEGER NOT NULL, PRIMARY KEY (gameId, profileVersion)
      )`);
    } }),
    onCreate: async (c) => {
      await new Repository(c.db as unknown as Sql).init({ defaultBranch: "main", readOnly: false });
    },
    actions: {
      seed: async (c, gameId: string) => {
        const { commit } = await new Repository(c.db as unknown as Sql).commit({
          branch: "main", expect: null, message: "Legacy review",
          changes: { "legacy.txt": "original\n" }, author: { name: "test", email: "test@example.com" },
        });
        await c.db.execute("INSERT INTO applied VALUES (?, 'v1', ?, ?)", gameId, commit, Date.now());
        process.send?.({ event: "legacy-seeded", commit });
        return commit;
      },
    },
  });
  const registry = setup({ ...options, use: { nemesis: legacyNemesis } });
  await registry.startAndWait();
  const client = createClient<typeof registry>({ endpoint: `http://127.0.0.1:${enginePort}` });
  await client.nemesis.getOrCreate(["upgraded"]).seed("legacy-game");
  await client.dispose();
} else {
  const runner = createResumableReviewRunner();
  const delayed = new Set<string>();
  const registry = createChessRegistry({
    ...options,
    bank: {
      nemesisAuthToken: "test-internal",
      actionTimeoutMs: 2_500,
      actionReserveMs: 1_500,
      exactConversion: async (_root, _after, move) => {
        if (move.lan === "c5c4") return undefined;
        return { root: "win", child: move.lan === "c5b6" ? "draw" : "loss" };
      },
      engine: {
        async evaluate(request) {
          process.send?.({ event: "evaluation", key: request.requestKey, deadlineMs: request.deadlineMs });
          if (/^rematch:(slow|cancel)-review:.*:ply:1$/.test(request.requestKey)
              && !delayed.has(request.requestKey)) {
            delayed.add(request.requestKey);
            return new Promise(() => {});
          }
          if (request.requestKey.startsWith("rematch:tablebase-")) {
            return { cp: 1000, mate: false, pv: ["c5a5"] };
          }
          return { cp: 0, mate: false, pv: [] };
        },
      },
      reviewRunner: {
        async runSlice(input) {
          process.send?.({ event: "slice", gameId: input.gameId, deadlineAt: input.deadlineAt,
            signal: input.signal instanceof AbortSignal });
          if (input.gameId === "rematch:cancel-review") {
            input.signal?.addEventListener("abort", () => process.send?.({ event: "slice-aborted" }), { once: true });
            // Let the registry time out this action before the runner's search budget.
            return runner.runSlice({ ...input, deadlineAt: Date.now() + 10_000 });
          }
          return runner.runSlice(input);
        },
      },
    },
  });
  await registry.startAndWait();
  const http = await startHttpServer(createClient<ChessRegistry>({ endpoint: `http://127.0.0.1:${enginePort}` }),
    { port: 0, ownerToken: "test-owner", maxBodyBytes: 256 });
  process.send?.({ event: "http", url: http.url });
}
process.send?.({ ready: true });
