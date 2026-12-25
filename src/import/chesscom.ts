import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { canonicalExternalId, hashPgn, makeGameId } from "../domain/game-identity.ts";
import type { Color, GameOutcome, ImportedGame, TimeClass } from "../domain/types.ts";

export interface ChessComPlayer {
  readonly username: string;
  readonly rating: number;
  readonly result: string;
}

export interface ChessComRawGame {
  readonly url: string;
  readonly pgn?: string;
  readonly end_time: number;
  readonly time_control: string;
  readonly time_class?: string;
  readonly rated?: boolean;
  readonly eco?: string;
  readonly rules: string;
  readonly white: ChessComPlayer;
  readonly black: ChessComPlayer;
}

export interface MonthValidator {
  readonly etag: string | null;
  readonly lastModified: string | null;
  readonly failures: number;
  readonly nextPollAt?: number;
}

export interface IndexRetryState {
  readonly failures: number;
  readonly nextPollAt: number;
  readonly lastError: string | null;
}

export interface MonthPollResult {
  readonly month: string;
  readonly archiveUrl: string;
  readonly status: "ok" | "not_modified" | "rate_limited" | "error" | "backed_off";
  readonly etag: string | null;
  readonly lastModified: string | null;
  readonly retryAfterMs: number | null;
  readonly error: string | null;
  readonly games: ReadonlyArray<ImportedGame>;
  /** Games that are not here, by kind: the rules of a variant, "unplayed" or "unreadable". Only for a month just read. */
  readonly leftOut?: Readonly<Record<string, number>>;
}

export interface ChessComPollResult {
  readonly account: string;
  readonly rateLimited: boolean;
  readonly retryAfterMs: number | null;
  readonly indexError: string | null;
  readonly indexStatus?: "ok" | "rate_limited" | "error" | "backed_off";
  readonly indexBackedOff?: boolean;
  readonly cancelled?: boolean;
  readonly archiveMonths?: number;
  /** True while an archive month still needs its first successful fetch. */
  readonly backfillPending?: boolean;
  readonly backfillRetryAt?: number;
  readonly months: ReadonlyArray<MonthPollResult>;
}

export interface ChessComPollOptions {
  readonly indexState?: IndexRetryState;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly ignoreBackoff?: boolean;
}

export interface ChessComImporterOptions {
  readonly fetch?: typeof globalThis.fetch;
  readonly now?: () => number;
  readonly random?: () => number;
  readonly monthsToFetch?: number;
  readonly baseUrl?: string;
  readonly defaultTimeoutMs?: number;
  readonly requestIntervalMs?: number;
  /** Share the cooldown file across restarts. Injected fetches default to memory only. */
  readonly cooldownPath?: string;
}

/** Chess.com asks for an address to write to before it blocks somebody. Whoever runs a public server gives theirs. */
export const userAgent = (contact = process.env.CHESSCOM_CONTACT) =>
  "chess-rivet/0.1" + (contact && /^[\x21-\x7e]{1,200}$/.test(contact) ? ` (+${contact})` : "");
export const CHESSCOM_USER_AGENT = userAgent();
const DEFAULT_BASE_URL = "https://api.chess.com/pub";
const BACKFILL_MONTHS_PER_POLL = 5;
const DEFAULT_REQUEST_INTERVAL_MS = 350;
const DEFAULT_BACKOFF_BASE_MS = 15_000;
const DEFAULT_BACKOFF_MAX_MS = 30 * 60_000;

const DRAWS = new Set([
  "agreed",
  "stalemate",
  "repetition",
  "insufficient",
  "50move",
  "timevsinsufficient",
]);

const TIME_CLASSES = new Set<TimeClass>(["rapid", "blitz", "bullet", "daily"]);
const isTimeClass = (s: string | undefined): s is TimeClass =>
  s !== undefined && TIME_CLASSES.has(s as TimeClass);

/** Chess.com drops apostrophes from its opening slugs; put back the common ones. */
const APOSTROPHES: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bQueens\b/g, "Queen's"],
  [/\bKings\b/g, "King's"],
  [/\bBirds\b/g, "Bird's"],
  [/\bAlekhines\b/g, "Alekhine's"],
  [/\bPhilidors\b/g, "Philidor's"],
  [/\bPetrovs\b/g, "Petrov's"],
  [/\bVan t\b/g, "Van't"],
];

/**
 * The opening's name from Chess.com's opening URL (its ECO name), without the moves Chess.com
 * appends to it: "Pirc-Defense-Classical-Variation-4...Bg7-5.Bc4" is "Pirc Defense Classical Variation".
 */
