import { coachResult } from "../domain/coach.ts";
import { validBlitz } from "../puzzles/skill.ts";
import { sendPage, serveDrillWeb } from "../web/serve.ts";
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { searchable } from "../engines/position.ts";
import { Studies, StudyError } from "./studies/index.ts";
import type { Focus } from "../domain/study.ts";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { isTimeControl, newer, validUpdate, version, type TodayState } from "../web/today/record.ts";
import type { Client } from "rivetkit";
import {
  createMountableNemesisGitHandler,
  isNemesisGitRequest,
  type NemesisGitHandlerOptions,
} from "../actors/nemesis/index.ts";
import { MAX_PROGRESS_GAMES, MAX_PROGRESS_WEEKS } from "../progress/query.ts";
import type { ChessRegistry } from "../registry.ts";

import { renderNemesis, renderTimeline } from "./views/launch.ts";
import { kingHistory } from "./king-practice.ts";
import { handleAnalysisRoute } from "./analysis/index.ts";
import { claimVerifier } from "./analysis/claims.ts";
import { analysisEngine } from "./analysis/engine.ts";
import { engineStamp, readCached, sheetOf, storeCached, withBankReview } from "./analysis/game-cache.ts";
import { withoutUnprovenSlips } from "./analysis/lesson-fact.ts";
import { readLineResult } from "../actors/bank/lines.ts";
import { openingAt, openingFamilies, openingFamily } from "./openings.ts";
import { MAX_CLAIMS, tacticClaim, type ClaimCheck, type TacticClaim } from "../domain/tactic-check.ts";

export const DEFAULT_MAX_JSON_BODY_BYTES = 64 * 1024;
export const MAX_LIST_LIMIT = 500;
/** Games come with all their moves and clocks, about 4 kB each, and one answer of an actor holds 1 MB. */
export const MAX_GAMES_LIMIT = 200;
export const MAX_LIST_OFFSET = 100_000;
export const MAX_WORK_SLICES = 20;
export const MAX_WORK_SLICE_SIZE = 25;
export const MAX_GAME_ID_LENGTH = 256;
export const MAX_PROFILE_ID_LENGTH = 128;

const PLAYER_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;

export interface HttpServerOptions {
  readonly studyDir?: string;
  readonly engineReady?: () => Promise<boolean>;
  /** Owner routes wait for this. False when the actors can't be reached for now. */
  readonly whenReady?: () => Promise<boolean>;
  readonly defaultPlayerId?: string;
  readonly host?: string;
  readonly port?: number;
  /** Required bearer token for owner API routes (/status, /api/players/...). */
  readonly ownerToken?: string;
  /**
   * Hand the owner token to same-machine browsers via GET /api/local-session, so local use
   * needs no login. Only for servers that listen on loopback.
   */
  readonly localAutoLogin?: boolean;
  /** Maximum JSON request body size in bytes (default: 64 KiB). */
  readonly maxBodyBytes?: number;
  /** Mount the read-only nemesis Git smart-HTTP handler (default: true). */
  readonly enableNemesisGit?: boolean;
  /** Optional bounds/configuration for the mounted nemesis Git handler. */
  readonly nemesisGit?: Omit<NemesisGitHandlerOptions, "canonicalizePlayerId">;
  /** Engine check for generated Coach tactics (default: local Stockfish with a disk cache). */
  readonly verifyClaims?: (claims: readonly TacticClaim[]) => Promise<ClaimCheck[]>;
}

export interface RunningHttpServer {
  readonly server: Server;
  readonly url: string;
  readonly port: number;
  close(): Promise<void>;
}

class HttpRequestError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "HttpRequestError";
    this.status = status;
  }
}

/**
 * Validate and canonicalize a player key before any actor lookup (P1-9).
 * Returns the canonical lowercase playerId, or null if invalid.
 */
export function canonicalizePlayerId(raw: string): string | null {
  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return null;
  }
  const normalized = decoded.trim().toLowerCase();
  if (!normalized || normalized.includes("..")) return null;
  if (!PLAYER_ID_RE.test(normalized)) return null;
  return normalized;
}

function tokensEqual(provided: string, expected: string): boolean {
  const a = createHash("sha256").update(provided).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

function extractBearerToken(req: IncomingMessage): string | null {
  const header = req.headers.authorization;
  if (typeof header !== "string") return null;
  if (!header.startsWith("Bearer ")) return null;
  const token = header.slice(7).trim();
  return token.length > 0 ? token : null;
}

/** Git sends the key as the password of a Basic login. */
function extractGitToken(req: IncomingMessage): string | null {
  const [, basic] = /^Basic (.+)$/.exec(req.headers.authorization ?? "") ?? [];
  if (!basic) return extractBearerToken(req);
  const login = Buffer.from(basic, "base64").toString("utf8");
  return login.slice(login.indexOf(":") + 1) || null;
}

function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  extraHeaders?: Record<string, string>,
): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
    // Everything here is one person's: no proxy or browser keeps a copy, and no other site can include it.
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "cross-origin-resource-policy": "same-origin",
    ...extraHeaders,
  });
  res.end(payload);
}

