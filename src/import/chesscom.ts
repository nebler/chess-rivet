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
}

export interface ChessComPollResult {
  readonly account: string;
  readonly rateLimited: boolean;
  readonly retryAfterMs: number | null;
  readonly indexError: string | null;
  readonly indexStatus?: "ok" | "rate_limited" | "error" | "backed_off";
  readonly indexBackedOff?: boolean;
  readonly cancelled?: boolean;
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
}

export const CHESSCOM_USER_AGENT = "chess-rivet/0.1";
const DEFAULT_BASE_URL = "https://api.chess.com/pub";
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
    return Math.max(0, Number(trimmed) * 1000);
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
    return Math.min(maxMs, Math.max(retryAfterMs, bounded));
  }
  return bounded;
}

/** Convert a Chess.com archive game object into our canonical ImportedGame. */
export function parseChessComGame(username: string, g: ChessComRawGame): ImportedGame | null {
  if (g.rules !== "chess" || !g.pgn) return null;

  const lower = username.toLowerCase();
  const isWhite = g.white.username.toLowerCase() === lower;
  const color: Color = isWhite ? "white" : "black";
  const me = isWhite ? g.white : g.black;
  const opp = isWhite ? g.black : g.white;
  const result: GameOutcome =
    me.result === "win" ? "win" : DRAWS.has(me.result) ? "draw" : "loss";
  const termination = result === "win" ? opp.result : me.result;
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
    timeControl: g.time_control,
    timeClass: isTimeClass(g.time_class) ? g.time_class : null,
    myRating: me.rating,
    opponentRating: opp.rating,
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

export function createChessComImporter(opts: ChessComImporterOptions = {}): ChessComImporter {
  const fetchFn = opts.fetch ?? globalThis.fetch;
  const now = opts.now ?? Date.now;
  const monthsToFetch = opts.monthsToFetch ?? 2;
  const baseUrl = (opts.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
  const defaultTimeoutMs = opts.defaultTimeoutMs ?? 25_000;

  async function poll(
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
        const indexRes = await fetchFn(indexUrl, {
          headers: baseHeaders,
          signal: budgetController.signal,
        });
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
        archives = Array.isArray(body.archives)
          ? body.archives.filter((u): u is string => typeof u === "string")
          : [];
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

      const targets = archives.slice(-monthsToFetch);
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
          const res = await fetchFn(archiveUrl, {
            headers: reqHeaders,
            signal: budgetController.signal,
          });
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
          for (const raw of rawGames) {
            const game = parseChessComGame(key, raw);
            if (game) parsed.push(game);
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

      return {
        account: key,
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

  return { poll };
}
