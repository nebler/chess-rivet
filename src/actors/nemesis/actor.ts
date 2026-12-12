import { createHash, timingSafeEqual } from "node:crypto";
import {
  Admission,
  BusyError,
  type Limits,
  Repository,
  type Sql,
  worstCase,
} from "grove-store";
import { type Access, gitHttp } from "grove-git";
import { actor, UserError } from "rivetkit";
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

export interface NemesisAfterGroveCommitInfo {
  readonly playerId: string;
  readonly gameId: string;
  readonly profileVersion: string;
  readonly pgnHash: string;
  readonly commitHash: string;
  readonly outcome: NemesisApplicationOutcome;
}

export interface NemesisActorOptions {
  /** Fallback owner token when none is stored in the actor's settings table. */
  readonly ownerToken?: string;
  /**
   * Internal service token (e.g. shared between mistakeBank and nemesis).
   * Falls back to process.env.NEMESIS_INTERNAL_TOKEN if unset.
   */
  readonly internalToken?: string;
  /** Optional sleep timeout override (ms), useful in tests. */
  readonly sleepTimeout?: number;
  /** Maximum concurrent git pack fetches admitted across this actor factory (default: 2). */
  readonly maxConcurrentPacks?: number;
  /** Optional shared grove Admission controller (overrides maxConcurrentPacks). */
  readonly admission?: Admission;
  /** Optional grove Repository limits (defaults to DEFAULT_NEMESIS_LIMITS). */
  readonly limits?: Limits;
  /**
   * Optional test hook invoked immediately after repo.commit() succeeds and BEFORE
   * SQLite `applied` is inserted, to test durable receipt crash recovery.
   */
  readonly onAfterGroveCommit?: (
    info: NemesisAfterGroveCommitInfo,
  ) => void | Promise<void>;
}

export type NemesisSetOwnerTokenAuth =
  | string
  | {
      readonly currentToken?: string;
      readonly ownerToken?: string;
      readonly internalToken?: string;
      readonly authToken?: string;
    };

export type NemesisApplicationOutcome = "applied" | "skipped_revision";

export interface NemesisRevisionReceipt {
  readonly version: 1;
  readonly receiptKey: string;
  readonly gameId: string;
  readonly profileVersion: string;
  readonly pgnHash: string;
  readonly outcome: NemesisApplicationOutcome;
  readonly priorPgnHash: string | null;
  readonly momentCount: number;
}

