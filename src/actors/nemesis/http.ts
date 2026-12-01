import {
  type IncomingMessage,
  type Server,
  type ServerResponse,
  createServer,
} from "node:http";
import type { AddressInfo } from "node:net";
import { RivetError } from "rivetkit";

export interface NemesisFetchHandle {
  fetch(input: string, init?: RequestInit): Promise<Response>;
}

export type ResolveNemesisActor = (playerId: string) => NemesisFetchHandle;

const GIT_ROUTE =
  /^\/(?:nemesis\/)?([A-Za-z0-9][A-Za-z0-9._-]*)\.git(\/info\/refs|\/git-upload-pack|\/git-receive-pack)(?:\?(.*))?$/;

const FORWARDED_REQUEST_HEADERS = [
  "content-type",
  "content-encoding",
  "git-protocol",
  "accept",
] as const;

const FORWARDED_RESPONSE_HEADERS = [
  "content-type",
  "cache-control",
  "www-authenticate",
  "pragma",
  "expires",
] as const;

async function readBody(req: IncomingMessage): Promise<Buffer | undefined> {
  if (req.method === "GET" || req.method === "HEAD") return undefined;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

function buildHeaders(req: IncomingMessage): Headers {
  const headers = new Headers();
  for (const name of FORWARDED_REQUEST_HEADERS) {
    const value = req.headers[name];
    if (typeof value === "string") headers.set(name, value);
    else if (Array.isArray(value)) headers.set(name, value.join(", "));
  }
  if (typeof req.headers.authorization === "string") {
    headers.set("x-grove-authorization", req.headers.authorization);
    headers.set("authorization", req.headers.authorization);
  }
  return headers;
}

function isNotFoundError(error: unknown): boolean {
  if (RivetError.isRivetError(error)) {
    return /not.found/i.test(error.code) || /not.found/i.test(error.message);
  }
  return error instanceof Error && /not.found/i.test(error.message);
}

export function createNemesisGitHandler(resolveActor: ResolveNemesisActor) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const match = GIT_ROUTE.exec(req.url ?? "");
    if (!match) {
      res.writeHead(404, { "content-type": "text/plain" }).end("not found\n");
      return;
    }

    const [, playerId = "", gitPath = "", query = ""] = match;
    const targetPath = query ? `${gitPath}?${query}` : gitPath;

    try {
      const body = await readBody(req);
      const init: RequestInit = {
        method: req.method ?? "GET",
        headers: buildHeaders(req),
      };
      if (body !== undefined) {
        init.body = new Uint8Array(body);
      }

      const actor = resolveActor(playerId);
      const upstream = await actor.fetch(targetPath, init);

      const responseHeaders: Record<string, string> = {};
      for (const name of FORWARDED_RESPONSE_HEADERS) {
        const value = upstream.headers.get(name);
        if (value !== null) responseHeaders[name] = value;
      }

      const payload = Buffer.from(await upstream.arrayBuffer());
      res.writeHead(upstream.status, responseHeaders).end(payload);
    } catch (error) {
      if (res.headersSent) {
        res.destroy(error instanceof Error ? error : new Error(String(error)));
        return;
      }
      if (isNotFoundError(error)) {
        res
          .writeHead(404, { "content-type": "text/plain" })
          .end("repository not found\n");
        return;
      }
      res
        .writeHead(502, { "content-type": "text/plain" })
        .end("upstream failed\n");
    }
  };
}

export interface NemesisGitServer {
  readonly server: Server;
  readonly port: number;
  readonly url: string;
  close(): Promise<void>;
}

export function startNemesisGitServer(
  resolveActor: ResolveNemesisActor,
  opts: { host?: string; port?: number } = {},
): Promise<NemesisGitServer> {
  const host = opts.host ?? "127.0.0.1";
  const port = opts.port ?? 0;
  const handler = createNemesisGitHandler(resolveActor);
  const server = createServer((req, res) => {
    void handler(req, res);
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      const addr = server.address() as AddressInfo;
      resolve({
        server,
        port: addr.port,
        url: `http://${host}:${addr.port}`,
        close: () =>
          new Promise<void>((done, fail) => {
            server.closeAllConnections();
            server.close((err) => (err ? fail(err) : done()));
          }),
      });
    });
  });
}