async function readBoundedJsonBody(
  req: IncomingMessage,
  maxBytes: number,
): Promise<Record<string, unknown>> {
  const contentLengthHeader = req.headers["content-length"];
  if (typeof contentLengthHeader === "string") {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new HttpRequestError(413, `Request body exceeds limit of ${maxBytes} bytes`);
    }
  }

  const chunks: Buffer[] = [];
  let total = 0;
  // Keep the socket open long enough to reply when a chunk crosses the limit.
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw new HttpRequestError(413, `Request body exceeds limit of ${maxBytes} bytes`);
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks, total).toString("utf8").trim();
  if (!raw) return {};

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new HttpRequestError(400, "Invalid JSON request body");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new HttpRequestError(400, "Request body must be a JSON object");
  }
  return parsed as Record<string, unknown>;
}

function parseBoundedIntParam(
  name: string,
  value: string | null,
  min: number,
  max: number,
): number | undefined {
  if (value === null || value === "") return undefined;
  if (!/^-?\d+$/.test(value.trim())) {
    throw new HttpRequestError(400, `Query parameter "${name}" must be an integer`);
  }
  const n = Number(value.trim());
  if (!Number.isSafeInteger(n) || n < min || n > max) {
    throw new HttpRequestError(400, `Query parameter "${name}" must be between ${min} and ${max}`);
  }
  return n;
}

function parseBoundedBodyInt(
  name: string,
  value: unknown,
  min: number,
  max: number,
): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw new HttpRequestError(400, `Field "${name}" must be an integer between ${min} and ${max}`);
  }
  return value;
}

function parseBoundedString(
  name: string,
  value: unknown,
  maxLength: number,
): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") {
    throw new HttpRequestError(400, `Field "${name}" must be a string`);
  }
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > maxLength) {
    throw new HttpRequestError(
      400,
      `Field "${name}" must be a non-empty string of at most ${maxLength} characters`,
    );
  }
  return trimmed;
}

