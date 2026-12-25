/** A ply is the zero-based index of the move, including Black's replies. */
export function readPly(value: string | null) {
  return value && /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : undefined;
}

export function gameUrl(game: string, ply?: number, played = false) {
  const params = new URLSearchParams({ game });
  if (ply !== undefined) params.set("ply", String(ply));
  if (played) params.set("position", "played");
  return "/games?" + params;
}

/** Carry only list filters through replay and practice, never an arbitrary return URL. */
export function withList(path: string, source: URLSearchParams) {
  const filters = new URLSearchParams();
  for (const key of ["offset", "time", "result"]) {
    const value = source.get(key);
    if (value !== null) filters.set(key, value);
  }
  return filters.size ? path + (path.includes("?") ? "&" : "?") + filters : path;
}

// Old reports use gameId and #ply-N, including links in existing Blitz receipts.
export function canonicalRoute(url: URL) {
  const route = new URL(url);
  const params = route.searchParams;
  if (route.pathname === "/nemesis") route.pathname = "/rematch";
  if (route.pathname === "/review" || route.pathname === "/timeline") route.pathname = "/games";
  // The lesson of one move is part of the review now. What the losses have in common keeps its address.
  if (route.pathname === "/analysis" && params.get("view") !== "streak") {
    route.pathname = "/games";
    for (const key of ["view", "hash"]) params.delete(key);
  }
  if (route.pathname === "/games") {
    if (params.has("gameId")) {
      params.set("game", params.get("gameId")!);
      params.delete("gameId");
    }
    const ply = /^#ply-(\d+)$/.exec(route.hash)?.[1];
    if (ply) {
      params.set("ply", ply);
      route.hash = "";
    }
  }
  return route;
}

export function practiceReturn(gameId: string, ply: number | undefined, params: URLSearchParams) {
  // A retired assignment has no origin. Its incoming review link can still
  // return to the exact move, but never override a live assignment's origin.
  if (gameId === params.get("game")) ply ??= readPly(params.get("ply"));
  const fromGame = gameId === params.get("game") && ply === readPly(params.get("ply"));
  const next = fromGame ? readPly(params.get("nextPly")) : undefined;
  return {
    back: fromGame ? withList(gameUrl(gameId, ply, params.get("position") === "played"), params) : gameUrl(gameId, ply),
    next: next !== undefined && next !== ply ? withList(gameUrl(gameId, next), params) : null,
  };
}
