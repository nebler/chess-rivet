import type { Opening } from "./words.ts";

/** What the player did about an opening, on this device: enough to ask again another day and to see new games since. */
export interface Worked {
  /** Last time the better move was found, or taken into a game. */
  at: number;
  /** Found again on a later day. From here on only real games can tell. */
  known?: number;
  leak?: string;
  games: number;
  reached: number;
  times: number;
}

const key = (player: string) => "chess-rivet:openings:" + player.toLowerCase();
const day = (at: number) => new Date(at).setHours(0, 0, 0, 0);
export const leakKey = ({ leak }: Opening) => leak ? leak.fen.split(" ", 4).join(" ") + leak.played.uci : undefined;

export function readWorked(player: string): Record<string, Worked> {
  try {
    const saved = JSON.parse(localStorage.getItem(key(player)) ?? "{}");
    return saved && typeof saved === "object" && !Array.isArray(saved) ? saved : {};
  } catch { return {}; }
}

/** The state of one opening. A new weak spot in the same opening starts over. */
export function workedOn(player: string, opening: Opening, now = Date.now()) {
  const worked = readWorked(player)[opening.id];
  if (!worked || !Number.isFinite(worked.at) || worked.leak !== leakKey(opening)) return null;
  const days = Math.round((day(now) - day(worked.at)) / 86_400_000);
  return { ...worked, days, due: days > 0 && !worked.known, newGames: Math.max(0, opening.games - worked.games),
    again: Math.max(0, (opening.leak?.reached ?? 0) - worked.reached), repeated: Math.max(0, (opening.leak?.times ?? 0) - worked.times) };
}
export type Progress = NonNullable<ReturnType<typeof workedOn>>;

/** `found`: by the player's own hand. On a later day that settles it; looking the answer up starts it over. */
export function saveWorked(player: string, opening: Opening, found: boolean, now = Date.now()) {
  const all = readWorked(player), before = workedOn(player, opening, now), leak = leakKey(opening);
  const known = before?.known ?? (before?.due && found ? now : undefined);
  all[opening.id] = {
    at: before && known ? before.at : now, ...(known && { known }), ...(leak && { leak }),
    // New games are counted from the first day on.
    games: before?.games ?? opening.games, reached: before?.reached ?? opening.leak?.reached ?? 0, times: before?.times ?? opening.leak?.times ?? 0,
  };
  try { localStorage.setItem(key(player), JSON.stringify(all)); } catch { /* Storage blocked: it will not ask again. */ }
}
