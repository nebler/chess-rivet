import type { GameSummary } from "../../domain/game-sheet.ts";
import type { GameInsight, GameRecord, MomentRecord, ReviewRecord, TimelineRecord } from "../../domain/types.ts";
import { stateWords } from "../ui/state.ts";

// What the player reads. The server's own 503 text keeps the operator hint (restart the server).
export const puzzleUnavailable = "Puzzles are unavailable right now.";

/** After the computer slept, the server's first answer can take 25 seconds. A stopped server fails at once, so nobody waits for that. */
export const PATIENCE_MS = 60_000;

export type Credentials = { player: string; token: string };

export type ImportProgress = Awaited<ReturnType<typeof import("../../progress/import.ts").getImportProgress>>;

const sessionKey = "chess-rivet:owner";

// Kept on this device until "Change account": somebody who practices every day should not type a key every day.
// Without storage the page still works until it is closed.
export function savedSession(): Credentials | null {
  try {
    const saved = JSON.parse(sessionStorage.getItem(sessionKey) ?? localStorage.getItem(sessionKey) ?? "null");
    return typeof saved?.player === "string" && saved.player && typeof saved.token === "string" && saved.token ? saved : null;
  } catch { return null; }
}
export function keepSession(credentials: Credentials) {
  // The tab's own copy wins, so another tab that changes the player doesn't change this one.
  for (const storage of ["sessionStorage", "localStorage"] as const) {
    try { window[storage].setItem(sessionKey, JSON.stringify(credentials)); } catch { /* Storage blocked. */ }
  }
}
export function forgetSession() {
  for (const storage of ["sessionStorage", "localStorage"] as const) {
    try { window[storage].removeItem(sessionKey); } catch { /* Storage blocked. */ }
  }
}

/** Start the import under another name and stay signed in as that player. */
export async function switchPlayer(credentials: Credentials) {
  await ownerJson(credentials, "import", "POST");
  keepSession(credentials);
  location.reload();
}

export interface GameReview {
  summary?: GameSummary | null;
  game: GameRecord;
  review: ReviewRecord | null;
  moments: MomentRecord[];
  practiceMoments?: readonly MomentRecord[];
  fixedPlies?: readonly number[];
  insights?: readonly GameInsight[];
  timeline: TimelineRecord[];
}

export async function ownerJson<T>(credentials: Credentials, path: string, method = "GET", body?: unknown): Promise<T> {
  const response = await fetch(`/api/players/${encodeURIComponent(credentials.player)}/${path}`, {
    method,
    headers: { authorization: `Bearer ${credentials.token}`, ...(body !== undefined && { "content-type": "application/json" }) },
    ...(body !== undefined && { body: JSON.stringify(body) }),
    cache: "no-store",
    signal: AbortSignal.timeout(PATIENCE_MS),
  });
  if (response.status === 503 && path.startsWith("drills/")) throw new Error(puzzleUnavailable);
  if (response.status === 401) {
    // A key that no longer works must not be tried again on every visit.
    forgetSession();
    throw new Error("This key doesn’t work. Check it and try again.");
  }
  if (response.status === 404 && path.startsWith("review?")) throw new Error("This game is unavailable.");
  if (!response.ok) throw new Error(stateWords.failed);
  return response.json();
}
