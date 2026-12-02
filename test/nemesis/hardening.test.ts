import { DatabaseSync } from "node:sqlite";
import { Repository, type Sql } from "grove-store";
import { backfillGameReceipts, revisionReceiptPathFor } from "../../src/actors/nemesis/actor.ts";
import type { RawAccess } from "rivetkit/db";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_PGN_HASH,
  createMountableNemesisGitHandler,
  migrateNemesisTables,
  startNemesisGitServer,
  type NemesisFetchHandle,
} from "../../src/actors/nemesis/index.ts";

function createSqliteRawAccess(): RawAccess {
  const db = new DatabaseSync(":memory:");
  let txDepth = 0;

  const execute: RawAccess["execute"] = async <
    TRow extends Record<string, unknown> = Record<string, unknown>,
  >(
    query: string,
    ...args: unknown[]
  ): Promise<TRow[]> => {
    const stmt = db.prepare(query);
    const trimmed = query.trimStart().toUpperCase();
    if (trimmed.startsWith("SELECT") || trimmed.startsWith("PRAGMA")) {
      return stmt.all(...(args as any[])) as TRow[];
    }
    stmt.run(...(args as any[]));
    return [];
  };

  const access: RawAccess = {
    execute,
    async transaction<T>(cb: (tx: RawAccess) => Promise<T> | T): Promise<T> {
      const isOuter = txDepth === 0;
      txDepth++;
      if (isOuter) db.exec("BEGIN IMMEDIATE");
      try {
        const result = await cb(access);
        if (isOuter) db.exec("COMMIT");
        return result;
      } catch (err) {
        if (isOuter) db.exec("ROLLBACK");
        throw err;
      } finally {
        txDepth--;
      }
    },
    async close() {
      db.close();
    },
  };

  return access;
}

