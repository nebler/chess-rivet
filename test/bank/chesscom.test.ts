import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  archiveMonthFromUrl,
  CHESSCOM_USER_AGENT,
  computeBackoffMs,
  createChessComImporter,
  openingName,
  parseChessComGame,
  parseRetryAfterMs,
  type ChessComRawGame,
  type MonthValidator,
} from "../../src/import/chesscom.ts";

const SAMPLE_PGN = `[Event "Live Chess"]
[Site "Chess.com"]
[White "nebleroni"]
[Black "opponent1"]
[Result "1-0"]
[ECOUrl "https://www.chess.com/openings/Queens-Gambit-Declined-3.Nc3-Nf6"]

1. d4 d5 2. c4 e6 3. Nc3 Nf6 1-0`;

const SAMPLE_RAW: ChessComRawGame = {
  url: "https://www.chess.com/game/live/100001",
  pgn: SAMPLE_PGN,
  end_time: 1732900000,
  time_control: "600",
  time_class: "rapid",
  rated: true,
  rules: "chess",
  white: { username: "nebleroni", rating: 1450, result: "win" },
  black: { username: "opponent1", rating: 1440, result: "resigned" },
};

describe("chesscom importer", () => {
  it("parses opening names with apostrophes and strips move suffix", () => {
    expect(
      openingName("https://www.chess.com/openings/Queens-Gambit-Declined-3.Nc3-Nf6"),
    ).toBe("Queen's Gambit Declined");
    expect(
      openingName("https://www.chess.com/openings/Pirc-Defense-Classical-Variation-4...Bg7-5.Bc4"),
    ).toBe("Pirc Defense Classical Variation");
    expect(openingName(undefined)).toBe("Unknown opening");
  });

  it("maps Chess.com game fields and ignores non-standard variants", () => {
    const parsed = parseChessComGame("nebleroni", SAMPLE_RAW);
    expect(parsed).not.toBeNull();
    expect(parsed!.gameId).toBe("chesscom:live/100001");
    expect(parsed!.color).toBe("white");
    expect(parsed!.result).toBe("win");
    expect(parsed!.termination).toBe("resigned");
    expect(parsed!.opening).toBe("Queen's Gambit Declined");
    expect(parsed!.timeClass).toBe("rapid");

    const chess960 = parseChessComGame("nebleroni", { ...SAMPLE_RAW, rules: "chess960" });
    expect(chess960).toBeNull();
  });

  it("extracts archive month and computes backoff honoring Retry-After", () => {
    expect(archiveMonthFromUrl("https://api.chess.com/pub/player/nebleroni/games/2026/11")).toBe("2026-11");
    expect(parseRetryAfterMs("45", 1000)).toBe(45_000);
    expect(parseRetryAfterMs("Tue, 01 Dec 2026 19:01:00 GMT", Date.parse("Tue, 01 Dec 2026 19:00:00 GMT"))).toBe(60_000);
    expect(computeBackoffMs(1, 90_000, { random: () => 0.5 })).toBe(90_000);
    expect(computeBackoffMs(2, null, { baseMs: 10_000, random: () => 0.5 })).toBe(20_000);
  });

  it("sends generic User-Agent and conditional headers, handles 304 Not Modified", async () => {
    const calls: Array<{ url: string; headers: Headers }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      calls.push({ url, headers });

      if (url.endsWith("/games/archives")) {
        return new Response(
          JSON.stringify({
            archives: [
              "https://api.chess.com/pub/player/nebleroni/games/2026/10",
              "https://api.chess.com/pub/player/nebleroni/games/2026/11",
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }

      if (url.endsWith("/2026/10")) {
        expect(headers.get("if-none-match")).toBe('"etag-oct"');
        return new Response(null, { status: 304, headers: { etag: '"etag-oct"' } });
      }

      return new Response(JSON.stringify({ games: [SAMPLE_RAW] }), {
        status: 200,
        headers: {
          "content-type": "application/json",
          etag: '"etag-nov-2"',
          "last-modified": "Tue, 01 Dec 2026 18:00:00 GMT",
        },
      });
    };

    const importer = createChessComImporter({ fetch: mockFetch });
    const validators = new Map<string, MonthValidator>([
      ["2026-10", { etag: '"etag-oct"', lastModified: null, failures: 0 }],
    ]);
    const res = await importer.poll("nebleroni", validators);

    expect(res.rateLimited).toBe(false);
    expect(res.months).toHaveLength(2);
    expect(res.months[0]!.status).toBe("ok");
    expect(res.months[0]!.etag).toBe('"etag-nov-2"');
    expect(res.months[0]!.games).toHaveLength(1);
    expect(res.months[1]!.status).toBe("not_modified");
    for (const c of calls) {
      expect(c.headers.get("user-agent")).toBe(CHESSCOM_USER_AGENT);
    }
  });

  it("stops and reports rateLimited with Retry-After on 429", async () => {
    let monthCalls = 0;
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith("/games/archives")) {
        return new Response(
          JSON.stringify({
            archives: [
              "https://api.chess.com/pub/player/nebleroni/games/2026/10",
              "https://api.chess.com/pub/player/nebleroni/games/2026/11",
            ],
          }),
          { status: 200 },
        );
      }
      monthCalls++;
      return new Response("Slow down", {
        status: 429,
        headers: { "retry-after": "120" },
      });
    };

    const importer = createChessComImporter({ fetch: mockFetch });
    const res = await importer.poll("nebleroni", new Map());
    expect(res.rateLimited).toBe(true);
    expect(res.retryAfterMs).toBe(120_000);
    expect(monthCalls).toBe(1); // stopped immediately after first 429
    expect(res.months[0]!.status).toBe("rate_limited");
  });

  it("P1-7: enforces persisted index and per-month backoff without issuing premature requests", async () => {
    let clock = 1_000_000;
    const requestCounts = new Map<string, number>();
    const bump = (url: string) => requestCounts.set(url, (requestCounts.get(url) ?? 0) + 1);

    let indexReturns429 = true;
    let novReturns429 = true;

    const indexUrl = "https://api.chess.com/pub/player/nebleroni/games/archives";
    const octUrl = "https://api.chess.com/pub/player/nebleroni/games/2026/10";
    const novUrl = "https://api.chess.com/pub/player/nebleroni/games/2026/11";

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      bump(url);
      if (url === indexUrl) {
        if (indexReturns429) {
          return new Response("Too Many Requests", {
            status: 429,
            headers: { "retry-after": "60" },
          });
        }
        return new Response(JSON.stringify({ archives: [octUrl, novUrl] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url === octUrl) {
        return new Response(JSON.stringify({ games: [] }), {
          status: 200,
          headers: { "content-type": "application/json", etag: '"oct-1"' },
        });
      }
      if (url === novUrl) {
        if (novReturns429) {
          return new Response("Slow down", {
            status: 429,
            headers: { "retry-after": "45" },
          });
        }
        return new Response(JSON.stringify({ games: [SAMPLE_RAW] }), {
          status: 200,
          headers: { "content-type": "application/json", etag: '"nov-1"' },
        });
      }
      return new Response("Not found", { status: 404 });
    };

    const importer = createChessComImporter({ fetch: mockFetch, now: () => clock });

    // 1. Index returns 429 with Retry-After: 60s
    const r1 = await importer.poll("nebleroni", new Map());
    expect(r1.rateLimited).toBe(true);
    expect(r1.indexStatus).toBe("rate_limited");
    expect(r1.retryAfterMs).toBe(60_000);
    expect(requestCounts.get(indexUrl)).toBe(1);

    const indexRetryState = {
      failures: 1,
      nextPollAt: clock + computeBackoffMs(1, r1.retryAfterMs, { random: () => 0.5 }),
      lastError: r1.indexError,
    };

    // 2. Poll 10s later (still inside index Retry-After window) -> ZERO HTTP requests!
    clock += 10_000;
    const r2 = await importer.poll("nebleroni", new Map(), { indexState: indexRetryState });
    expect(r2.indexStatus).toBe("backed_off");
    expect(r2.indexBackedOff).toBe(true);
    expect(requestCounts.get(indexUrl)).toBe(1); // Still 1!
    expect(requestCounts.get(octUrl) ?? 0).toBe(0);
    expect(requestCounts.get(novUrl) ?? 0).toBe(0);

    // 3. The index succeeds and the newest month returns 429 before October is requested.
    clock = indexRetryState.nextPollAt + 1_000;
    indexReturns429 = false;
    const r3 = await importer.poll("nebleroni", new Map(), { indexState: indexRetryState });
    expect(r3.indexStatus).toBe("ok");
    expect(r3.rateLimited).toBe(true);
    expect(requestCounts.get(indexUrl)).toBe(2);
    expect(requestCounts.get(octUrl)).toBeUndefined();
    expect(requestCounts.get(novUrl)).toBe(1);

    const novBackoffUntil =
      clock + computeBackoffMs(1, r3.months[0]!.retryAfterMs, { random: () => 0.5 });
    const validators = new Map<string, MonthValidator>([
      ["2026-10", { etag: '"oct-1"', lastModified: null, failures: 0, nextPollAt: clock }],
      ["2026-11", { etag: null, lastModified: null, failures: 1, nextPollAt: novBackoffUntil }],
    ]);

    // The active importer pauses all accounts. A fresh importer also honors
    // November's persisted per-month retry deadline.
    clock += 10_000;
    expect((await importer.poll("another-player", new Map())).indexStatus).toBe("backed_off");
    expect(requestCounts.get(indexUrl)).toBe(2);

    const restarted = createChessComImporter({ fetch: mockFetch, now: () => clock });
    const r4 = await restarted.poll("nebleroni", validators);
    expect(r4.months.find((m) => m.month === "2026-11")?.status).toBe("backed_off");
    expect(requestCounts.get(indexUrl)).toBe(3);
    expect(requestCounts.get(octUrl)).toBe(1);
    expect(requestCounts.get(novUrl)).toBe(1);

    // Advance past the deadline and retry November.
    clock = novBackoffUntil + 1_000;
    novReturns429 = false;
    const r5 = await importer.poll("nebleroni", validators);
    expect(r5.months.find((m) => m.month === "2026-11")?.status).toBe("ok");
    expect(r5.months.find((m) => m.month === "2026-11")?.games).toHaveLength(1);
    expect(requestCounts.get(novUrl)).toBe(2);
  });

  it("imports the newest window before bounded batches of missing historical months", async () => {
    const clock = 1_000_000;
    const urls = Array.from({ length: 10 }, (_, i) =>
      `https://api.chess.com/pub/player/nebleroni/games/2026/${String(i + 1).padStart(2, "0")}`);
    const importer = createChessComImporter({
      now: () => clock,
      fetch: async (url) => new Response(JSON.stringify(String(url).endsWith("/archives")
        ? { archives: urls.toReversed() }
        : { games: [] })),
    });
    const validators = new Map<string, MonthValidator>();
    async function poll() {
      const result = await importer.poll("nebleroni", validators);
      for (const month of result.months) {
        validators.set(month.month, { etag: null, lastModified: null, failures: 0, nextPollAt: clock + 60_000 });
      }
      return result;
    }

    const first = await poll();
    expect(first.archiveMonths).toBe(10);
    expect(first.backfillPending).toBe(true);
    expect(first.months.map(({ month }) => month)).toEqual(["2026-10", "2026-09"]);

    const batch = await poll();
    expect(batch.backfillPending).toBe(true);
    expect(batch.months.map(({ month }) => month)).toEqual(["2026-08", "2026-07", "2026-06", "2026-05", "2026-04"]);

    const end = await poll();
    expect(end.backfillPending).toBe(false);
    expect(end.months.map(({ month }) => month)).toEqual(["2026-03", "2026-02", "2026-01"]);
    expect((await poll()).months.map(({ month }) => month)).toEqual(["2026-10", "2026-09"]);
  });

  it("P1-7: enforces one shared cancellation budget across index and month requests", async () => {
    const requestedUrls: string[] = [];
    const indexUrl = "https://api.chess.com/pub/player/nebleroni/games/archives";
    const octUrl = "https://api.chess.com/pub/player/nebleroni/games/2026/10";
    const novUrl = "https://api.chess.com/pub/player/nebleroni/games/2026/11";

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      requestedUrls.push(url);
      const signal = init?.signal;

      const waitMs = (ms: number) =>
        new Promise<void>((resolve, reject) => {
          if (signal?.aborted) {
            reject(signal.reason ?? new Error("aborted"));
            return;
          }
          const t = setTimeout(resolve, ms);
          signal?.addEventListener(
            "abort",
            () => {
              clearTimeout(t);
              reject(signal.reason ?? new Error("aborted"));
            },
            { once: true },
          );
        });

      if (url === indexUrl) {
        await waitMs(40);
        return new Response(JSON.stringify({ archives: [octUrl, novUrl] }), { status: 200 });
      }
      // Slow month 1 stalls past the shared 120ms budget!
      await waitMs(5_000);
      return new Response(JSON.stringify({ games: [] }), { status: 200 });
    };

    const importer = createChessComImporter({ fetch: mockFetch });
    const started = Date.now();
    const res = await importer.poll("nebleroni", new Map(), { timeoutMs: 120 });
    const elapsed = Date.now() - started;

    expect(elapsed).toBeLessThan(600);
    expect(res.cancelled).toBe(true);
    // Index + month 1 started, month 2 was NEVER requested after the shared budget expired.
    expect(requestedUrls).toEqual([indexUrl, novUrl]);
  });
});

it("honors the shared 429 deadline for a different account after recreating the importer", async () => {
  const temp = await mkdtemp(join(tmpdir(), "chesscom-cooldown-"));
  try {
    const calls: string[] = [];
    let now = 1_700_000_000_000;
    const options = {
      cooldownPath: join(temp, "shared", "cooldown"),
      now: () => now,
      fetch: async (url: string | URL | Request) => {
        calls.push(String(url));
        return String(url).includes("/alice/")
          ? new Response(null, { status: 429, headers: { "retry-after": "120" } })
          : Response.json({ archives: [] });
      },
    };
    const first = createChessComImporter(options);
    expect(await first.poll("alice", new Map())).toMatchObject({ indexStatus: "rate_limited" });
    expect(await first.poll("bob", new Map())).toMatchObject({ indexStatus: "backed_off" });
    const restarted = createChessComImporter(options);
    now += 60_000;
    expect(await restarted.poll("bob", new Map())).toMatchObject({
      indexStatus: "backed_off", retryAfterMs: 60_000,
    });
    expect(calls).toHaveLength(1);
    now += 60_000;
    expect(await restarted.poll("bob", new Map())).toMatchObject({ indexStatus: "ok", archiveMonths: 0 });
    expect(calls).toHaveLength(2);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