export function openingName(url: string | undefined): string {
  const slug = url ? /\/openings\/([^?#"]+)/.exec(url)?.[1] : undefined;
  if (!slug) return "Unknown opening";
  const name = decodeURIComponent(slug)
    .replace(/(?:-|\.\.\.)?\d+\.(?:\.\.)?[^-]*.*$/, "")
    .replace(/-with-(\d)-([a-hNBRQKO])/, " with $1.$2")
    .replace(/-/g, " ")
    .trim();
  if (name === "" || /^undefined$/i.test(name)) return "Unknown opening";
  return APOSTROPHES.reduce((n, [re, to]) => n.replace(re, to), name);
}

/** Extract "YYYY-MM" from a Chess.com archive URL like .../games/2026/11. */
export function archiveMonthFromUrl(url: string): string {
  const m = /\/games\/(\d{4})\/(\d{2})\/?$/.exec(url);
  if (m) return `${m[1]}-${m[2]}`;
  return url;
}

/** Parse a Retry-After header (delay-seconds or HTTP-date) into milliseconds. */
export function parseRetryAfterMs(header: string | null, nowMs: number): number | null {
  if (!header) return null;
  const trimmed = header.trim();
  if (/^\d+$/.test(trimmed)) {
    const milliseconds = Number(trimmed) * 1_000;
    return Number.isSafeInteger(milliseconds) ? milliseconds : null;
  }
  const dateMs = Date.parse(trimmed);
  if (!Number.isNaN(dateMs)) {
    return Math.max(0, dateMs - nowMs);
  }
  return null;
}

/** Jittered exponential backoff honoring Retry-After when present. */
export function computeBackoffMs(
  failures: number,
  retryAfterMs: number | null,
  options?: { baseMs?: number; maxMs?: number; random?: () => number },
): number {
  const baseMs = options?.baseMs ?? DEFAULT_BACKOFF_BASE_MS;
  const maxMs = options?.maxMs ?? DEFAULT_BACKOFF_MAX_MS;
  const rand = options?.random ?? Math.random;
  const exp = Math.min(maxMs, baseMs * Math.pow(2, Math.max(0, failures - 1)));
  // +/-20% jitter so retries don't synchronize
  const jittered = Math.round(exp * (0.8 + 0.4 * rand()));
  const bounded = Math.min(maxMs, Math.max(1_000, jittered));
  if (retryAfterMs !== null) {
    return Math.max(retryAfterMs, bounded);
  }
  return bounded;
}

/**
 * Why a game cannot come in: the name of its rules when it is not normal chess, "unplayed" when nobody made a move
 * (it would count as a game without a mistake), "unreadable" when the moves, the players or the date are missing.
 * Null for a game that can. A normal game from a set-up position can.
 */
export function whyLeftOut(username: string, g: ChessComRawGame): string | null {
  const rules = String(g?.rules ?? "").toLowerCase();
  const variant = /\[Variant "([^"]*)"\]/i.exec(g?.pgn ?? "")?.[1]?.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (rules && rules !== "chess") return rules;
  if (variant && variant !== "standard" && variant !== "chess") return variant;
  const names = [g?.white?.username, g?.black?.username].map(name => name?.toLowerCase());
  if (!rules || !g.pgn || !g.url || !Number.isFinite(g.end_time) || !names.every(Boolean) || !names.includes(username.toLowerCase())) return "unreadable";
  return /^\s*\d+\.+\s*\S*[a-hO]/m.test(g.pgn.replace(/^\s*\[.*\]\s*$/gm, "")) ? null : "unplayed";
}

/** 0 says "not known" everywhere: the bank has no empty rating. */
const ratingOf = (player: ChessComPlayer) => Number.isFinite(player.rating) && player.rating > 0 ? player.rating : 0;

/** Convert a Chess.com archive game object into our canonical ImportedGame. */
export function parseChessComGame(username: string, g: ChessComRawGame): ImportedGame | null {
  if (whyLeftOut(username, g) || !g.pgn) return null;

  const lower = username.toLowerCase();
  const isWhite = g.white.username.toLowerCase() === lower;
  const color: Color = isWhite ? "white" : "black";
  const me = isWhite ? g.white : g.black;
  const opp = isWhite ? g.black : g.white;
  const result: GameOutcome =
    me.result === "win" ? "win" : DRAWS.has(me.result) ? "draw" : "loss";
  const termination = (result === "win" ? opp.result : me.result) ?? "unknown";
  const ecoUrl = g.eco ?? /\[ECOUrl "([^"]+)"\]/.exec(g.pgn)?.[1];
  const externalId = canonicalExternalId("chesscom", g.url);
  const gameId = makeGameId("chesscom", g.url);
  const pgnHash = hashPgn(g.pgn);

  return {
    gameId,
    provider: "chesscom",
    externalId,
    pgnHash,
    pgn: g.pgn,
    playedAt: g.end_time,
    color,
    result,
    termination,
    rated: g.rated ?? true,
    timeControl: g.time_control ?? "-",
    timeClass: isTimeClass(g.time_class) ? g.time_class : null,
    myRating: ratingOf(me),
    opponentRating: ratingOf(opp),
    opponent: opp.username,
    opening: openingName(ecoUrl),
    url: g.url,
  };
}

