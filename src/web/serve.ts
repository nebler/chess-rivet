import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { brotliCompress, constants, gzip } from "node:zlib";

const buildRoot = process.env.CHESS_WEB_BUILD_DIR ?? fileURLToPath(new URL("../../.data/drill-web/", import.meta.url));
const types: Record<string, string> = {
  html: "text/html; charset=utf-8", js: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8", svg: "image/svg+xml", woff2: "font/woff2",
};
const pack = {
  br: (body: Buffer) => promisify(brotliCompress)(body, { params: { [constants.BROTLI_PARAM_QUALITY]: 9 } }),
  gzip: promisify(gzip),
};
/** Each build file is read and compressed once, until a rebuild changes it. */
const bodies = new Map<string, { etag: string; body: Promise<Buffer> }>();

export async function serveDrillWeb(path: string, response: ServerResponse) {
  const match = /^\/drills\/(assets\/[\w-]+\.(?:js|css)|pieces\/[wb][KQRBNP]\.svg|fonts\/[\w-]+\.woff2)$/.exec(path);
  const target = ["/", "/games", "/drills", "/rematch", "/progress", "/nemesis", "/timeline", "/analysis", "/review", "/wall"].includes(path) ? "index.html" : match?.[1];
  if (!target) return false;
  const file = resolve(buildRoot, target);
  const type = types[target.split(".").at(-1)!]!;
  try {
    const { size, mtimeMs } = await stat(file);
    const accepted = String(response.req?.headers["accept-encoding"] ?? "");
    const encoding = target.endsWith(".woff2") ? null : /\bbr\b(?!;q=0)/.test(accepted) ? "br" : /\bgzip\b(?!;q=0)/.test(accepted) ? "gzip" : null;
    const etag = `"${size.toString(36)}-${Math.round(mtimeMs).toString(36)}${encoding ? "-" + encoding : ""}"`;
    const headers = {
      "content-type": type, "x-content-type-options": "nosniff",
      ...(encoding !== null && { "content-encoding": encoding }),
      vary: "accept-encoding",
    };
    if (target === "index.html") {
      const html = await readFile(file);
      // The page's one inline script applies the saved theme before first paint; allow exactly it.
      response.writeHead(200, { ...headers, "cache-control": "no-store", "content-security-policy": policy(inlineScriptHashes(html.toString("utf8"))) });
      response.end(encoding ? await pack[encoding](html) : html);
      return true;
    }
    // Build assets carry a hash of their content in the name, so a browser never has to ask again
    // and can keep the compiled script too. Pieces and fonts keep their names: check them
    // once a day, after showing the ones the browser has. A daily visit must not wait for that check.
    const cached = { ...headers, etag, "content-security-policy": policy(),
      "cache-control": target.startsWith("assets/") ? "public, max-age=31536000, immutable" : "public, max-age=86400, stale-while-revalidate=2592000" };
    if (response.req?.headers["if-none-match"] === etag) {
      response.writeHead(304, cached).end();
      return true;
    }
    const key = target + (encoding ?? "");
    let entry = bodies.get(key);
    if (entry?.etag !== etag) {
      entry = { etag, body: readFile(file).then(body => encoding ? pack[encoding](body) : body) };
      bodies.set(key, entry);
      entry.body.catch(() => bodies.delete(key));
    }
    const body = await entry!.body;
    response.writeHead(200, { ...cached, "content-length": body.length });
    response.end(body);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    response.writeHead(404, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" });
    response.end("Chess Rivet web build missing. Run pnpm build:web.");
  }
  return true;
}

function policy(scripts: readonly string[] = []) {
  return "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; form-action 'none'"
    + (scripts.length ? `; script-src 'self' ${scripts.join(" ")}` : "");
}

function inlineScriptHashes(html: string) {
  return [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)]
    .map(([, code]) => `'sha256-${createHash("sha256").update(code!, "utf8").digest("base64")}'`);
}
