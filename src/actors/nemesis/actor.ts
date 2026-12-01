import { createHash, timingSafeEqual } from "node:crypto";
import { type Access, Repository, type Sql, gitHttp } from "grove-store";
import { actor } from "rivetkit";
import { type RawAccess, db } from "rivetkit/db";
import type {
  ApplyGameMeta,
  ApplyGameResult,
  MomentSummary,
  NemesisCommitInfo,
  NemesisDiffEntry,
} from "../../domain/types.ts";
import { type CurrentNemesisFiles, computeNemesisUpdate } from "./update.ts";

export interface NemesisCreateInput {
  readonly ownerToken?: string;
}

export interface NemesisActorOptions {
  /** Fallback owner token when none is stored in the actor's settings table. */
  readonly ownerToken?: string;
  /** Optional sleep timeout override (ms), useful in tests. */
  readonly sleepTimeout?: number;
}

interface NemesisVars {
  repo: Repository | null;
  writeQueue: Promise<void>;
}

const DEFAULT_BRANCH = "main";
const NEMESIS_ACTION_TIMEOUT_MS = 60_000;
const OWNER_TOKEN_SETTING_KEY = "ownerToken";
const NO_ACCESS: Access = { read: false, write: false };
const READ_ONLY_ACCESS: Access = { read: true, write: false };

function asGroveSql(raw: RawAccess): Sql {
  return raw as unknown as Sql;
}

async function migrateNemesisTables(raw: RawAccess): Promise<void> {
  await raw.execute(`
    CREATE TABLE IF NOT EXISTS applied (
      gameId TEXT NOT NULL,
      profileVersion TEXT NOT NULL,
      commitHash TEXT NOT NULL,
      appliedAt INTEGER NOT NULL,
      PRIMARY KEY (gameId, profileVersion)
    )
  `);
  await raw.execute(`
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    )
  `);
}

function repoOf(c: { db: RawAccess; vars: NemesisVars }): Repository {
  if (!c.vars.repo) {
    c.vars.repo = new Repository(asGroveSql(c.db));
  }
  return c.vars.repo;
}