export function createBankHttpHandler(
  client: Client<ChessRegistry>,
  options: Omit<HttpServerOptions, "host" | "port"> = {},
) {
  const defaultPlayerId = canonicalizePlayerId(options.defaultPlayerId ?? "nebleroni") ?? "nebleroni";
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_JSON_BODY_BYTES;
  const expectedOwnerToken =
    options.ownerToken?.trim() ||
    process.env.CHESS_OWNER_TOKEN?.trim() ||
    process.env.NEMESIS_OWNER_TOKEN?.trim() ||
    null;

  const enableNemesisGit = options.enableNemesisGit ?? true;
  const handleNemesisGit = enableNemesisGit
    ? createMountableNemesisGitHandler(
        (playerId) => client.nemesis.get([playerId]),
        {
          ...options.nemesisGit,
          canonicalizePlayerId: (raw) => canonicalizePlayerId(raw) ?? raw.trim().toLowerCase(),
        },
      )
    : null;

  const dir = options.studyDir ?? process.env.CHESS_STUDY_DIR ?? join(process.env.RIVETKIT_STORAGE_PATH || ".data", "studies");
  let studies: Studies | undefined;
  const store = () => studies ??= new Studies(client, dir);
  const focus = (player: string) => (studies || existsSync(join(dir, "index.sqlite"))) ? store().focus(player)?.focus : undefined;
  const kingScans = new Map<string, ReturnType<typeof kingHistory>>();
  let verifyClaims = options.verifyClaims;
  const verifier = () => verifyClaims ??= claimVerifier({
    analyse: (fen, o) => analysisEngine.analyse(fen, o),
    read: key => readCached<ClaimCheck>(key),
    store: (key, value) => storeCached(key, value),
    stamp: engineStamp,
  });
  const handler = async (req: IncomingMessage, res: ServerResponse, again = false): Promise<void> => {
    const method = req.method ?? "GET";
    try {
      let url: URL;
      try {
        url = new URL(req.url ?? "/", "http://127.0.0.1");
      } catch {
        throw new HttpRequestError(400, "Invalid request URL");
      }
      const path = url.pathname.replace(/\/+$/, "") || "/";
      // Check the embedded engine without creating or waking any player actors.
      if (method === "GET" && path === "/health") {
        const ok = options.engineReady ? await options.engineReady() : true;
        sendJson(res, ok ? 200 : 503, { ok }, { "cache-control": "no-store" });
        return;
      }

      // Read-only Git copy of a Nemesis. The actor checks the key too, but a stranger must not get to wake
      // actors, hold the few places for Git downloads or learn from the answer who plays here.
      if (handleNemesisGit && isNemesisGitRequest(req.url)) {
        const key = extractGitToken(req);
        if (!expectedOwnerToken || !key || !tokensEqual(key, expectedOwnerToken)) {
          res.writeHead(401, { "www-authenticate": 'Basic realm="nemesis"', "content-type": "text/plain", "cache-control": "no-store" }).end("Unauthorized\n");
          return;
        }
        if (await handleNemesisGit(req, res)) return;
      }

      if ((method === "GET" || method === "HEAD") && path === "/favicon.ico") {
        res.writeHead(204).end();
        return;
      }

      if (method === "GET" && path === "/puzzles") {
        res.writeHead(302, { location: "/drills" + url.search });
        res.end();
        return;
      }
      if (method === "GET" && await serveDrillWeb(path === "/today" ? "/" : path, res)) return;

      if (method === "GET" && path === "/api/local-session") {
        if (options.localAutoLogin && expectedOwnerToken && isSameMachineRequest(req)) {
          sendJson(res, 200, { player: defaultPlayerId, token: expectedOwnerToken });
        } else {
          sendJson(res, 404, { error: "Not found" });
        }
        return;
      }

      // A mistyped or old address, opened by a person.
      if (method === "GET" && path !== "/status" && !path.startsWith("/api/") && req.headers.accept?.includes("text/html")) {
        sendPage(res, 404, "There is no page here", "The address may be old or mistyped.");
        return;
      }

      // P1-9: Authenticate ALL owner API routes BEFORE any actor lookup or creation!
      if (!expectedOwnerToken) {
        sendJson(res, 503, { error: "Owner authentication token is not configured" });
        return;
      }
      const providedToken = extractBearerToken(req);
      if (!providedToken || !tokensEqual(providedToken, expectedOwnerToken)) {
        sendJson(
          res,
          401,
          { error: "Unauthorized" },
          { "www-authenticate": 'Bearer realm="chess-rivet"' },
        );
        return;
      }

      // The actors may still be starting, or coming back after the computer slept.
      if (options.whenReady && !await options.whenReady()) {
        throw new HttpRequestError(503, "The server is starting again. Try again in a moment.");
      }

      if (method === "GET" && path === "/status") {
        const rawPlayer = url.searchParams.get("player");
        const playerId = rawPlayer !== null ? canonicalizePlayerId(rawPlayer) : defaultPlayerId;
        if (!playerId) {
          sendJson(res, 400, { error: "Invalid player identifier" });
          return;
        }
        const status = await client.mistakeBank.getOrCreate([playerId]).getStatus();
        sendJson(res, 200, status);
        return;
      }

      // Every named opening. The same for all players, so no actor is needed.
      const openingPath = method === "GET" && /^\/api\/openings(?:\/([a-z0-9-]+))?$/.exec(path);
      if (openingPath) {
        const reply = !openingPath[1] ? openingFamilies() : openingPath[1] === "at" ? await openingAt(url.searchParams.get("moves") ?? "") : openingFamily(openingPath[1]);
        if (!reply) throw new HttpRequestError(openingPath[1] === "at" ? 400 : 404, openingPath[1] === "at" ? "These moves are not legal" : "Unknown opening");
        sendJson(res, 200, reply, { "cache-control": "private, max-age=3600" });
        return;
      }

      // /api/players/:id/...
      const playerMatch = /^\/api\/players\/([^/]+)(?:\/(.*))?$/.exec(path);
      if (!playerMatch) {
        sendJson(res, 404, { error: "Not found", path });
        return;
      }

      const playerId = canonicalizePlayerId(playerMatch[1]!);
      if (!playerId) {
        sendJson(res, 400, { error: "Invalid player identifier" });
        return;
      }
      const rest = playerMatch[2] ?? "";

      if (rest === "today/state" && (method === "GET" || method === "POST")) {
        const update: TodayState | undefined = method === "POST" ? await readBoundedJsonBody(req, maxBodyBytes) : undefined;
        if (update && !validUpdate(update)) throw new HttpRequestError(400, "Invalid session checkpoint");
        // Keep this small read/compare/rename synchronous within the HTTP process.
        // Reads of a new player never create a file or open the study database.
        const file = join(dir, "today-" + playerId + ".json");
        const state: TodayState = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
        if (update) {
          const key = update.book ? "book" : "selection";
          const change = update[key]!;
          if (newer(change, state[key])) {
            Object.assign(state, update);
            mkdirSync(dir, { recursive: true });
            const tmp = file + "." + randomUUID();
            writeFileSync(tmp, JSON.stringify(state), { mode: 0o600 });
            renameSync(tmp, file);
          } else if (version(change) !== version(state[key])) {
            sendJson(res, 409, state, { "cache-control": "no-store" });
            return;
          }
        }
        sendJson(res, 200, state, { "cache-control": "no-store" });
        return;
      }

      if (rest === "studies" || rest.startsWith("studies/")) {
        const input = method === "POST" ? await readBoundedJsonBody(req, maxBodyBytes) : {};
        const result = await store().request(playerId, rest, method, input);
        sendJson(res, 200, result, { "cache-control": "no-store" });
        return;
      }

      if (method === "GET" && rest === "nemesis/events") {
        // Subscribe even before the first review creates a profile.
        const connection = client.nemesis.getOrCreate([playerId]).connect();
        const send = openEventStream(res, () => connection.dispose());
        connection.on("profileUpdated", (update: { commitHash: string; gameId: string }) =>
          send("profileUpdated", update));
        connection.onOpen(() => send("ready", {}));
        connection.onClose(() => res.end());
        connection.onError(() => res.end());
        return;
      }

      if (method === "POST" && rest === "import") {
        await readBoundedJsonBody(req, maxBodyBytes);
        sendJson(res, 202, await client.mistakeBank.getOrCreate([playerId]).startImport(), { "cache-control": "no-store" });
        return;
      }

      if (method === "GET" && rest === "import-progress") {
        sendJson(res, 200, await client.mistakeBank.getOrCreate([playerId]).getImportProgress(), { "cache-control": "no-store" });
        return;
      }

      // A detached HTTP server can still serve the board after Rivet exits.
      // Fail quickly before the actor client starts its connection retries.
      if (rest.startsWith("drills/") && options.engineReady && !await options.engineReady()) {
        throw new HttpRequestError(503, "Puzzle service unavailable. Restart the Chess Rivet server and retry.");
      }

      if (rest === "coach" && (method === "GET" || method === "POST")) {
        const input = method === "POST" ? coachResult(await readBoundedJsonBody(req, maxBodyBytes)) : null;
        // coachResult validates the full generated spot ID, including its PGN hash and ply.
        const lessons = ["rook-lift", "push", "pause", "back-rank", "entry", "tempo", "counter", "block", "race", "clearance"];
        if (method === "POST" && (!input || (!input.id.startsWith("spot:") && !lessons.includes(input.id)))) {
          throw new HttpRequestError(400, "Invalid lesson result");
        }
        const bank = client.mistakeBank.getOrCreate([playerId]);
        sendJson(res, 200, await (input ? bank.coachResults(input) : bank.coachResults()), { "cache-control": "no-store" });
        return;
      }

      // Generated tactics claim material. A short engine check decides whether a miss counts.
      if (method === "POST" && rest === "coach/verify") {
        const body = await readBoundedJsonBody(req, maxBodyBytes) as { claims?: unknown } | null;
        const raw = body && Array.isArray(body.claims) ? body.claims : null;
        if (!raw || !raw.length || raw.length > MAX_CLAIMS) throw new HttpRequestError(400, "Invalid claims");
        const claims = raw.map(tacticClaim);
        if (claims.some(c => !c)) throw new HttpRequestError(400, "Invalid claim");
        sendJson(res, 200, { checks: await verifier()(claims as TacticClaim[]) }, { "cache-control": "no-store" });
        return;
      }

      if (method === "GET" && rest === "king-practice") {
        let scan = kingScans.get(playerId);
        if (!scan) {
          scan = client.mistakeBank.getOrCreate([playerId]).getKingPractice()
            .then(kingHistory).finally(() => kingScans.delete(playerId));
          kingScans.set(playerId, scan);
        }
        sendJson(res, 200, await scan, { "cache-control": "no-store" });
        return;
      }

      if (method === "GET" && rest === "drills/blitz") {
        const round = await client.mistakeBank.getOrCreate([playerId]).nextBlitzRound();
        sendJson(res, 200, round, { "cache-control": "no-store" });
        return;
      }

      if (method === "POST" && rest === "drills/blitz") {
        const body = await readBoundedJsonBody(req, maxBodyBytes);
        if (!validBlitz(body)) throw new HttpRequestError(400, "Invalid Blitz answers");
        sendJson(res, 200, await client.mistakeBank.getOrCreate([playerId]).blitzAnswers(body), { "cache-control": "no-store" });
        return;
      }

      if (method === "POST" && rest === "drills/blitz/check") {
        const { fen, solution, move } = await readBoundedJsonBody(req, maxBodyBytes);
        if (typeof fen !== "string" || fen.length > 128 || typeof solution !== "string" || typeof move !== "string") {
          throw new HttpRequestError(400, "Invalid puzzle");
        }
        try {
          const board = searchable(fen);
          if (!board) throw Error();
          const legal = new Set(board.moves({ verbose: true }).map(m => m.lan));
          if (!legal.has(solution) || !legal.has(move)) throw Error();
        } catch { throw new HttpRequestError(400, "Invalid puzzle move"); }
        const result = await client.mistakeBank.getOrCreate([playerId]).checkBlitzMove({ fen, solution, move });
        sendJson(res, 200, result, { "cache-control": "no-store" });
        return;
      }

      if (method === "GET" && rest === "drills/next") {
        const momentId = parseBoundedString("momentId", url.searchParams.get("momentId"), MAX_GAME_ID_LENGTH + 24);
        const bank = client.mistakeBank.getOrCreate([playerId]);
        const opening = parseBoundedString("opening", url.searchParams.get("opening"), 80), color = url.searchParams.get("color");
        if (opening !== undefined) {
          const queue = await bank.openingDrill({ opening, more: url.searchParams.has("more"), ...((color === "white" || color === "black") && { color }) });
          if (!queue) throw new HttpRequestError(404, "Unknown opening");
          sendJson(res, 200, queue, { "cache-control": "no-store" });
          return;
        }
        const queue = momentId === undefined ? await bank.nextDrill() : await bank.nextDrill({ momentId });
        sendJson(res, 200, queue, { "cache-control": "no-store" });
        return;
      }

      if (method === "POST" && rest === "drills/line") {
        const { fen, move } = await readBoundedJsonBody(req, maxBodyBytes) ?? {};
        try {
          const board = searchable(fen);
          if (typeof fen !== "string" || !board) throw Error();
          if (move !== undefined && !board.moves({ verbose: true }).some(m => m.lan === move)) throw Error();
        } catch { throw new HttpRequestError(400, "Invalid continuation"); }
        const result = await client.mistakeBank.getOrCreate([playerId]).drillLine({ fen, ...(typeof move === "string" && { move }) });
        sendJson(res, 200, result, { "cache-control": "no-store" });
        return;
      }

      if (method === "POST" && (rest === "drills/attempts" || rest === "drills/preview")) {
        const input = await readBoundedJsonBody(req, maxBodyBytes);
        const { assignmentId, attemptId, move, square, hinted, defer, day } = input;
        if (typeof assignmentId !== "string" || !/^[\w-]{1,128}$/.test(assignmentId)) {
          throw new HttpRequestError(400, "Invalid drill submission");
        }
        if ("defer" in input) {
          if (rest === "drills/preview" || defer !== true || typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day)) {
            throw new HttpRequestError(400, "Invalid drill deferral");
          }
          const result = await client.mistakeBank.getOrCreate([playerId]).submitAttempt({ assignmentId, day, defer });
          sendJson(res, 200, result);
          return;
        }

        const step = parseBoundedBodyInt("step", input.step, 0, Number.MAX_SAFE_INTEGER);
        if (typeof attemptId !== "string" || !/^[\w-]{1,128}$/.test(attemptId) ||
          typeof move !== "string" || !/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(move) ||
          (square !== null && (typeof square !== "string" || !/^[a-h][1-8]$/.test(square))) ||
          (hinted !== undefined && typeof hinted !== "boolean")) {
          throw new HttpRequestError(400, "Invalid drill submission");
        }
        if (rest === "drills/preview") {
          if (step !== undefined) throw new HttpRequestError(400, "Invalid preview");
          const result = await client.mistakeBank.getOrCreate([playerId]).previewAttempt({ assignmentId, attemptId, move, square });
          sendJson(res, 200, result, { "cache-control": "no-store" });
          return;
        }
        const result = await client.mistakeBank.getOrCreate([playerId]).submitAttempt({
          assignmentId, attemptId, move, square,
          ...(hinted !== undefined ? { hinted } : {}),
          ...(step !== undefined ? { step } : {}),
        });
        sendJson(res, 200, result);
        return;
      }

      // Validate request parameters BEFORE resolving/creating the actor.
      if (method === "GET" && rest === "status") {
        const bank = client.mistakeBank.getOrCreate([playerId]);
        const status = await bank.getStatus();
        sendJson(res, 200, status);
        return;
      }

      if (method === "GET" && rest === "games") {
        const limit = parseBoundedIntParam("limit", url.searchParams.get("limit"), 1, MAX_GAMES_LIMIT);
        const offset = parseBoundedIntParam(
          "offset",
          url.searchParams.get("offset"),
          0,
          MAX_LIST_OFFSET,
        );
        const bank = client.mistakeBank.getOrCreate([playerId]);
        const result = await bank.listGames({
          ...(limit !== undefined ? { limit } : {}),
          ...(offset !== undefined ? { offset } : {}),
        });
        sendJson(res, 200, result);
        return;
      }

      if (method === "POST" && rest === "poll") {
        // Drain/verify bounded body even if empty so oversize payloads cannot bypass limits.
        await readBoundedJsonBody(req, maxBodyBytes);
        const bank = client.mistakeBank.getOrCreate([playerId]);
        const result = await bank.pollArchives({ force: true });
        sendJson(res, 200, result);
        return;
      }

      if (method === "GET" && rest === "timeline") {
        const gameId = parseBoundedString(
          "gameId",
          url.searchParams.get("gameId") ?? undefined,
          MAX_GAME_ID_LENGTH,
        );
        const limit = parseBoundedIntParam("limit", url.searchParams.get("limit"), 1, MAX_LIST_LIMIT);
        const bank = client.mistakeBank.getOrCreate([playerId]);
        const result = await bank.getTimeline({
          ...(gameId !== undefined ? { gameId } : {}),
          ...(limit !== undefined ? { limit } : {}),
        });
        sendJson(res, 200, { playerId, timeline: result });
        return;
      }

      // Games and the game report read the bank's review here. Both spellings share one
      // handler, which adds the same summary the Review and Analysis routes report.
      const gameReviewMatch = /^games\/(.+)\/review$/.exec(rest);
      if (method === "GET" && (rest === "review" || gameReviewMatch)) {
        let rawGameId = url.searchParams.get("gameId") ?? undefined;
        if (gameReviewMatch) {
          try {
            rawGameId = decodeURIComponent(gameReviewMatch[1]!);
          } catch {
            sendJson(res, 400, { error: "Invalid gameId encoding" });
            return;
          }
        }
        const gameId = parseBoundedString("gameId", rawGameId, MAX_GAME_ID_LENGTH);
        if (!gameId) {
          sendJson(res, 400, { error: gameReviewMatch ? "Invalid gameId" : "Missing gameId query parameter" });
          return;
        }
        const profileId = parseBoundedString(
          "profileId",
          url.searchParams.get("profileId") ?? undefined,
          MAX_PROFILE_ID_LENGTH,
        );
        const bank = client.mistakeBank.getOrCreate([playerId]);
        const review = await bank.getReview({
          gameId,
          includeScan: true,
          ...(profileId !== undefined ? { profileId } : {}),
        });
        if (!review) {
          sendJson(res, 404, { error: "Game not found", gameId });
          return;
        }
        // The scan stays on the server. Its reading of the game goes out as the summary.
        const { scan: _scan, ...body } = review;
        const read = withBankReview(review);
        const sheet = sheetOf(read);
        sendJson(res, 200, { ...withoutUnprovenSlips(body, sheet), summary: sheet?.summary ?? null, bank: read.bankState ?? "missing" });
        return;
      }

      if (method === "POST" && rest === "review") {
        const body = await readBoundedJsonBody(req, maxBodyBytes);
        if (body.gameId === null) throw new HttpRequestError(400, 'Field "gameId" must be a string');
        const gameId = parseBoundedString("gameId", body.gameId, MAX_GAME_ID_LENGTH);
        const maxSlices = parseBoundedBodyInt("maxSlices", body.maxSlices, 1, MAX_WORK_SLICES);
        const sliceSize = parseBoundedBodyInt("sliceSize", body.sliceSize, 1, MAX_WORK_SLICE_SIZE);
        const bank = client.mistakeBank.getOrCreate([playerId]);
        const result = await bank.processWork({
          ...(gameId !== undefined ? { gameId } : {}),
          ...(maxSlices !== undefined ? { maxSlices } : {}),
          ...(sliceSize !== undefined ? { sliceSize } : {}),
        });
        sendJson(res, 200, result);
        return;
      }

      if (method === "GET" && (rest === "views/nemesis" || rest === "views/timeline")) {
        const gameId = parseBoundedString("gameId", url.searchParams.get("gameId"), MAX_GAME_ID_LENGTH);
        const html = rest === "views/nemesis"
          ? await renderNemesis(client, playerId, focus(playerId))
          : await renderTimeline(client, playerId, gameId);
        res.writeHead(200, {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
          "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
          "x-content-type-options": "nosniff",
        });
        res.end(html);
        return;
      }

      if (method === "GET" && rest === "today") {
        // Without a kind the bank takes the one this player plays most.
        const selection = url.searchParams.get("selection") ?? undefined;
        if (selection !== undefined && !isTimeControl(selection)) throw new HttpRequestError(400, "Invalid time control");
        const since = parseBoundedIntParam("since", url.searchParams.get("since"), 0, Number.MAX_SAFE_INTEGER) ?? 0;
        const plan = await client.mistakeBank.getOrCreate([playerId]).getToday({ ...(selection && { selection }), since });
        sendJson(res, 200, plan, { "cache-control": "no-store" });
        return;
      }

      if (method === "GET" && rest === "practice/schedule") {
        const schedule = await client.mistakeBank.getOrCreate([playerId]).practiceSchedule();
        sendJson(res, 200, schedule, { "cache-control": "no-store" });
        return;
      }

      if (rest === "openings/lines" && (method === "GET" || method === "POST")) {
        const result = method === "POST" ? readLineResult(await readBoundedJsonBody(req, maxBodyBytes)) : undefined;
        if (result === null) throw new HttpRequestError(400, "Invalid opening line");
        const bank = client.mistakeBank.getOrCreate([playerId]);
        sendJson(res, 200, await (result ? bank.openingLines(result) : bank.openingLines()), { "cache-control": "no-store" });
        return;
      }

      if (method === "GET" && rest === "openings") {
        const selection = url.searchParams.get("selection");
        if (!isTimeControl(selection)) {
          sendJson(res, 400, { error: "Choose blitz, rapid, bullet or daily games" });
          return;
        }
        sendJson(res, 200, await client.mistakeBank.getOrCreate([playerId]).getOpenings({ selection }), { "cache-control": "no-store" });
        return;
      }

      if (method === "GET" && rest === "progress") {
        const games = parseBoundedIntParam("games", url.searchParams.get("games"), 1, MAX_PROGRESS_GAMES);
        const weeks = parseBoundedIntParam("weeks", url.searchParams.get("weeks"), 1, MAX_PROGRESS_WEEKS);
        const selection = url.searchParams.get("selection");
        if (selection !== null && selection !== "rapid" && selection !== "blitz" && selection !== "daily" &&
          selection !== "bullet" && selection !== "rematch") {
          sendJson(res, 400, { error: "Unknown game selection" });
          return;
        }
        const progress = await client.mistakeBank.getOrCreate([playerId]).getProgress({
          ...(selection && { selection }),
          ...(games !== undefined ? { games } : {}),
          ...(weeks !== undefined ? { weeks } : {}),
        });
        sendJson(res, 200, progress, { "cache-control": "no-store" });
        return;
      }

      if (rest.startsWith("analysis/") && await handleAnalysisRoute({
        client, playerId, method, sub: rest.slice("analysis/".length), url, req, res,
        sendJson: (status, body) => sendJson(res, status, body, { "cache-control": "no-store" }),
        body: () => readBoundedJsonBody(req, maxBodyBytes),
      })) return;
      if (await handleMatchRoute(client, req, res, playerId, rest, maxBodyBytes, rest === "matches" ? focus(playerId) : undefined)) return;
      sendJson(res, 404, { error: "Not found", path });
    } catch (err) {
      if (err instanceof HttpRequestError || err instanceof StudyError) {
        sendJson(res, err.status, { error: err.message },
          err.status === 413 ? { connection: "close" } : undefined);
        return;
      }
      if (err && typeof err === "object" && "code" in err && err.code === "game_not_found") {
        sendJson(res, 404, { error: "Game not found" });
        return;
      }
      // The computer woke up during this read and its answer got lost. Ask once more when the actors are back.
      if (method === "GET" && !again && !res.headersSent && options.whenReady && options.engineReady &&
          !await options.engineReady()) {
        await delay(250); // It may still be exiting.
        if (await options.whenReady()) return handler(req, res, true);
      }
      // Without this line nobody would ever learn why. The name of the player stays out of the log.
      console.error(JSON.stringify({ event: "chess-rivet.request-failed", at: new Date().toISOString(), method,
        route: (req.url ?? "").split("?")[0]!.replace(/^(\/api\/players\/)[^/]+/, "$1:id").replace(/(\/games\/).+(\/review)$/, "$1:game$2").slice(0, 200),
        error: err instanceof Error ? `${err.name}: ${err.message}`.slice(0, 300) : "unknown" }));
      if (res.headersSent) res.destroy();
      else if (!res.destroyed) sendJson(res, 500, { error: "Internal server error" });
    }
  };
  return Object.assign(handler, { close: async () => studies?.close() });
}

