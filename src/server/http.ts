import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { Client } from "rivetkit";
import type { ChessRegistry } from "../registry.ts";

export interface HttpServerOptions {
  readonly defaultPlayerId?: string;
  readonly host?: string;
  readonly port?: number;
}

export interface RunningHttpServer {
  readonly server: Server;
  readonly url: string;
  readonly port: number;
  close(): Promise<void>;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  const parsed = JSON.parse(raw) as unknown;
  return parsed && typeof parsed === "object" && !Array.isArray(parsed)
    ? (parsed as Record<string, unknown>)
    : {};
}

function parseIntParam(value: string | null): number | undefined {
  if (!value) return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : undefined;
}

export function createBankHttpHandler(
  client: Client<ChessRegistry>,
  options: { defaultPlayerId?: string } = {},
) {
  const defaultPlayerId = options.defaultPlayerId ?? "nebleroni";

  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const method = req.method ?? "GET";
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const path = url.pathname.replace(/\/+$/, "") || "/";

    try {
      if (method === "GET" && path === "/health") {
        sendJson(res, 200, { ok: true });
        return;
      }

      if (method === "GET" && path === "/status") {
        const playerId = url.searchParams.get("player") ?? defaultPlayerId;
        const status = await client.mistakeBank.getOrCreate([playerId]).getStatus();
        sendJson(res, 200, status);
        return;
      }

      // /api/players/:id/...
      const playerMatch = /^\/api\/players\/([^/]+)(?:\/(.*))?$/.exec(path);
      if (!playerMatch) {
        sendJson(res, 404, { error: "Not found", path });
        return;
      }

      const playerId = decodeURIComponent(playerMatch[1]!);
      const rest = playerMatch[2] ?? "";
      const bank = client.mistakeBank.getOrCreate([playerId]);

      if (method === "GET" && rest === "status") {
        const status = await bank.getStatus();
        sendJson(res, 200, status);
        return;
      }

      if (method === "GET" && rest === "games") {
        const limit = parseIntParam(url.searchParams.get("limit"));
        const offset = parseIntParam(url.searchParams.get("offset"));
        const result = await bank.listGames({
          ...(limit !== undefined ? { limit } : {}),
          ...(offset !== undefined ? { offset } : {}),
        });
        sendJson(res, 200, result);
        return;
      }

      if (method === "POST" && rest === "poll") {
        const result = await bank.pollArchives({ force: true });
        sendJson(res, 200, result);
        return;
      }

      if (method === "GET" && rest === "timeline") {
        const gameId = url.searchParams.get("gameId") ?? undefined;
        const limit = parseIntParam(url.searchParams.get("limit"));
        const result = await bank.getTimeline({
          ...(gameId !== undefined ? { gameId } : {}),
          ...(limit !== undefined ? { limit } : {}),
        });
        sendJson(res, 200, { playerId, timeline: result });
        return;
      }

      if (method === "GET" && rest === "review") {
        const gameId = url.searchParams.get("gameId");
        if (!gameId) {
          sendJson(res, 400, { error: "Missing gameId query parameter" });
          return;
        }
        const profileId = url.searchParams.get("profileId") ?? undefined;
        const review = await bank.getReview({
          gameId,
          ...(profileId !== undefined ? { profileId } : {}),
        });
        if (!review) {
          sendJson(res, 404, { error: "Game not found", gameId });
          return;
        }
        sendJson(res, 200, review);
        return;
      }

      const gameReviewMatch = /^games\/(.+)\/review$/.exec(rest);
      if (method === "GET" && gameReviewMatch) {
        const gameId = decodeURIComponent(gameReviewMatch[1]!);
        const profileId = url.searchParams.get("profileId") ?? undefined;
        const review = await bank.getReview({
          gameId,
          ...(profileId !== undefined ? { profileId } : {}),
        });
        if (!review) {
          sendJson(res, 404, { error: "Game not found", gameId });
          return;
        }
        sendJson(res, 200, review);
        return;
      }

      if (method === "POST" && rest === "review") {
        const body = await readJsonBody(req);
        const gameId = typeof body.gameId === "string" ? body.gameId : undefined;
        const maxSlices = typeof body.maxSlices === "number" ? body.maxSlices : undefined;
        const sliceSize = typeof body.sliceSize === "number" ? body.sliceSize : undefined;
        const result = await bank.processWork({
          ...(gameId !== undefined ? { gameId } : {}),
          ...(maxSlices !== undefined ? { maxSlices } : {}),
          ...(sliceSize !== undefined ? { sliceSize } : {}),
        });
        sendJson(res, 200, result);
        return;
      }

      sendJson(res, 404, { error: "Not found", path });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      sendJson(res, 500, { error: message });
    }
  };
}

export async function startHttpServer(
  client: Client<ChessRegistry>,
  options: HttpServerOptions = {},
): Promise<RunningHttpServer> {
  const host = options.host ?? "127.0.0.1";
  const port = options.port ?? 3001;
  const handler = createBankHttpHandler(client, {
    ...(options.defaultPlayerId !== undefined
      ? { defaultPlayerId: options.defaultPlayerId }
      : {}),
  });
  const server = createServer((req, res) => {
    void handler(req, res);
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolve();
    });
  });

  const addr = server.address() as AddressInfo;
  const url = `http://${host}:${addr.port}`;

  return {
    server,
    url,
    port: addr.port,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
