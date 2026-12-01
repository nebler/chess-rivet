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

export interface NemesisGitHandlerOptions {
  /** Maximum request body size accepted by the git proxy (default: 1 MiB). */
  readonly maxRequestBytes?: number;
  /** Maximum response body size streamed from upstream (default: 64 MiB). */
  readonly maxResponseBytes?: number;
  /** Maximum concurrent pack operations (/git-upload-pack, /git-receive-pack) (default: 4). */
  readonly maxConcurrentPacks?: number;
  /** Optional playerId canonicalizer (e.g. lowercase normalization). */
  readonly canonicalizePlayerId?: (rawPlayerId: string) => string;
}

export type MountableNemesisGitHandler = (
  req: IncomingMessage,
  res: ServerResponse,
) => Promise<boolean>;

export interface ParsedNemesisGitRoute {
  readonly playerId: string;
  readonly gitPath: "/info/refs" | "/git-upload-pack" | "/git-receive-pack";
  readonly query: string;
  readonly targetPath: string;
  readonly isPackEndpoint: boolean;
}

export const DEFAULT_GIT_MAX_REQUEST_BYTES = 1 * 1024 * 1024;
export const DEFAULT_GIT_MAX_RESPONSE_BYTES = 64 * 1024 * 1024;
export const DEFAULT_GIT_MAX_CONCURRENT_PACKS = 4;

const GIT_ROUTE =
  /^\/(?:nemesis\/)?([A-Za-z0-9][A-Za-z0-9._-]{0,63})\.git(\/info\/refs|\/git-upload-pack|\/git-receive-pack)(?:\?(.*))?$/;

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

class RequestTooLargeError extends Error {
  constructor(maxBytes: number) {
    super(`git request body exceeds limit of ${maxBytes} bytes`);
    this.name = "RequestTooLargeError";
  }
}

export function parseNemesisGitRoute(
  url: string | undefined,
): ParsedNemesisGitRoute | null {
  const match = GIT_ROUTE.exec(url ?? "");
  if (!match) return null;
  const playerId = match[1] ?? "";
  if (playerId.includes("..")) return null;
  const gitPath = match[2] as
    | "/info/refs"
    | "/git-upload-pack"
    | "/git-receive-pack";
  const query = match[3] ?? "";
  const targetPath = query ? `${gitPath}?${query}` : gitPath;
  const isPackEndpoint =
    gitPath === "/git-upload-pack" || gitPath === "/git-receive-pack";
  return {
    playerId,
    gitPath,
    query,
    targetPath,
    isPackEndpoint,
  };
}

export function isNemesisGitRequest(url: string | undefined): boolean {
  return parseNemesisGitRoute(url) !== null;
}

async function readBoundedBody(
  req: IncomingMessage,
  maxBytes: number,
): Promise<Buffer | undefined> {
  if (req.method === "GET" || req.method === "HEAD") return undefined;

  const contentLengthHeader = req.headers["content-length"];
  if (typeof contentLengthHeader === "string") {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new RequestTooLargeError(maxBytes);
    }
  }

  const chunks: Buffer[] = [];
  let total = 0;

  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw new RequestTooLargeError(maxBytes);
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks, total);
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

async function waitForDrainOrClose(res: ServerResponse): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const onDrain = () => {
      cleanup();
      resolve(true);
    };
    const onClose = () => {
      cleanup();
      resolve(false);
    };
    const cleanup = () => {
      res.off("drain", onDrain);
      res.off("close", onClose);
      res.off("error", onClose);
    };
    res.once("drain", onDrain);
    res.once("close", onClose);
    res.once("error", onClose);
  });
}

async function streamBoundedResponse(
  upstream: Response,
  res: ServerResponse,
  responseHeaders: Record<string, string>,
  maxResponseBytes: number,
): Promise<void> {
  const contentLengthHeader = upstream.headers.get("content-length");
  if (contentLengthHeader !== null) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxResponseBytes) {
      await upstream.body?.cancel().catch(() => {});
      res
        .writeHead(413, { "content-type": "text/plain" })
        .end("git response exceeds maximum size\n");
      return;
    }
  }

  if (!upstream.body) {
    res.writeHead(upstream.status, responseHeaders).end();
    return;
  }

  const reader = upstream.body.getReader();
  let clientClosed = false;
  const onClose = () => {
    if (!res.writableFinished) {
      clientClosed = true;
      void reader.cancel().catch(() => {});
    }
  };
  res.once("close", onClose);

  try {
    let writtenBytes = 0;
    let headersSent = false;

    for (;;) {
      const { value, done } = await reader.read();
      if (done) {
        if (!headersSent) {
          res.writeHead(upstream.status, responseHeaders);
        }
        if (!res.destroyed) {
          res.end();
        }
        return;
      }

      if (clientClosed || res.destroyed) {
        await reader.cancel().catch(() => {});
        return;
      }

      writtenBytes += value.byteLength;
      if (writtenBytes > maxResponseBytes) {
        await reader.cancel().catch(() => {});
        if (!headersSent) {
          res
            .writeHead(413, { "content-type": "text/plain" })
            .end("git response exceeds maximum size\n");
        } else {
          res.destroy(
            new Error(`git response exceeded limit of ${maxResponseBytes} bytes`),
          );
        }
        return;
      }

      if (!headersSent) {
        headersSent = true;
        res.writeHead(upstream.status, responseHeaders);
      }

      const canContinue = res.write(value);
      if (!canContinue) {
        const ok = await waitForDrainOrClose(res);
        if (!ok) {
          await reader.cancel().catch(() => {});
          return;
        }
      }
    }
  } finally {
    res.off("close", onClose);
    reader.releaseLock();
  }
}

