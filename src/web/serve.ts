import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const buildRoot = process.env.CHESS_WEB_BUILD_DIR ?? fileURLToPath(new URL("../../.data/drill-web/", import.meta.url));
const types: Record<string, string> = {
  html: "text/html; charset=utf-8", js: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8", svg: "image/svg+xml", woff2: "font/woff2",
};

export async function serveDrillWeb(path: string, response: ServerResponse) {
  const match = /^\/drills\/(assets\/[\w-]+\.(?:js|css)|pieces\/[wb][KQRBNP]\.svg|fonts\/[\w-]+\.woff2)$/.exec(path);
  const target = ["/", "/games", "/drills", "/rematch", "/progress", "/nemesis", "/timeline", "/analysis", "/review"].includes(path) ? "index.html" : match?.[1];
  if (!target) return false;
  const body = await readFile(resolve(buildRoot, target)).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  // The page's one inline script applies the saved theme before first paint; allow exactly it.
  const scripts = target === "index.html" && body ? inlineScriptHashes(body.toString("utf8")) : [];
  response.writeHead(body ? 200 : 404, {
    "content-type": body ? types[target.split(".").at(-1)!]! : "text/plain; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; form-action 'none'"
      + (scripts.length ? `; script-src 'self' ${scripts.join(" ")}` : ""),
  });
  response.end(body ?? "Chess Rivet web build missing. Run pnpm build:web.");
  return true;
}

function inlineScriptHashes(html: string) {
  return [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)]
    .map(([, code]) => `'sha256-${createHash("sha256").update(code!, "utf8").digest("base64")}'`);
}