export interface NemesisGameMarker {
  readonly version: 1;
  readonly gameId: string;
  readonly profileVersion: string;
  readonly initialPgnHash: string;
  readonly skippedRevisions: ReadonlyArray<string>;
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
const LOG_PAGE_SIZE = 100;

export const DEFAULT_PGN_HASH = "unspecified";

export const DEFAULT_NEMESIS_LIMITS: Limits = {
  maxPushBytes: 4 * 1024 * 1024,
  maxObjects: 2_000,
  maxFileBytes: 2 * 1024 * 1024,
  maxRefBytes: 64 * 1024,
  maxPushInflatedBytes: 16 * 1024 * 1024,
};

export function createNemesisAdmission(
  maxConcurrentPacks = 2,
  limits: Limits = DEFAULT_NEMESIS_LIMITS,
): Admission {
  const slots = Math.max(1, Math.floor(maxConcurrentPacks));
  const fetchBytes = worstCase("fetch", limits);
  return new Admission(slots * fetchBytes, {
    requestWaitMs: 2_000,
    fetchBodyMs: 10_000,
  });
}

export function normalizePgnHash(pgnHash?: string): string {
  const trimmed = pgnHash?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : DEFAULT_PGN_HASH;
}

export function receiptKeyFor(
  gameId: string,
  profileVersion: string,
  pgnHash: string,
): string {
  return createHash("sha256")
    .update(JSON.stringify([gameId, profileVersion, pgnHash]))
    .digest("hex");
}

export function revisionReceiptPathFor(
  gameId: string,
  profileVersion: string,
  pgnHash: string,
): string {
  return `receipts/revisions/${receiptKeyFor(gameId, profileVersion, pgnHash)}.json`;
}

export function gameMarkerPathFor(
  gameId: string,
  profileVersion: string,
): string {
  const digest = createHash("sha256")
    .update(JSON.stringify([gameId, profileVersion]))
    .digest("hex");
  return `receipts/games/${digest}.json`;
}

function asGroveSql(raw: RawAccess): Sql {
  return raw as unknown as Sql;
}

export async function migrateNemesisTables(raw: RawAccess): Promise<void> {
  const columns = await raw.execute<{ name: string }>("PRAGMA table_info(applied)");

  if (columns.length === 0) {
    await raw.execute(`
      CREATE TABLE IF NOT EXISTS applied (
        gameId TEXT NOT NULL,
        profileVersion TEXT NOT NULL,
        pgnHash TEXT NOT NULL,
        commitHash TEXT NOT NULL,
        outcome TEXT NOT NULL DEFAULT 'applied',
        appliedAt INTEGER NOT NULL,
        PRIMARY KEY (gameId, profileVersion, pgnHash)
      )
    `);
  } else if (!columns.some((col) => col.name === "pgnHash")) {
    // Upgrade legacy v1 schema (PK (gameId, profileVersion)) -> v2 (PK (gameId, profileVersion, pgnHash)).
    await raw.execute(`
      CREATE TABLE IF NOT EXISTS applied_v2 (
        gameId TEXT NOT NULL,
        profileVersion TEXT NOT NULL,
        pgnHash TEXT NOT NULL,
        commitHash TEXT NOT NULL,
        outcome TEXT NOT NULL DEFAULT 'applied',
        appliedAt INTEGER NOT NULL,
        PRIMARY KEY (gameId, profileVersion, pgnHash)
      )
    `);
    await raw.execute(
      `INSERT OR IGNORE INTO applied_v2 (gameId, profileVersion, pgnHash, commitHash, outcome, appliedAt)
       SELECT gameId, profileVersion, ?, commitHash, 'applied', appliedAt FROM applied`,
      DEFAULT_PGN_HASH,
    );
    await raw.execute("DROP TABLE applied");
    await raw.execute("ALTER TABLE applied_v2 RENAME TO applied");
  } else if (!columns.some((col) => col.name === "outcome")) {
    await raw.execute(
      "ALTER TABLE applied ADD COLUMN outcome TEXT NOT NULL DEFAULT 'applied'",
    );
  }

  await raw.execute(`
    CREATE TABLE IF NOT EXISTS applied_games (
      gameId TEXT PRIMARY KEY NOT NULL,
      profileVersion TEXT NOT NULL,
      pgnHash TEXT NOT NULL,
      commitHash TEXT NOT NULL
    )
  `);

  await raw.execute(`
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    )
  `);
}

function repoOf(
  c: { db: RawAccess; vars: NemesisVars },
  limits: Limits,
  admission: Admission,
): Repository {
  if (!c.vars.repo) {
    c.vars.repo = new Repository(asGroveSql(c.db), { limits, admission });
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

function formatJson(value: unknown): string {
  return JSON.stringify(value, null, 2) + "\n";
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

function readInternalToken(fallback?: string): string | null {
  if (fallback && fallback.length > 0) return fallback;
  const envToken = process.env.NEMESIS_INTERNAL_TOKEN;
  return envToken && envToken.length > 0 ? envToken : null;
}

function collectCandidateTokens(
  connParams: unknown,
  explicitTokens: ReadonlyArray<string | undefined>,
): string[] {
  const candidates: string[] = [];
  for (const tok of explicitTokens) {
    if (typeof tok === "string" && tok.trim().length > 0) {
      candidates.push(tok.trim());
    }
  }
  if (connParams && typeof connParams === "object") {
    const p = connParams as Record<string, unknown>;
    for (const key of ["internalToken", "ownerToken", "authToken", "token"]) {
      const val = p[key];
      if (typeof val === "string" && val.trim().length > 0) {
        candidates.push(val.trim());
      }
    }
  }
  return candidates;
}

async function authorizePrivilegedAction(
  c: { db: RawAccess; conn?: { params?: unknown } | undefined },
  options: NemesisActorOptions,
  explicitTokens: ReadonlyArray<string | undefined>,
  actionName: string,
): Promise<void> {
  const expectedOwner = await readOwnerToken(c.db, options.ownerToken);
  const expectedInternal = readInternalToken(options.internalToken);

  if (expectedOwner === null && expectedInternal === null) {
    throw new UserError(
      `Unauthorized: ${actionName} requires an ownerToken or internalToken to be configured`,
      { code: "unauthorized" },
    );
  }

  const candidates = collectCandidateTokens(c.conn?.params, explicitTokens);
  for (const candidate of candidates) {
    if (expectedInternal !== null && tokensEqual(candidate, expectedInternal)) {
      return;
    }
    if (expectedOwner !== null && tokensEqual(candidate, expectedOwner)) {
      return;
    }
  }

  throw new UserError(
    `Unauthorized: ${actionName} requires a valid owner or internal token`,
    { code: "unauthorized" },
  );
}

type GameReceipt = {
  readonly gameId: string;
  readonly profileVersion: string;
  readonly pgnHash: string;
};

export function gameReceiptPathFor(gameId: string, legacy = false): string {
  const digest = createHash("sha256").update(gameId).digest("hex");
  const directory = legacy ? "receipts/by-game" : `receipts/by-game-v2/${digest[0]}/${digest[1]}`;
  return `${directory}/${digest}.json`;
}

async function* gameHistory(repo: Repository, ref: string) {
  for (let offset = 0; ; offset += LOG_PAGE_SIZE) {
    const page = await repo.log(ref, { limit: LOG_PAGE_SIZE, offset });
    yield* page;
    if (page.length < LOG_PAGE_SIZE) return;
  }
}

async function recordGameReceipt(db: RawAccess, receipt: GameReceipt, commitHash: string) {
  await db.execute(
    `INSERT OR IGNORE INTO applied_games (gameId, profileVersion, pgnHash, commitHash)
     VALUES (?, ?, ?, ?)`,
    receipt.gameId, receipt.profileVersion, receipt.pgnHash, commitHash,
  );
}

export async function backfillGameReceipts(db: RawAccess, repo: Repository, tip: string | null) {
  const setting = "game_receipts_backfilled";
  const [complete] = await db.execute("SELECT 1 FROM settings WHERE key = ?", setting);
  if (complete) return;

  const legacy = await db.execute<GameReceipt & { commitHash: string }>(
    `SELECT gameId, profileVersion, pgnHash, commitHash FROM applied
     WHERE outcome = 'applied' ORDER BY appliedAt ASC, rowid ASC`,
  );
  const legacyByCommit = new Map(legacy.map((receipt) => [receipt.commitHash, receipt]));
  const oldest = new Map<string, GameReceipt & { commitHash: string }>();

  // Grove history includes commits made before their SQLite receipt was recorded.
  // The log is newest first, so an older publication replaces a newer duplicate.
  if (tip !== null) {
    for await (const entry of gameHistory(repo, tip)) {
      const lines = entry.message.trimEnd().split("\n");
      const trailer = (name: string) => lines.findLast((line) => line.startsWith(`${name}: `))
        ?.slice(name.length + 2);
      if (trailer("Nemesis-Outcome") === "skipped_revision") continue;
      const gameId = trailer("Nemesis-Game");
      const profileVersion = trailer("Nemesis-Profile");
      const receipt = gameId && profileVersion
        ? { gameId, profileVersion, pgnHash: trailer("Nemesis-Pgn-Hash") ?? DEFAULT_PGN_HASH, commitHash: entry.oid }
        : legacyByCommit.get(entry.oid);
      if (receipt) oldest.set(receipt.gameId, receipt);
    }
  }

  await db.transaction(async (tx) => {
    for (const receipt of oldest.values()) await recordGameReceipt(tx, receipt, receipt.commitHash);
    for (const receipt of legacy) {
      if (!oldest.has(receipt.gameId)) await recordGameReceipt(tx, receipt, receipt.commitHash);
    }
    await tx.execute("INSERT OR IGNORE INTO settings (key, value) VALUES (?, '1')", setting);
  });
}

async function findGameReceiptCommit(repo: Repository, tip: string, receipt: GameReceipt) {
  const key = receiptKeyFor(receipt.gameId, receipt.profileVersion, receipt.pgnHash);
  for await (const entry of gameHistory(repo, tip)) {
    if (entry.message.includes(`\nNemesis-Receipt: ${key}\n`)) return entry.oid;
  }
  throw new Error(`Missing grove commit for game receipt ${receipt.gameId}`);
}

async function readJsonFromRepo<T>(
  repo: Repository,
  ref: string,
  path: string,
): Promise<T | null> {
  const raw = decodeUtf8(await repo.read(ref, path));
  if (raw === null) return null;
  return JSON.parse(raw) as T;
}

export function createNemesisActor(options: NemesisActorOptions = {}) {
  const limits = options.limits ?? DEFAULT_NEMESIS_LIMITS;
  const admission =
    options.admission ??
    createNemesisAdmission(options.maxConcurrentPacks ?? 2, limits);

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
    // Follow grove's lifecycle: Repository.migrate() in onMigrate, Repository.init() in onCreate.
    db: db({
      onMigrate: async (d) => {
        await new Repository(asGroveSql(d)).migrate();
        await migrateNemesisTables(d);
      },
    }),
    onCreate: async (c, input?: NemesisCreateInput) => {
      await new Repository(asGroveSql(c.db)).init({
        defaultBranch: DEFAULT_BRANCH,
        readOnly: false,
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
      const repo = repoOf(c, limits, admission);
      const expected = await readOwnerToken(c.db, options.ownerToken);
      const provided = extractToken(req);
      const access =
        expected !== null && provided !== null && tokensEqual(provided, expected)
          ? READ_ONLY_ACCESS
          : NO_ACCESS;
      try {
        const { response } = await gitHttp(repo, req, access);
        return response;
      } catch (error) {
        if (error instanceof BusyError) {
          return new Response(`${error.message}\n`, {
            status: 503,
            headers: {
              "content-type": "text/plain",
              "retry-after": "1",
            },
          });
        }
        throw error;
      }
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
          await authorizePrivilegedAction(
            c,
            options,
            [gameMeta?.authToken],
            "applyGame",
          );

          const pgnHash = normalizePgnHash(gameMeta?.pgnHash);
          const repo = repoOf(c, limits, admission);
          const tip = await repo.resolve(DEFAULT_BRANCH);
          await backfillGameReceipts(c.db, repo, tip);

          const [existing] = await c.db.execute<{ commitHash: string }>(
            "SELECT commitHash FROM applied_games WHERE gameId = ?", gameId,
          );
          if (existing) return { commitHash: existing.commitHash, alreadyApplied: true };

          const path = gameReceiptPathFor(gameId);
          if (tip !== null) {
            const receipt = await readJsonFromRepo<GameReceipt>(repo, tip, path) ??
              await readJsonFromRepo<GameReceipt>(repo, tip, gameReceiptPathFor(gameId, true));
            if (receipt) {
              const commitHash = await findGameReceiptCommit(repo, tip, receipt);
              await recordGameReceipt(c.db, receipt, commitHash);
              return { commitHash, alreadyApplied: true };
            }
          }

          const playerId = c.key[0] ?? "unknown";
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

          const update = computeNemesisUpdate({
            playerId,
            gameId,
            profileVersion,
            pgnHash,
            momentSummaries,
            gameMeta,
            current,
            durableGameReceipts: true,
          });

          const receipt = { gameId, profileVersion, pgnHash };
          const receiptKey = receiptKeyFor(gameId, profileVersion, pgnHash);
          const message = `${update.message}Nemesis-Receipt: ${receiptKey}\nNemesis-Outcome: applied\n`;

          const committed = await repo.commit({
            branch: DEFAULT_BRANCH,
            expect: tip,
            message,
            changes: {
              ...update.files,
              [path]: formatJson(receipt),
            },
            author: { name: "nemesis", email: "nemesis@chess-rivet.local" },
          });

          if (options.onAfterGroveCommit) {
            await options.onAfterGroveCommit({
              playerId,
              gameId,
              profileVersion,
              pgnHash,
              commitHash: committed.commit,
              outcome: "applied",
            });
          }

          await recordGameReceipt(c.db, receipt, committed.commit);
          c.broadcast("profileUpdated", { commitHash: committed.commit, gameId });
          return { commitHash: committed.commit, alreadyApplied: false };
        }),

      getStorageStats: async (c, token: string) => {
        await authorizePrivilegedAction(c, options, [token], "getStorageStats");
        const [row] = await c.db.execute(`
          SELECT page_count * page_size AS bytes,
                 (SELECT COUNT(*) FROM objects) AS objects,
                 (SELECT COALESCE(SUM(length(z)), 0) FROM objects) AS objectBytes
          FROM pragma_page_count(), pragma_page_size()
        `);
        return { sqliteBytes: Number(row?.bytes), objects: Number(row?.objects), objectBytes: Number(row?.objectBytes) };
      },

      log: async (
        c,
        opts?: number | { ref?: string; limit?: number; offset?: number },
      ): Promise<NemesisCommitInfo[]> => {
        const repo = repoOf(c, limits, admission);
        if (typeof opts === "number") {
          return repo.log(DEFAULT_BRANCH, { limit: opts });
        }
        const logOpts: { limit?: number; offset?: number } = {};
        if (opts?.limit !== undefined) logOpts.limit = opts.limit;
        if (opts?.offset !== undefined) logOpts.offset = opts.offset;
        return repo.log(opts?.ref ?? DEFAULT_BRANCH, logOpts);
      },

      diff: async (c, from: string, to: string): Promise<NemesisDiffEntry[]> => {
        return repoOf(c, limits, admission).diff(from, to);
      },

      readFile: async (
        c,
        path: string,
        ref?: string,
      ): Promise<string | null> => {
        const bytes = await repoOf(c, limits, admission).read(
          ref ?? DEFAULT_BRANCH,
          path,
        );
        return decodeUtf8(bytes);
      },

      setOwnerToken: async (
        c,
        token: string,
        auth?: NemesisSetOwnerTokenAuth,
      ): Promise<void> => {
        const explicitTokens =
          typeof auth === "string"
            ? [auth]
            : [
                auth?.internalToken,
                auth?.currentToken,
                auth?.ownerToken,
                auth?.authToken,
              ];
        await authorizePrivilegedAction(
          c,
          options,
          explicitTokens,
          "setOwnerToken",
        );

        if (!token || token.trim().length === 0) {
          throw new UserError("ownerToken must be non-empty", {
            code: "invalid_argument",
          });
        }
        await c.db.execute(
          "INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)",
          OWNER_TOKEN_SETTING_KEY,
          token.trim(),
        );
      },

      getApplied: async (
        c,
        gameId: string,
        profileVersion: string,
        pgnHash?: string,
      ): Promise<string | null> => {
        if (pgnHash !== undefined) {
          const rows = await c.db.execute<{ commitHash: string }>(
            "SELECT commitHash FROM applied_games WHERE gameId = ? AND profileVersion = ? AND pgnHash = ?",
            gameId,
            profileVersion,
            normalizePgnHash(pgnHash),
          );
          return rows[0]?.commitHash ?? null;
        }
        const rows = await c.db.execute<{ commitHash: string }>(
          "SELECT commitHash FROM applied_games WHERE gameId = ? AND profileVersion = ?",
          gameId,
          profileVersion,
        );
        return rows[0]?.commitHash ?? null;
      },
    },
  });
}

export const nemesis = createNemesisActor();