const LOOPBACK_ADDRESSES = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
const LOOPBACK_HOSTNAMES = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** What a proxy or tunnel adds. Its requests come from this machine, the people behind it do not. */
const PROXY_HEADERS = ["forwarded", "via", "x-forwarded-for", "x-forwarded-host", "x-forwarded-proto", "x-real-ip"];

/** Loopback socket and a loopback Host header (so a rebound DNS name cannot read the token). */
function isSameMachineRequest(req: IncomingMessage): boolean {
  if (PROXY_HEADERS.some(name => req.headers[name] !== undefined)) return false;
  if (!LOOPBACK_ADDRESSES.has(req.socket.remoteAddress ?? "")) return false;
  let hostname: string;
  try {
    hostname = new URL(`http://${req.headers.host ?? ""}`).hostname;
  } catch {
    return false;
  }
  if (!LOOPBACK_HOSTNAMES.has(hostname)) return false;
  const site = req.headers["sec-fetch-site"];
  return site === undefined || site === "same-origin" || site === "none";
}

export async function startHttpServer(
  client: Client<ChessRegistry>,
  options: HttpServerOptions = {},
): Promise<RunningHttpServer> {
  const host = options.host ?? "127.0.0.1";
  const port = options.port ?? 3001;
  const { host: _host, port: _port, ...handlerOptions } = options;
  const handler = createBankHttpHandler(client, handlerOptions);
  const server = createServer((req, res) => {
    void handler(req, res);
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolve();
    });
  });

  const addr = server.address() as AddressInfo;
  const url = `http://${host}:${addr.port}`;

  return {
    server,
    url,
    port: addr.port,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await handler.close();
    },
  };
}

