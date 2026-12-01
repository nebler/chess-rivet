import { describe, expect, it } from "vitest";
import {
  canonicalExternalId,
  classifyIncomingGame,
  hashPgn,
  makeGameId,
  normalizePgn,
} from "../../src/domain/game-identity.ts";

describe("game-identity", () => {
  it("normalizes Chess.com live and daily URLs to distinct canonical external IDs", () => {
    expect(
      canonicalExternalId("chesscom", "https://www.chess.com/game/live/123456789?ref=foo#bar"),
    ).toBe("live/123456789");
    expect(
      canonicalExternalId("chesscom", "https://chess.com/game/daily/123456789/"),
    ).toBe("daily/123456789");
    expect(
      canonicalExternalId("chesscom", "https://www.chess.com/live/game/123456789"),
    ).toBe("live/123456789");
    expect(canonicalExternalId("chesscom", "999888")).toBe("999888");
  });

  it("produces deterministic gameId and rejects empty input", () => {
    const a = makeGameId("chesscom", "https://www.chess.com/game/live/42");
    const b = makeGameId("chesscom", "https://chess.com/game/live/42?utm=1");
    expect(a).toBe("chesscom:live/42");
    expect(b).toBe(a);
    expect(() => canonicalExternalId("chesscom", "   ")).toThrow();
  });

  it("normalizes CRLF and trailing spaces before hashing PGN", () => {
    const pgnA = '[Event "Live Chess"]\r\n[Site "Chess.com"]   \r\n\r\n1. e4 e5 2. Nf3 Nc6  \r\n';
    const pgnB = '[Event "Live Chess"]\n[Site "Chess.com"]\n\n1. e4 e5 2. Nf3 Nc6';
    expect(normalizePgn(pgnA)).toBe(normalizePgn(pgnB));
    expect(hashPgn(pgnA)).toBe(hashPgn(pgnB));

    const pgnC = '[Event "Live Chess"]\n[Site "Chess.com"]\n\n1. e4 e5 2. Nf3 Nf6';
    expect(hashPgn(pgnC)).not.toBe(hashPgn(pgnA));
  });

  it("classifies new, duplicate, and revised PGN games", () => {
    expect(classifyIncomingGame(null, "aaa")).toBe("insert");
    expect(classifyIncomingGame({ pgnHash: "aaa" }, "aaa")).toBe("skip_duplicate");
    expect(classifyIncomingGame({ pgnHash: "aaa" }, "bbb")).toBe("update_revised_pgn");
  });
});