export interface ChessComImporter {
  poll(
    account: string,
    validators: ReadonlyMap<string, MonthValidator>,
    options?: ChessComPollOptions,
  ): Promise<ChessComPollResult>;
}

async function readCooldown(path: string): Promise<number> {
  try {
    const until = Number(await readFile(path, "utf8"));
    if (!Number.isSafeInteger(until) || until < 0) throw new Error("Invalid Chess.com cooldown deadline");
    return until;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw error;
  }
}

async function saveCooldown(path: string, until: number): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temp = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, String(until), { mode: 0o600, flag: "wx" });
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true });
  }
}

export function createChessComImporter(opts: ChessComImporterOptions = {}): ChessComImporter {
  const fetchFn = opts.fetch ?? globalThis.fetch;
  const now = opts.now ?? Date.now;
  const random = opts.random ?? Math.random;
  const monthsToFetch = opts.monthsToFetch ?? 2;
  const baseUrl = (opts.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
  const defaultTimeoutMs = opts.defaultTimeoutMs ?? 25_000;
  const cooldownPath = opts.cooldownPath === undefined
    ? opts.fetch ? undefined : resolve(process.env.RIVETKIT_STORAGE_PATH || ".data",
      join("chesscom", `${createHash("sha256").update(baseUrl).digest("hex")}.cooldown`))
    : resolve(opts.cooldownPath);

  const requestIntervalMs = opts.requestIntervalMs ?? (opts.fetch ? 0 : DEFAULT_REQUEST_INTERVAL_MS);
  let nextRequestAt = 0;
  let cooldownUntil = 0;
  let cooldownLoaded = !cooldownPath;
  let polling = false;
  async function request(url: string, headers: Record<string, string>, signal: AbortSignal) {
    await delay(Math.max(0, nextRequestAt - now()), undefined, { signal });
    nextRequestAt = now() + requestIntervalMs;
    return fetchFn(url, { headers, signal });
  }

  async function pollArchives(
    account: string,
    validators: ReadonlyMap<string, MonthValidator>,
    pollOpts: ChessComPollOptions = {},
  ): Promise<ChessComPollResult> {
    const key = account.trim().toLowerCase();
    const indexUrl = `${baseUrl}/player/${encodeURIComponent(key)}/games/archives`;
    const baseHeaders: Record<string, string> = {
      "User-Agent": CHESSCOM_USER_AGENT,
      Accept: "application/json",
    };

    // Enforce persisted index retry/backoff state BEFORE issuing any HTTP request.
    const indexState = pollOpts.indexState;
    if (
      !pollOpts.ignoreBackoff &&
      indexState &&
      indexState.failures > 0 &&
      indexState.nextPollAt > now()
    ) {
      return {
        account: key,
        rateLimited: false,
        retryAfterMs: Math.max(0, indexState.nextPollAt - now()),
        indexError: indexState.lastError,
        indexStatus: "backed_off",
        indexBackedOff: true,
        months: [],
      };
    }

    // One shared cancellation/deadline budget across the index fetch and all month fetches.
    const timeoutMs = pollOpts.timeoutMs ?? defaultTimeoutMs;
    const budgetController = new AbortController();
    const parentSignal = pollOpts.signal;
    const onParentAbort = () => {
      budgetController.abort(parentSignal?.reason ?? new Error("Poll cancelled"));
    };
    if (parentSignal?.aborted) {
      budgetController.abort(parentSignal.reason ?? new Error("Poll cancelled"));
    } else if (parentSignal) {
      parentSignal.addEventListener("abort", onParentAbort, { once: true });
    }
    const budgetTimer =
      timeoutMs > 0 && Number.isFinite(timeoutMs)
        ? setTimeout(() => {
            budgetController.abort(new Error(`Chess.com poll exceeded budget (${timeoutMs}ms)`));
          }, timeoutMs)
        : null;
    if (budgetTimer && typeof budgetTimer.unref === "function") {
      budgetTimer.unref();
    }

    try {
      if (budgetController.signal.aborted) {
        return {
          account: key,
          rateLimited: false,
          retryAfterMs: null,
          indexError: "Poll cancelled before index fetch",
          indexStatus: "error",
          cancelled: true,
          months: [],
        };
      }

      let archives: string[];
      try {
        const indexRes = await request(indexUrl, baseHeaders, budgetController.signal);
        if (indexRes.status === 429) {
          const retryAfterMs = parseRetryAfterMs(indexRes.headers.get("retry-after"), now());
          return {
            account: key,
            rateLimited: true,
            retryAfterMs,
            indexError: `429 Too Many Requests for ${indexUrl}`,
            indexStatus: "rate_limited",
            months: [],
          };
        }
        if (!indexRes.ok) {
          const retryAfterMs = parseRetryAfterMs(indexRes.headers.get("retry-after"), now());
          return {
            account: key,
            rateLimited: false,
            retryAfterMs,
            indexError: `${indexRes.status} ${indexRes.statusText} for ${indexUrl}`,
            indexStatus: "error",
            months: [],
          };
        }
        const body = (await indexRes.json()) as { archives?: unknown };
        if (!Array.isArray(body.archives) || !body.archives.every((url) => typeof url === "string")) {
          throw new Error("Invalid Chess.com archive index");
        }
        archives = body.archives;
      } catch (err) {
        return {
          account: key,
          rateLimited: false,
          retryAfterMs: null,
          indexError: err instanceof Error ? err.message : String(err),
          indexStatus: "error",
          ...(budgetController.signal.aborted ? { cancelled: true } : {}),
          months: [],
        };
      }

      const newest = [...new Set(archives)].sort((a, b) =>
        archiveMonthFromUrl(b).localeCompare(archiveMonthFromUrl(a)));
      const recent = newest.slice(0, monthsToFetch);
      const history = newest.slice(monthsToFetch);
      const unfinished = history.filter((url) => validators.get(archiveMonthFromUrl(url))?.failures !== 0);
      // The first pass commits the newest window before older months start.
      const firstPass = recent.some((url) => !validators.has(archiveMonthFromUrl(url)));
      const pollTime = now();
      const targets = firstPass || unfinished.length === 0
        ? recent
        : [
            ...recent.filter((url) => (validators.get(archiveMonthFromUrl(url))?.nextPollAt ?? 0) <= pollTime),
            ...unfinished.filter((url) => pollOpts.ignoreBackoff ||
              (validators.get(archiveMonthFromUrl(url))?.nextPollAt ?? 0) <= pollTime
            ).slice(0, BACKFILL_MONTHS_PER_POLL),
          ];
      const months: MonthPollResult[] = [];
      let rateLimited = false;
      let maxRetryAfterMs: number | null = null;
      let cancelled = false;

      // Poll serially per Chess.com PubAPI guidance, sharing one cancellation budget.
      for (const archiveUrl of targets) {
        if (budgetController.signal.aborted) {
          cancelled = true;
          break;
        }

        const month = archiveMonthFromUrl(archiveUrl);
        const prev = validators.get(month);

        // Enforce persisted per-month retry/backoff state before issuing an HTTP request.
        if (
          !pollOpts.ignoreBackoff &&
          prev &&
          prev.failures > 0 &&
          prev.nextPollAt !== undefined &&
          prev.nextPollAt > now()
        ) {
          months.push({
            month,
            archiveUrl,
            status: "backed_off",
            etag: prev.etag,
            lastModified: prev.lastModified,
            retryAfterMs: Math.max(0, prev.nextPollAt - now()),
            error: null,
            games: [],
          });
          continue;
        }

        const reqHeaders: Record<string, string> = { ...baseHeaders };
        if (prev?.etag) reqHeaders["If-None-Match"] = prev.etag;
        if (prev?.lastModified) reqHeaders["If-Modified-Since"] = prev.lastModified;

        try {
          const res = await request(archiveUrl, reqHeaders, budgetController.signal);
          const etag = res.headers.get("etag") ?? prev?.etag ?? null;
          const lastModified = res.headers.get("last-modified") ?? prev?.lastModified ?? null;

          if (res.status === 304) {
            months.push({
              month,
              archiveUrl,
              status: "not_modified",
              etag,
              lastModified,
              retryAfterMs: null,
              error: null,
              games: [],
            });
            continue;
          }

          if (res.status === 429) {
            const retryAfterMs = parseRetryAfterMs(res.headers.get("retry-after"), now());
            rateLimited = true;
            if (retryAfterMs !== null) {
              maxRetryAfterMs =
                maxRetryAfterMs === null ? retryAfterMs : Math.max(maxRetryAfterMs, retryAfterMs);
            }
            months.push({
              month,
              archiveUrl,
              status: "rate_limited",
              etag: prev?.etag ?? null,
              lastModified: prev?.lastModified ?? null,
              retryAfterMs,
              error: `429 Too Many Requests for ${archiveUrl}`,
              games: [],
            });
            // Stop hammering the origin once rate-limited.
            break;
          }

          if (!res.ok) {
            const retryAfterMs = parseRetryAfterMs(res.headers.get("retry-after"), now());
            months.push({
              month,
              archiveUrl,
              status: "error",
              etag: prev?.etag ?? null,
              lastModified: prev?.lastModified ?? null,
              retryAfterMs,
              error: `${res.status} ${res.statusText} for ${archiveUrl}`,
              games: [],
            });
            continue;
          }

          const data = (await res.json()) as { games?: ReadonlyArray<ChessComRawGame> };
          const rawGames = Array.isArray(data.games) ? data.games : [];
          const parsed: ImportedGame[] = [];
          const leftOut: Record<string, number> = {};
          for (const raw of rawGames) {
            // One game nobody can read must not keep the rest of the month away.
            const why = whyLeftOut(key, raw), game = why ? null : parseChessComGame(key, raw);
            if (game) parsed.push(game);
            else leftOut[why ?? "unreadable"] = (leftOut[why ?? "unreadable"] ?? 0) + 1;
          }
          parsed.sort((a, b) => b.playedAt - a.playedAt);

          months.push({
            month,
            archiveUrl,
            status: "ok",
            etag,
            lastModified,
            retryAfterMs: null,
            error: null,
            games: parsed,
            leftOut,
          });
        } catch (err) {
          if (budgetController.signal.aborted) {
            cancelled = true;
            break;
          }
          months.push({
            month,
            archiveUrl,
            status: "error",
            etag: prev?.etag ?? null,
            lastModified: prev?.lastModified ?? null,
            retryAfterMs: null,
            error: err instanceof Error ? err.message : String(err),
            games: [],
          });
        }
      }

      const byMonth = new Map(months.map((month) => [month.month, month]));
      const remaining = newest
        .map(archiveMonthFromUrl)
        .filter((month) => {
          const result = byMonth.get(month);
          if (result?.status === "ok" || result?.status === "not_modified") return false;
          return validators.get(month)?.failures !== 0;
        });
      const backfillRetryAt = remaining.reduce((earliest, month) => {
        const result = byMonth.get(month);
        const previous = validators.get(month);
        const failed = result?.status === "error" || result?.status === "rate_limited";
        const due = failed
          ? now() + computeBackoffMs((previous?.failures ?? 0) + 1, result.retryAfterMs, { random })
          : (previous?.nextPollAt ?? 0);
        return Math.min(earliest, due);
      }, Infinity);

      return {
        account: key,
        archiveMonths: newest.length,
        backfillPending: remaining.length > 0,
        ...(remaining.length > 0 ? { backfillRetryAt } : {}),
        rateLimited,
        retryAfterMs: maxRetryAfterMs,
        indexError: null,
        indexStatus: "ok",
        ...(cancelled ? { cancelled: true } : {}),
        months,
      };
    } finally {
      if (budgetTimer !== null) clearTimeout(budgetTimer);
      parentSignal?.removeEventListener("abort", onParentAbort);
    }
  }

  return {
    async poll(account, validators, options) {
      // Share a single PubAPI request stream across player actors. Busy players
      // retain their durable schedule and retry shortly without burning a failure.
      const backedOff = (): ChessComPollResult => ({
        account: account.trim().toLowerCase(),
        rateLimited: false,
        retryAfterMs: Math.max(1_000, cooldownUntil - now()),
        indexError: null,
        indexStatus: "backed_off",
        indexBackedOff: true,
        months: [],
      });
      if (polling || now() < cooldownUntil) return backedOff();
      polling = true;
      try {
        if (!cooldownLoaded && cooldownPath) {
          cooldownUntil = await readCooldown(cooldownPath);
          cooldownLoaded = true;
        }
        if (now() < cooldownUntil) return backedOff();
        const result = await pollArchives(account, validators, options);
        if (result.rateLimited) {
          cooldownUntil = Math.ceil(now() + computeBackoffMs(1, result.retryAfterMs, { random }));
          if (cooldownPath) await saveCooldown(cooldownPath, cooldownUntil);
        }
        return result;
      } finally {
        polling = false;
      }
    },
  };
}