describe("P1-9 (nemesis git HTTP bounds) & P2 (grove lifecycle / schema upgrade)", () => {
  it("P1-9: enforces request size cap, response size cap, concurrent pack cap, and playerId canonicalization", async () => {
    const seenPlayers: string[] = [];
    let releaseSlowPack!: () => void;
    const slowPackGate = new Promise<void>((resolve) => {
      releaseSlowPack = resolve;
    });
    let startedSlowPack!: () => void;
    const slowPackStarted = new Promise<void>((resolve) => {
      startedSlowPack = resolve;
    });

    const server = await startNemesisGitServer(
      (playerId): NemesisFetchHandle => {
        seenPlayers.push(playerId);
        return {
          async fetch(input: string): Promise<Response> {
            if (playerId === "oversized-resp") {
              const chunk = new Uint8Array(600);
              return new Response(
                new ReadableStream({
                  start(controller) {
                    controller.enqueue(chunk);
                    controller.enqueue(chunk);
                    controller.close();
                  },
                }),
                { status: 200, headers: { "content-type": "application/x-git-upload-pack-result" } },
              );
            }
            if (playerId === "slow-pack" && input.startsWith("/git-upload-pack")) {
              startedSlowPack();
              await slowPackGate;
              return new Response("ok", { status: 200 });
            }
            return new Response("refs-ok", { status: 200 });
          },
        };
      },
      {
        maxRequestBytes: 256,
        maxResponseBytes: 512,
        maxConcurrentPacks: 1,
        canonicalizePlayerId: (raw) => raw.trim().toLowerCase(),
      },
    );

    try {
      // 1. Canonicalizes playerId before resolving actor
      const infoRes = await fetch(
        `${server.url}/nemesis/Nebleroni.git/info/refs?service=git-upload-pack`,
      );
      expect(infoRes.status).toBe(200);
      expect(seenPlayers.at(-1)).toBe("nebleroni");

      // 2. Oversized request body -> 413 Payload Too Large
      const bigReqRes = await fetch(
        `${server.url}/nemesis/nebleroni.git/git-upload-pack`,
        {
          method: "POST",
          body: "x".repeat(1024),
        },
      );
      expect(bigReqRes.status).toBe(413);

      // 3. Oversized streaming response -> 413 Payload Too Large (or stream abort)
      const bigRespRes = await fetch(
        `${server.url}/nemesis/oversized-resp.git/git-upload-pack`,
        {
          method: "POST",
          body: "want",
        },
      );
      expect(bigRespRes.status).toBe(413);

      // 4. Concurrent pack operations beyond maxConcurrentPacks=1 -> 503 with Retry-After
      const firstPack = fetch(`${server.url}/nemesis/slow-pack.git/git-upload-pack`, {
        method: "POST",
        body: "want",
      });
      await slowPackStarted;

      const secondPack = await fetch(
        `${server.url}/nemesis/other.git/git-upload-pack`,
        {
          method: "POST",
          body: "want",
        },
      );
      expect(secondPack.status).toBe(503);
      expect(secondPack.headers.get("retry-after")).toBe("1");

      releaseSlowPack();
      const firstResp = await firstPack;
      expect(firstResp.status).toBe(200);
    } finally {
      await server.close();
    }
  });

  it("P1-9: mountable git handler returns false for non-git paths", async () => {
    const handler = createMountableNemesisGitHandler(() => ({
      fetch: async () => new Response("ok"),
    }));
    const fakeReq = { url: "/api/players/nebleroni/games", method: "GET" } as any;
    const fakeRes = {} as any;
    expect(await handler(fakeReq, fakeRes)).toBe(false);
  });

  it("backfills the original publication from grove history when revision receipts lack SQLite rows", async () => {
    const raw = createSqliteRawAccess();
    try {
      const repo = new Repository(raw as unknown as Sql);
      await repo.migrate();
      await repo.init({ defaultBranch: "main" });
      await migrateNemesisTables(raw);
      const gameId = "game-legacy-receipt";
      let tip: string | null = null;
      const commits: string[] = [];
      for (const [profileVersion, pgnHash, outcome] of [
        ["v1", "original", "applied"],
        ["v1", "revised", "skipped_revision"],
        ["v2", "revised", "applied"],
      ] as const) {
        const commit = await repo.commit({
          branch: "main", expect: tip,
          message: `legacy game\n\nNemesis-Game: ${gameId}\nNemesis-Profile: ${profileVersion}\n` +
            `Nemesis-Pgn-Hash: ${pgnHash}\nNemesis-Outcome: ${outcome}\n`,
          changes: { [revisionReceiptPathFor(gameId, profileVersion, pgnHash)]: JSON.stringify({ outcome }) },
          author: { name: "nemesis", email: "nemesis@chess-rivet.local" },
        });
        tip = commit.commit;
        commits.push(tip);
      }

      await backfillGameReceipts(raw, repo, tip);
      await backfillGameReceipts(raw, repo, tip);
      expect(await raw.execute("SELECT * FROM applied_games")).toEqual([
        { gameId, profileVersion: "v1", pgnHash: "original", commitHash: commits[0] },
      ]);
      expect(await repo.resolve("main")).toBe(commits[2]);
    } finally {
      await raw.close();
    }
  });

  it("P2: reopens a populated grove repo after v1->v2 schema migration without re-initializing", async () => {
    const raw = createSqliteRawAccess();
    const sql = raw as unknown as Sql;

    // 1. Seed a populated grove repo + legacy v1 `applied` schema (no pgnHash/outcome columns).
    const repoV1 = new Repository(sql);
    await repoV1.migrate();
    await repoV1.init({ defaultBranch: "main", readOnly: false });

    const c1 = await repoV1.commit({
      branch: "main",
      expect: null,
      message: "legacy game-legacy-1 (v1)\n",
      changes: {
        "weaknesses.json": JSON.stringify({ gamesAnalyzed: 1 }) + "\n",
      },
      author: { name: "nemesis", email: "nemesis@chess-rivet.local" },
    });

    await raw.execute(`
      CREATE TABLE applied (
        gameId TEXT NOT NULL,
        profileVersion TEXT NOT NULL,
        commitHash TEXT NOT NULL,
        appliedAt INTEGER NOT NULL,
        PRIMARY KEY (gameId, profileVersion)
      )
    `);
    await raw.execute(
      `INSERT INTO applied (gameId, profileVersion, commitHash, appliedAt)
       VALUES (?, ?, ?, ?)`,
      "game-legacy-1",
      "v1",
      c1.commit,
      1_700_000_000_000,
    );

    // 2. Reopen via onMigrate lifecycle (Repository.migrate() + migrateNemesisTables; NO init()).
    const repoV2 = new Repository(sql);
    await repoV2.migrate();
    await migrateNemesisTables(raw);
    // Migration must also be idempotent when run again on restart.
    await repoV2.migrate();
    await migrateNemesisTables(raw);

    // Existing commit and file survive intact.
    const tip = await repoV2.resolve("main");
    expect(tip).toBe(c1.commit);
    const weaknesses = Buffer.from((await repoV2.read("main", "weaknesses.json"))!).toString("utf8");
    expect(JSON.parse(weaknesses)).toEqual({ gamesAnalyzed: 1 });

    // Legacy applied row was upgraded with pgnHash + outcome columns intact.
    const rows = await raw.execute<{
      gameId: string;
      profileVersion: string;
      pgnHash: string;
      commitHash: string;
      outcome: string;
    }>("SELECT gameId, profileVersion, pgnHash, commitHash, outcome FROM applied");
    expect(rows).toEqual([
      {
        gameId: "game-legacy-1",
        profileVersion: "v1",
        pgnHash: DEFAULT_PGN_HASH,
        commitHash: c1.commit,
        outcome: "applied",
      },
    ]);

    // Subsequent commits on the reopened repo succeed cleanly.
    const c2 = await repoV2.commit({
      branch: "main",
      expect: c1.commit,
      message: "post-migration game-2 (v1)\n",
      changes: {
        "weaknesses.json": JSON.stringify({ gamesAnalyzed: 2 }) + "\n",
      },
      author: { name: "nemesis", email: "nemesis@chess-rivet.local" },
    });
    expect((await repoV2.log("main", { limit: 10 })).map((e) => e.oid)).toEqual([
      c2.commit,
      c1.commit,
    ]);

    await raw.close();
  });
});
