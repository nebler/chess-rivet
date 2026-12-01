// HAND-WRITTEN CORE: author to rewrite by hand; keep the tests

import { createHash } from "node:crypto";
import type { Provider } from "./types.ts";

/**
 * Derive a canonical, stable provider-local external ID from a Chess.com game URL or raw ID.
 *
 * Examples:
 * - "https://www.chess.com/game/live/123456789?ref=abc" -> "live/123456789"
 * - "https://chess.com/game/daily/987654321/"           -> "daily/987654321"
 * - "https://www.chess.com/live/game/123456789"         -> "live/123456789"
 * - "123456789"                                         -> "123456789"
 */
export function canonicalExternalId(provider: Provider, urlOrId: string): string {
  const trimmed = urlOrId.trim();
  if (trimmed === "") {
    throw new Error("Game external ID or URL must not be empty");
  }

  if (provider === "chesscom") {
    try {
      const parsed = new URL(trimmed);
      const segments = parsed.pathname
        .split("/")
        .map((s) => s.trim())
        .filter((s) => s.length > 0);

      // Standard Chess.com formats:
      //   /game/live/<id>
      //   /game/daily/<id>
      //   /live/game/<id>
      //   /daily/game/<id>
      const last = segments.at(-1);
      if (last) {
        const mode = segments.find((s) => s.toLowerCase() === "live" || s.toLowerCase() === "daily");
        if (mode) {
          return `${mode.toLowerCase()}/${last}`;
        }
        return last;
      }
    } catch {
      // Not a URL — treat as an already-extracted identifier.
    }
  }

  return trimmed.replace(/^\/+|\/+$/g, "");
}

/** Stable global game ID across providers. */
export function makeGameId(provider: Provider, urlOrId: string): string {
  return `${provider}:${canonicalExternalId(provider, urlOrId)}`;
}

/**
 * Normalize PGN text before hashing so inconsequential newline/trailing-space differences
 * do not trigger duplicate reviews, while real header or move edits do produce a new hash.
 */
export function normalizePgn(pgn: string): string {
  return pgn
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .trim();
}

/** Deterministic SHA-256 hex digest of normalized PGN content. */
export function hashPgn(pgn: string): string {
  return createHash("sha256").update(normalizePgn(pgn), "utf8").digest("hex");
}

export type IncomingGameAction = "insert" | "skip_duplicate" | "update_revised_pgn";

/**
 * Decide how to handle an incoming game against an existing stored record (if any).
 * - No existing record -> "insert"
 * - Same PGN hash      -> "skip_duplicate" (idempotent double poll)
 * - Different PGN hash -> "update_revised_pgn" (Chess.com archive PGN updated -> separate review)
 */
export function classifyIncomingGame(
  existing: { readonly pgnHash: string } | null,
  incomingPgnHash: string,
): IncomingGameAction {
  if (existing === null) return "insert";
  if (existing.pgnHash === incomingPgnHash) return "skip_duplicate";
  return "update_revised_pgn";
}
