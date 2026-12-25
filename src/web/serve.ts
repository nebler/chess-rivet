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
  if (path === "/credits") {
    sendPage(response, 200, "Credits", await credits());
    return true;
  }
  const match = /^\/drills\/(assets\/[\w-]+\.(?:js|css)|pieces\/[wb][KQRBNP]\.svg|fonts\/[\w-]+\.woff2)$/.exec(path);
  const target = ["/", "/games", "/drills", "/rematch", "/progress", "/nemesis", "/timeline", "/analysis", "/review", "/wall"].includes(path) ? "index.html" : match?.[1];
  if (!target) return false;
  const file = resolve(buildRoot, target);
  const type = types[target.split(".").at(-1)!]!;
  const shared = { "x-content-type-options": "nosniff", "referrer-policy": "same-origin", "cross-origin-resource-policy": "same-origin" };
  try {
    const { size, mtimeMs } = await stat(file);
    const accepted = String(response.req?.headers["accept-encoding"] ?? "");
    const encoding = target.endsWith(".woff2") ? null : /\bbr\b(?!;q=0)/.test(accepted) ? "br" : /\bgzip\b(?!;q=0)/.test(accepted) ? "gzip" : null;
    const etag = `"${size.toString(36)}-${Math.round(mtimeMs).toString(36)}${encoding ? "-" + encoding : ""}"`;
    const headers = {
      "content-type": type, ...shared,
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
    if (target === "index.html") {
      console.error("chess-rivet: the web app is not built. Run pnpm build:web.");
      sendPage(response, 503, "Chess Sense is being updated", "Please try again in a minute.");
      return true;
    }
    response.writeHead(404, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" });
    response.end("Chess Rivet web build missing. Run pnpm build:web.");
  }
  return true;
}

const source = (path: string) => readFile(new URL(path, import.meta.url), "utf8");
const escape = (text: string) => text.replace(/[&<>]/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[char]!);
const at = (url: string, name: string) => `<a class="in" href="${url}" rel="noreferrer">${name}</a>`;
/** Whose work the app stands on. The licences of what a browser downloads ask for their text to come along. */
async function credits() {
  const texts = await Promise.all([
    ["Chess pieces", "./public/pieces/LICENSE.txt"], ["Figtree font", "./public/fonts/OFL.txt"],
    ["chess.js", "../../node_modules/chess.js/LICENSE"], ["Effect", "../../node_modules/effect/LICENSE"],
  ].map(async ([name, path]) => `<details><summary>Licence: ${name}</summary><pre>${escape(await source(path!).catch(() => "See the project's own page."))}</pre></details>`));
  return `Chess Sense is not made, checked or approved by Chess.com or Lichess.</p><ul>
<li>Games come from the public data of ${at("https://www.chess.com/news/view/published-data-api", "Chess.com")}. Chess.com is a trademark of its owner.</li>
<li>Puzzles and opening names come from ${at("https://database.lichess.org/", "Lichess")}, given to everybody (CC0).</li>
<li>Your games are checked by ${at("https://github.com/official-stockfish/Stockfish", "Stockfish")} (GPL-3.0).</li>
<li>Nemesis plays its moves with ${at("https://github.com/CSSLab/maia-chess", "Maia")} by the University of Toronto's CSSLab (GPL-3.0), run by ${at("https://github.com/LeelaChessZero/lc0", "Leela Chess Zero")} (GPL-3.0 or later).</li>
<li>The pieces were drawn by ${at("https://commons.wikimedia.org/wiki/Category:SVG_chess_pieces", "Colin M.L. Burnett")} (BSD).</li>
<li>The letters are ${at("https://github.com/erikdkennedy/figtree", "Figtree")} by Erik Kennedy (SIL Open Font License).</li>
<li>Made with ${at("https://github.com/rivet-dev/rivet", "Rivet")}, ${at("https://github.com/jhlywa/chess.js", "chess.js")} and ${at("https://github.com/Effect-TS/effect", "Effect")}.</li>
</ul>${texts.join("")}<p>`;
}

/** A page of its own for when the app can't show one: plain words and a way on. */
export function sendPage(response: ServerResponse, status: number, title: string, text: string) {
  response.writeHead(status, {
    "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
    ...(status === 503 && { "retry-after": "60" }),
  });
  response.end(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · Chess Sense</title><style>
:root{color-scheme:light dark;--page:#f7f9fb;--ink:#18213a;--soft:#494f61}
@media (prefers-color-scheme:dark){:root{--page:#111b2e;--ink:#e7ecf4;--soft:#b8bec9}}
body{margin:0;min-height:100svh;display:grid;align-content:center;justify-items:center;padding:24px;box-sizing:border-box;background:var(--page);color:var(--ink);font:17px/1.5 system-ui,sans-serif}
h1{font-size:28px;line-height:1.2;margin:0 0 8px}p{margin:0 0 20px;color:var(--soft)}
main{max-width:640px;min-width:0}a{display:inline-flex;align-items:center;min-height:44px;color:inherit;font-weight:600;text-underline-offset:5px}
a.in{display:inline}ul{padding-left:20px;margin:0 0 20px}li{margin:0 0 10px}summary{min-height:44px;line-height:44px;cursor:pointer}pre{white-space:pre-wrap;overflow-wrap:anywhere;font-size:13px}
</style><main><h1>${title}</h1><p>${text}</p><a href="/">Go to Chess Sense</a></main></html>`);
}

function policy(scripts: readonly string[] = []) {
  return "default-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"
    + (scripts.length ? `; script-src 'self' ${scripts.join(" ")}` : "");
}

function inlineScriptHashes(html: string) {
  return [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)]
    .map(([, code]) => `'sha256-${createHash("sha256").update(code!, "utf8").digest("base64")}'`);
}
