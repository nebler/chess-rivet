import type { GameSummary } from "../../domain/game-sheet.ts";
import type { GameInsight, GameRecord, MomentRecord, ReviewRecord, TimelineRecord } from "../../domain/types.ts";

// What the player reads. The server's own 503 text keeps the operator hint (restart the server).
export const puzzleUnavailable = "Puzzles are unavailable right now.";

/** After the computer slept, the server's first answer can take 25 seconds. A stopped server fails at once, so nobody waits for that. */
export const PATIENCE_MS = 60_000;

export type Credentials = { player: string; token: string };

export type ImportProgress = Awaited<ReturnType<typeof import("../../progress/import.ts").getImportProgress>>;

export const sessionKey = "chess-rivet:owner";

/** Start the import under another name and stay signed in as that player. */
export async function switchPlayer(credentials: Credentials) {
  await ownerJson(credentials, "import", "POST");
  sessionStorage.setItem(sessionKey, JSON.stringify(credentials));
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

export async function ownerJson<T>(credentials: Credentials, path: string, method = "GET"): Promise<T> {
  const response = await fetch(`/api/players/${encodeURIComponent(credentials.player)}/${path}`, {
    method,
    headers: { authorization: `Bearer ${credentials.token}` },
    cache: "no-store",
    signal: AbortSignal.timeout(PATIENCE_MS),
  });
  if (response.status === 503 && path.startsWith("drills/")) throw new Error(puzzleUnavailable);
  if (response.status === 401) throw new Error("Check your owner token.");
  if (response.status === 404 && path.startsWith("review?")) throw new Error("This game is unavailable.");
  if (!response.ok) throw new Error("The server couldn't complete this request.");
  return response.json();
}
