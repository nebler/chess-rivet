import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { createServer, request, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliDecompressSync } from "node:zlib";
import { afterAll, beforeAll, expect, test, vi } from "vitest";

let directory: string, server: Server;
const code = "console.log('board');".repeat(50);

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "serve-"));
  for (const folder of ["assets", "pieces", "fonts"]) await mkdir(join(directory, folder));
  await writeFile(join(directory, "index.html"), "<script>theme()</script><script src=x></script>");
  await writeFile(join(directory, "assets/index-Abc_123.js"), code);
  await writeFile(join(directory, "pieces/wK.svg"), "<svg/>");
  await writeFile(join(directory, "fonts/figtree.woff2"), "font");
  vi.stubEnv("CHESS_WEB_BUILD_DIR", directory);
  const { serveDrillWeb } = await import("../../src/web/serve.ts");
  server = createServer(async (req, res) => { if (!await serveDrillWeb(req.url!, res)) res.writeHead(418).end(); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
});
afterAll(async () => { vi.unstubAllEnvs(); server.close(); await rm(directory, { recursive: true }); });

function get(path: string, headers: Record<string, string> = {}) {
  return new Promise<{ status: number; headers: IncomingHttpHeaders; body: Buffer }>((resolve, reject) => {
    request({ port: (server.address() as AddressInfo).port, path, headers }, res => {
      const chunks: Buffer[] = [];
      res.on("data", chunk => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, body: Buffer.concat(chunks) }));
    }).on("error", reject).end();
  });
}

test("the page is never cached and allows only its own inline script", async () => {
  const { headers, body } = await get("/drills");
  expect(body.toString()).toContain("theme()");
  expect(headers["cache-control"]).toBe("no-store");
  expect(headers["content-security-policy"]).toMatch(/script-src 'self' 'sha256-[^']+'$/);
});

test("hashed code is kept for good and compressed when the browser can read it", async () => {
  const plain = await get("/drills/assets/index-Abc_123.js");
  expect(plain.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
  expect(plain.headers["content-encoding"]).toBeUndefined();
  expect(plain.body.toString()).toBe(code);
  const small = await get("/drills/assets/index-Abc_123.js", { "accept-encoding": "gzip, deflate, br" });
  expect(small.headers["content-encoding"]).toBe("br");
  expect(brotliDecompressSync(small.body).toString()).toBe(code);
  expect(small.headers.etag).not.toBe(plain.headers.etag);
  expect((await get("/drills/assets/index-Abc_123.js", { "accept-encoding": "br;q=0, gzip" })).headers["content-encoding"]).toBe("gzip");
});

test("pieces are checked again after a day, and a changed piece is sent", async () => {
  const first = await get("/drills/pieces/wK.svg");
  expect(first.headers["cache-control"]).toBe("public, max-age=86400, stale-while-revalidate=2592000");
  const etag = String(first.headers.etag);
  expect((await get("/drills/pieces/wK.svg", { "if-none-match": etag })).status).toBe(304);
  await writeFile(join(directory, "pieces/wK.svg"), "<svg>new</svg>");
  const changed = await get("/drills/pieces/wK.svg", { "if-none-match": etag });
  expect([changed.status, changed.body.toString()]).toEqual([200, "<svg>new</svg>"]);
  expect((await get("/drills/fonts/figtree.woff2", { "accept-encoding": "br" })).headers["content-encoding"]).toBeUndefined();
});

test("a missing build file is an uncached 404 and other paths are left alone", async () => {
  const gone = await get("/drills/assets/old-1.js");
  expect([gone.status, gone.headers["cache-control"]]).toEqual([404, "no-store"]);
  expect((await get("/drills/assets/../../package.json")).status).toBe(418);
});

test("without the built page a visitor reads plain words, not a command", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  await rm(join(directory, "index.html"));
  const { status, headers, body } = await get("/games");
  expect([status, headers["content-type"], headers["retry-after"]]).toEqual([503, "text/html; charset=utf-8", "60"]);
  expect(body.toString()).toContain("try again in a minute");
  expect(body.toString()).not.toContain("pnpm");
  expect(log).toHaveBeenCalledWith(expect.stringContaining("pnpm build:web"));
  log.mockRestore();
});

test("the credits name whose work this is, with the licences that ask to come along", async () => {
  const { status, body } = await get("/credits");
  expect(status).toBe(200);
  for (const text of ["Stockfish", "Maia", "Lichess", "not made, checked or approved by Chess.com", "Colin M.L. Burnett",
    "SIL OPEN FONT LICENSE", "Jeff Hlywa", "Effectful Technologies"]) expect(body.toString()).toContain(text);
});