/**
 * Create a mountable read-only Git smart-HTTP handler for the nemesis actor.
 *
 * Returns `true` if the request matched a nemesis git route and was handled,
 * or `false` (leaving `res` untouched) so a host HTTP server can fall through
 * to its own routes:
 *
 * ```ts
 * const handleGit = createMountableNemesisGitHandler(
 *   (playerId) => client.nemesis.get([playerId]),
 *   { canonicalizePlayerId: (id) => id.trim().toLowerCase() },
 * );
 * if (await handleGit(req, res)) return;
 * ```
 */
export function createMountableNemesisGitHandler(
  resolveActor: ResolveNemesisActor,
  options: NemesisGitHandlerOptions = {},
): MountableNemesisGitHandler {
  const maxRequestBytes =
    options.maxRequestBytes ?? DEFAULT_GIT_MAX_REQUEST_BYTES;
  const maxResponseBytes =
    options.maxResponseBytes ?? DEFAULT_GIT_MAX_RESPONSE_BYTES;
  const maxConcurrentPacks =
    options.maxConcurrentPacks ?? DEFAULT_GIT_MAX_CONCURRENT_PACKS;

  if (!Number.isInteger(maxRequestBytes) || maxRequestBytes < 0) {
    throw new RangeError("maxRequestBytes must be a non-negative integer");
  }
  if (!Number.isInteger(maxResponseBytes) || maxResponseBytes < 0) {
    throw new RangeError("maxResponseBytes must be a non-negative integer");
  }
  if (!Number.isInteger(maxConcurrentPacks) || maxConcurrentPacks < 1) {
    throw new RangeError("maxConcurrentPacks must be an integer >= 1");
  }

  let inFlightPacks = 0;

  return async (req: IncomingMessage, res: ServerResponse): Promise<boolean> => {
    const parsed = parseNemesisGitRoute(req.url);
    if (!parsed) return false;

    const playerId = options.canonicalizePlayerId
      ? options.canonicalizePlayerId(parsed.playerId)
      : parsed.playerId;

    if (parsed.isPackEndpoint) {
      if (inFlightPacks >= maxConcurrentPacks) {
        res
          .writeHead(503, {
            "content-type": "text/plain",
            "retry-after": "1",
          })
          .end("too many concurrent git pack operations\n");
        return true;
      }
      inFlightPacks += 1;
    }

    const abortController = new AbortController();
    const onReqAborted = () => abortController.abort();
    req.once("aborted", onReqAborted);

    try {
      const body = await readBoundedBody(req, maxRequestBytes);
      const init: RequestInit = {
        method: req.method ?? "GET",
        headers: buildHeaders(req),
        signal: abortController.signal,
      };
      if (body !== undefined) {
        init.body = new Uint8Array(body);
      }

      const actor = resolveActor(playerId);
      const upstream = await actor.fetch(parsed.targetPath, init);

      const responseHeaders: Record<string, string> = {};
      for (const name of FORWARDED_RESPONSE_HEADERS) {
        const value = upstream.headers.get(name);
        if (value !== null) responseHeaders[name] = value;
      }

      await streamBoundedResponse(
        upstream,
        res,
        responseHeaders,
        maxResponseBytes,
      );
      return true;
    } catch (error) {
      if (res.headersSent) {
        res.destroy(error instanceof Error ? error : new Error(String(error)));
        return true;
      }
      if (error instanceof RequestTooLargeError) {
        res
          .writeHead(413, { "content-type": "text/plain" })
          .end(`${error.message}\n`);
        return true;
      }
      if (isNotFoundError(error)) {
        res
          .writeHead(404, { "content-type": "text/plain" })
          .end("repository not found\n");
        return true;
      }
      res
        .writeHead(502, { "content-type": "text/plain" })
        .end("upstream failed\n");
      return true;
    } finally {
      req.off("aborted", onReqAborted);
      if (parsed.isPackEndpoint) {
        inFlightPacks -= 1;
      }
    }
  };
}

/**
 * Standalone Git smart-HTTP handler that responds `404` for non-git paths.
 * For mounting alongside API routes in the production server, prefer
 * `createMountableNemesisGitHandler`.
 */
export function createNemesisGitHandler(
  resolveActor: ResolveNemesisActor,
  options: NemesisGitHandlerOptions = {},
) {
  const mountable = createMountableNemesisGitHandler(resolveActor, options);
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const handled = await mountable(req, res);
    if (!handled && !res.headersSent) {
      res.writeHead(404, { "content-type": "text/plain" }).end("not found\n");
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
  opts: NemesisGitHandlerOptions & { host?: string; port?: number } = {},
): Promise<NemesisGitServer> {
  const { host = "127.0.0.1", port = 0, ...handlerOpts } = opts;
  const handler = createNemesisGitHandler(resolveActor, handlerOpts);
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
