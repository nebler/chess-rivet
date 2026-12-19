import type { GameSummary } from "../../../domain/game-sheet.ts";

/**
 * Which version of a game a response describes: its PGN and the bank review of it.
 *
 * A lesson page is drawn from several requests (the saved review, the scan, one replay per move,
 * the guess). When the game is checked again while the page is open, or its PGN changes, a late
 * request answers for the new version while the page still holds the old one. Mixed together they
 * show a move from one review with the practice position of another. Every analysis response
 * therefore carries its version, and the page drops any that is not the version it opened with.
 */
export interface Version {
  readonly pgnHash: string;
  /** The bank revision the numbers come from. Null for a preview: the bank has no finished review. */
  readonly revision: string | null;
}

/** The version the page was opened with: the saved review it loaded first. */
export function versionOf(review: { readonly game: { readonly pgnHash: string }; readonly summary?: Pick<GameSummary, "revision"> | null }): Version {
  return { pgnHash: review.game.pgnHash, revision: review.summary?.revision ?? null };
}

/**
 * The version an analysis response names, or null when it names none: progress, an error, a
 * tried move. The scan and the streak row carry `pgnHash` and `summary`, a replay carries
 * `pgnHash` and `revision`, and the guess wraps the same in `result`.
 */
export function versionIn(response: unknown): Version | null {
  if (!response || typeof response !== "object") return null;
  const outer = response as { result?: unknown };
  const body = (outer.result && typeof outer.result === "object" ? outer.result : response) as {
    pgnHash?: unknown; revision?: unknown; summary?: { revision?: unknown } | null;
  };
  if (typeof body.pgnHash !== "string") return null;
  const revision = "revision" in body ? body.revision : body.summary?.revision;
  return { pgnHash: body.pgnHash, revision: typeof revision === "string" ? revision : null };
}

/** A response for another PGN or another bank review (a finished one replacing a preview counts). */
export function isStale(page: Version, response: Version | null): boolean {
  return response !== null && (response.pgnHash !== page.pgnHash || response.revision !== page.revision);
}

export type Api = <T>(path: string, init?: { method?: "GET" | "POST"; body?: unknown }) => Promise<T>;

/**
 * Wrap the page's requests. A response that arrives after the page moved on (`current` is false),
 * or that describes another version, is dropped: the promise never settles, so the view that asked
 * draws nothing from it. For another version `reload` is called once, to load the game again.
 */
export function guard(api: Api, page: Version, current: () => boolean, reload: () => void): Api {
  let reloading = false;
  const dropped = <T>() => new Promise<T>(() => undefined);
  return async <T>(path: string, init?: { method?: "GET" | "POST"; body?: unknown }) => {
    let value: T;
    try { value = await api<T>(path, init); } catch (error) {
      // A failure of a page that is gone must not paint an error over the new one.
      if (!current() || reloading) return dropped<T>();
      throw error;
    }
    if (!current() || reloading) return dropped<T>();
    if (isStale(page, versionIn(value))) {
      reloading = true;
      reload();
      return dropped<T>();
    }
    return value;
  };
}
