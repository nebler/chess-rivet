import type { GameRecord } from "../../domain/types.ts";
import type { Credentials, GameReview } from "../games/api.ts";

/** What the Analysis shell hands each view. Views own everything inside `mount`. */
export interface AnalysisContext {
  readonly credentials: Credentials;
  /** Recent losses, newest first (up to 300). */
  readonly losses: readonly GameRecord[];
  /** The selected loss and its stored review (moments, insights, timeline). */
  readonly game: GameRecord;
  readonly review: GameReview;
  /** Switch the shell to another loss (updates the URL and re-opens the current view). */
  readonly select: (gameId: string) => void;
  /** Open a loss in another view, e.g. from the streak into the moment. */
  readonly open: (gameId: string, view: AnalysisView["id"], at?: { ply: number; hash: string }) => void;
  /** GET/POST `/api/players/:id/analysis/<path>` (the server routes in src/server/analysis/). */
  readonly api: <T>(path: string, init?: { method?: "GET" | "POST"; body?: unknown }) => Promise<T>;
}

export interface AnalysisView<Context = AnalysisContext> {
  readonly id: "streak" | "decided" | "moment";
  readonly label: string;
  /** Render into `mount`. Return an optional cleanup run before the next view opens. */
  readonly open: (mount: HTMLElement, ctx: Context) => void | (() => void) | Promise<void | (() => void)>;
}
