import type { GameInsight, GameRecord, MomentRecord, ReviewRecord, TimelineRecord } from "../../domain/types.ts";

export const puzzleUnavailable = "Puzzle service unavailable. Restart the Chess Rivet server and retry.";

export type Credentials = { player: string; token: string };

export type ImportProgress = Awaited<ReturnType<typeof import("../../progress/import.ts").getImportProgress>>;

export interface GameReview {
  game: GameRecord;
  review: ReviewRecord | null;
  moments: MomentRecord[];
  insights?: readonly GameInsight[];
  timeline: TimelineRecord[];
}

export async function ownerJson<T>(credentials: Credentials, path: string, method = "GET"): Promise<T> {
  const response = await fetch(`/api/players/${encodeURIComponent(credentials.player)}/${path}`, {
    method,
    headers: { authorization: `Bearer ${credentials.token}` },
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
  });
  if (response.status === 503 && path.startsWith("drills/")) throw new Error(puzzleUnavailable);
  if (response.status === 401) throw new Error("Check your owner token.");
  if (response.status === 404 && path.startsWith("review?")) throw new Error("This game is unavailable.");
  if (!response.ok) throw new Error("The server couldn't complete this request.");
  return response.json();
}