function openEventStream(res: ServerResponse, dispose: () => Promise<unknown>) {
  res.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-store",
    "x-accel-buffering": "no",
  });
  const send = (event: string, data: unknown) => {
    if (res.destroyed || res.writableEnded) return;
    if (res.writableNeedDrain) {
      res.end();
      return;
    }
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };
  const heartbeat = setInterval(() => {
    if (!res.destroyed && !res.writableEnded && !res.writableNeedDrain) res.write(": heartbeat\n\n");
  }, 15_000);
  res.once("close", () => {
    clearInterval(heartbeat);
    void dispose().catch(() => {});
  });
  return send;
}

async function handleMatchRoute(
  client: Client<ChessRegistry>,
  req: IncomingMessage,
  res: ServerResponse,
  playerId: string,
  path: string,
  maxBodyBytes: number,
  focus?: Focus,
): Promise<boolean> {
  const matchRoute = /^matches\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})(?:\/(moves|resign|events))?$/.exec(path);
  try {
    if (path === "matches" && req.method === "POST") {
      const body = await readBoundedJsonBody(req, maxBodyBytes);
      const ownerColor = body.ownerColor === undefined ? "random" : body.ownerColor;
      if (ownerColor !== "white" && ownerColor !== "black" && ownerColor !== "random") {
        throw new HttpRequestError(400, "Invalid owner color");
      }
      if (body.initialFen === null) throw new HttpRequestError(400, "Invalid initial FEN");
      const initialFen = parseBoundedString("initialFen", body.initialFen, 160);
      const opening = body.opening;
      if (opening !== undefined && (!Array.isArray(opening) || !opening.length || opening.length > 40 ||
        opening.some(move => typeof move !== "string" || !/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(move)))) throw new HttpRequestError(400, "Invalid opening");
      if (initialFen !== undefined && !searchable(initialFen)) throw new HttpRequestError(400, "Invalid initial FEN");
      const state = await client.match.getOrCreate([randomUUID()]).start({
        playerId, ownerColor, ...(focus && { focus }), ...(initialFen !== undefined ? { initialFen } : {}), ...(opening !== undefined ? { opening: opening as string[] } : {}),
      });
      sendJson(res, 201, state);
      return true;
    }
    if (!matchRoute) return false;
    const [, matchId, action] = matchRoute;
    const lookup = { matchId: matchId!, playerId };
    if (req.method === "POST" && action === "moves") {
      const body = await readBoundedJsonBody(req, maxBodyBytes);
      const ply = parseBoundedBodyInt("ply", body.ply, 0, Number.MAX_SAFE_INTEGER);
      const uci = parseBoundedString("uci", body.uci, 5);
      const clientMoveId = parseBoundedString("clientMoveId", body.clientMoveId, 128);
      if (ply === undefined || !uci || !clientMoveId) throw new HttpRequestError(400, "Missing move fields");
      if (!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(uci)) throw new HttpRequestError(400, "Invalid UCI move");
      const match = client.match.get([lookup.matchId]);
      sendJson(res, 200, await match.move({ ...lookup, ply, uci, clientMoveId }));
      return true;
    }
    if (req.method === "POST" && action === "resign") {
      await readBoundedJsonBody(req, maxBodyBytes);
      const match = client.match.get([lookup.matchId]);
      sendJson(res, 200, await match.resign(lookup));
      return true;
    }
    if (req.method !== "GET" || (action && action !== "events")) return false;
    const match = client.match.get([lookup.matchId]);
    if (!action) {
      sendJson(res, 200, await match.get(lookup));
      return true;
    }
    const initial = await match.get(lookup);
    if (res.destroyed) return true;
    const connection = match.connect();
    const send = openEventStream(res, () => connection.dispose());
    connection.on("state", (state: import("../domain/types.ts").MatchState) => send("state", state));
    connection.on("movePlayed", (state: import("../domain/types.ts").MatchState) => send("movePlayed", state));
    connection.on("finished", (state: import("../domain/types.ts").MatchState) => send("finished", state));
    connection.onOpen(() => {
      void match.get(lookup).then((state) => send("state", state), () => res.end());
    });
    connection.onClose(() => res.end());
    connection.onError(() => res.end());
    send("state", initial);
    return true;
  } catch (err) {
    const code = err && typeof err === "object" && "code" in err ? err.code : undefined;
    const missingActor = code === "not_found" && err && typeof err === "object" &&
      "group" in err && err.group === "actor";
    const status = code === "match_not_found" || missingActor ? 404
      : code === "move_conflict" ? 409
      : code === "invalid_move" || code === "invalid_match" ? 400 : undefined;
    if (status) throw new HttpRequestError(status, err instanceof Error ? err.message : "Match request failed");
    throw err;
  }
}
