import type { IncomingMessage, ServerResponse } from "node:http";
import type { Client } from "rivetkit";
import type { ChessRegistry } from "../../registry.ts";
import { route as decided } from "./decided.ts";
import { route as moment } from "./moment.ts";
import { route as streak } from "./streak.ts";

export interface AnalysisRequest {
  readonly client: Client<ChessRegistry>;
  readonly playerId: string;
  readonly method: string;
  /** Path after `analysis/`, e.g. `moment/moves`. */
  readonly sub: string;
  readonly url: URL;
  readonly req: IncomingMessage;
  readonly res: ServerResponse;
  readonly sendJson: (status: number, body: unknown) => void;
  /** Parsed JSON body (bounded); call once. */
  readonly body: () => Promise<unknown>;
}

/** Return true when handled. */
export type AnalysisRoute = (request: AnalysisRequest) => Promise<boolean>;

const routes: Record<string, AnalysisRoute> = { streak, decided, moment, review: async request => (await import("./review.ts")).route(request) };

export async function handleAnalysisRoute(request: AnalysisRequest): Promise<boolean> {
  const name = request.sub.split("/")[0] ?? "";
  const route = Object.hasOwn(routes, name) ? routes[name] : undefined;
  return route ? route(request) : false;
}