function serializeWrite<T>(
  c: { vars: NemesisVars },
  fn: () => Promise<T>,
): Promise<T> {
  const next = c.vars.writeQueue.then(fn, fn);
  c.vars.writeQueue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

function decodeUtf8(bytes: Uint8Array | null): string | null {
  return bytes === null ? null : Buffer.from(bytes).toString("utf8");
}

function extractToken(req: Request): string | null {
  const header =
    req.headers.get("x-grove-authorization") ??
    req.headers.get("authorization") ??
    "";

  if (header.startsWith("Bearer ")) {
    return header.slice(7).trim() || null;
  }

  if (header.startsWith("Basic ")) {
    const decoded = Buffer.from(header.slice(6), "base64").toString("utf8");
    const sep = decoded.indexOf(":");
    if (sep < 0) return null;
    const password = decoded.slice(sep + 1);
    return password.length > 0 ? password : null;
  }

  return null;
}

function tokensEqual(provided: string, expected: string): boolean {
  const a = createHash("sha256").update(provided).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

async function readOwnerToken(
  raw: RawAccess,
  fallback?: string,
): Promise<string | null> {
  const rows = await raw.execute<{ value: string }>(
    "SELECT value FROM settings WHERE key = ?",
    OWNER_TOKEN_SETTING_KEY,
  );
  const stored = rows[0]?.value;
  if (stored && stored.length > 0) return stored;
  if (fallback && fallback.length > 0) return fallback;
  const envToken = process.env.NEMESIS_OWNER_TOKEN;
  return envToken && envToken.length > 0 ? envToken : null;
}

function matchesGameTrailers(
  message: string,
  gameId: string,
  profileVersion: string,
): boolean {
  return (
    message.includes(`\nNemesis-Game: ${gameId}\n`) &&
    message.includes(`\nNemesis-Profile: ${profileVersion}\n`)
  );
}

export function createNemesisActor(options: NemesisActorOptions = {}) {
  return actor({
    options: {
      actionTimeout: NEMESIS_ACTION_TIMEOUT_MS,
      ...(options.sleepTimeout !== undefined
        ? { sleepTimeout: options.sleepTimeout }
        : {}),
    },
    createVars: (): NemesisVars => ({
      repo: null,
      writeQueue: Promise.resolve(),
    }),
    db: db({
      onMigrate: async (d) => {
        await new Repository(asGroveSql(d)).init({
          defaultBranch: DEFAULT_BRANCH,
        });
        await migrateNemesisTables(d);
      },
    }),
    onCreate: async (c, input?: NemesisCreateInput) => {
      await new Repository(asGroveSql(c.db)).init({
        defaultBranch: DEFAULT_BRANCH,
      });
      if (input?.ownerToken) {
        await c.db.execute(
          "INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)",
          OWNER_TOKEN_SETTING_KEY,
          input.ownerToken,
        );
      }
    },
    onRequest: async (c, req: Request): Promise<Response> => {
      const repo = repoOf(c);
      const expected = await readOwnerToken(c.db, options.ownerToken);
      const provided = extractToken(req);
      const access =
        expected !== null && provided !== null && tokensEqual(provided, expected)
          ? READ_ONLY_ACCESS
          : NO_ACCESS;
      const { response } = await gitHttp(repo, req, access);
      return response;
    },
    actions: {
      applyGame: (
        c,
        gameId: string,
        profileVersion: string,
        momentSummaries: ReadonlyArray<MomentSummary>,
        gameMeta?: ApplyGameMeta,
      ): Promise<ApplyGameResult> =>
        serializeWrite(c, async () => {
          const existing = await c.db.execute<{ commitHash: string }>(
            "SELECT commitHash FROM applied WHERE gameId = ? AND profileVersion = ?",
            gameId,
            profileVersion,
          );
          if (existing[0]) {
            return {
              commitHash: existing[0].commitHash,
              alreadyApplied: true,
            };
          }

          const repo = repoOf(c);

          // Recover cleanly if a previous process crashed between grove commit and applied insert.
          const recentCommits = await repo.log(DEFAULT_BRANCH, { limit: 16 });
          const recovered = recentCommits.find((entry) =>
            matchesGameTrailers(entry.message, gameId, profileVersion),
          );
          if (recovered) {
            await c.db.execute(
              "INSERT OR IGNORE INTO applied (gameId, profileVersion, commitHash, appliedAt) VALUES (?, ?, ?, ?)",
              gameId,
              profileVersion,
              recovered.oid,
              Date.now(),
            );
            return {
              commitHash: recovered.oid,
              alreadyApplied: true,
            };
          }

          const tip = await repo.resolve(DEFAULT_BRANCH);
          const current: CurrentNemesisFiles =
            tip === null
              ? {
                  "weaknesses.json": null,
                  "openings.json": null,
                  "style.json": null,
                  "README.md": null,
                }
              : {
                  "weaknesses.json": decodeUtf8(
                    await repo.read(tip, "weaknesses.json"),
                  ),
                  "openings.json": decodeUtf8(
                    await repo.read(tip, "openings.json"),
                  ),
                  "style.json": decodeUtf8(await repo.read(tip, "style.json")),
                  "README.md": decodeUtf8(await repo.read(tip, "README.md")),
                };

          const playerId = c.key[0] ?? "unknown";
          const update = computeNemesisUpdate({
            playerId,
            gameId,
            profileVersion,
            momentSummaries,
            gameMeta,
            current,
          });

          const committed = await repo.commit({
            branch: DEFAULT_BRANCH,
            expect: tip,
            message: update.message,
            changes: { ...update.files },
            author: { name: "nemesis", email: "nemesis@chess-rivet.local" },
          });

          await c.db.execute(
            "INSERT OR IGNORE INTO applied (gameId, profileVersion, commitHash, appliedAt) VALUES (?, ?, ?, ?)",
            gameId,
            profileVersion,
            committed.commit,
            Date.now(),
          );

          return {
            commitHash: committed.commit,
            alreadyApplied: false,
          };
        }),

      log: async (
        c,
        opts?: number | { ref?: string; limit?: number; offset?: number },
      ): Promise<NemesisCommitInfo[]> => {
        const repo = repoOf(c);
        if (typeof opts === "number") {
          return repo.log(DEFAULT_BRANCH, { limit: opts });
        }
        const logOpts: { limit?: number; offset?: number } = {};
        if (opts?.limit !== undefined) logOpts.limit = opts.limit;
        if (opts?.offset !== undefined) logOpts.offset = opts.offset;
        return repo.log(opts?.ref ?? DEFAULT_BRANCH, logOpts);
      },

      diff: async (c, from: string, to: string): Promise<NemesisDiffEntry[]> => {
        return repoOf(c).diff(from, to);
      },

      readFile: async (
        c,
        path: string,
        ref?: string,
      ): Promise<string | null> => {
        const bytes = await repoOf(c).read(ref ?? DEFAULT_BRANCH, path);
        return decodeUtf8(bytes);
      },

      setOwnerToken: async (c, token: string): Promise<void> => {
        if (!token || token.trim().length === 0) {
          throw new Error("ownerToken must be non-empty");
        }
        await c.db.execute(
          "INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)",
          OWNER_TOKEN_SETTING_KEY,
          token,
        );
      },

      getApplied: async (
        c,
        gameId: string,
        profileVersion: string,
      ): Promise<string | null> => {
        const rows = await c.db.execute<{ commitHash: string }>(
          "SELECT commitHash FROM applied WHERE gameId = ? AND profileVersion = ?",
          gameId,
          profileVersion,
        );
        return rows[0]?.commitHash ?? null;
      },
    },
  });
}

export const nemesis = createNemesisActor();
