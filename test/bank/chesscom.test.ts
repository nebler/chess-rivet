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
    expect(res.months[0]!.status).toBe("not_modified");
    expect(res.months[1]!.status).toBe("ok");
    expect(res.months[1]!.etag).toBe('"etag-nov-2"');
    expect(res.months[1]!.games).toHaveLength(1);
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
});
