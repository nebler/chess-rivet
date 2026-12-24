// How a session ends: the Nemesis game stays on screen, the clock never throws you off a page, and Today says "done".
// Run after a build: node --import tsx test/web/today-session.mjs   (CHESS_WEB_BUILD_DIR may point at a private build.)
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { Chess } from "chess.js";
import puppeteer from "puppeteer-core";
import { serveDrillWeb } from "../../src/web/serve.ts";

const output = process.env.TODAY_OUTPUT ?? "/tmp/chess-rivet-today";
await mkdir(output, { recursive: true });
const chrome = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const minute = 60_000, api = "/api/players/fixture";
const blocks = [{ phase: "play", duration: 10 * minute }, { phase: "wrap", duration: 2 * minute }];
const session = left => ({ blocks, index: 0, left, paused: false, started: Date.now(), solved: 0, missed: 3, attempted: [],
  warmRight: 0, warmDone: 0, warmMs: 0, matchId: "m1" });
const warm = [{ start: "4k3/8/3b4/8/8/2N5/8/4K3 b - - 0 7", fen: "4k3/8/8/8/1b6/2N5/8/4K3 w - - 0 8", from: "d6", to: "b4", san: "Bb4", targets: ["c3"] }];
const plan = { pending: false, player: "fixture", warm, queue: [], lesson: null, cue: "hangingPiece",
  // The knight on c3 is under attack. Kf2 leaves it there.
  habit: { games: 3, of: 10, example: { gameId: "g", ply: 14, fen: "4k3/8/8/8/1b6/2N5/8/4K3 w - - 0 8", san: "Kf2", line: ["Bxc3"], moveNumber: 8, opponent: "rival", clear: 2 } }, due: 0, active: [],
  recent: { count: 0 }, ownPractice: null };
let book, match;
const reset = left => {
  book = { writer: "fixture", sequence: 1, base: "", value: { days: [], scores: {}, session: session(left) } };
  const chess = new Chess();
  match = { matchId: "m1", playerId: "fixture", ownerColor: "white", fen: chess.fen(), nemesisCommit: null, plan: null,
    history: [], status: "ongoing", botThinking: false };
};
const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost"), path = url.pathname.slice(api.length);
  const send = (value, status = 200) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value));
  if (req.method === "GET" && await serveDrillWeb(url.pathname === "/today" ? "/" : url.pathname, res)) return;
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const input = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null;
  if (path === "/today/state") {
    if (input?.book) book = input.book;
    return send({ book });
  }
  if (path === "/today") return send(plan);
  if (path === "/matches/m1/resign") {
    Object.assign(match, { status: "resigned", result: "0-1", importStatus: { state: "imported" } });
    return send(match);
  }
  if (path === "/matches/m1") return send(match);
  return send({ error: "Not in this fixture" }, 404);
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await puppeteer.launch({ executablePath: chrome, headless: true });
try {
  for (const width of [1280, 390]) {
    const context = await browser.createBrowserContext(), page = await context.newPage(), errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.setViewport({ width, height: width === 390 ? 844 : 900 });
    const text = selector => page.$eval(selector, node => node.textContent);
    const button = label => page.waitForSelector(`::-p-xpath(//button[normalize-space()=${JSON.stringify(label)}])`, { visible: true });
    const shot = name => page.screenshot({ path: join(output, `${name}-${width}.png`) });

    // A page outside the session: the clock rests and nobody is sent away.
    reset(1500);
    await page.goto(origin + "/progress");
    await page.$eval("[name=player]", node => { node.value = "fixture"; });
    await page.$eval("[name=token]", node => { node.value = "secret"; });
    await page.click("#login button");
    await page.waitForSelector(".today-bar");
    assert.equal(await text(".today-bar"), "Back to your session");
    await new Promise(resolve => setTimeout(resolve, 2500));
    assert.equal(new URL(page.url()).pathname, "/progress");
    assert.equal(book.value.session.left, 1500, "looking around costs no session time");

    // The time of a step runs out on Today: the board stays until the player moves on.
    reset(1500);
    book.value.session.blocks = [{ phase: "warm", duration: 2 * minute }, ...blocks];
    delete book.value.session.matchId;
    await page.evaluate(() => localStorage.clear());
    await page.goto(origin + "/today");
    await page.waitForFunction(() => document.querySelector(".today-bar")?.textContent.includes("Time’s up"));
    assert(await page.$(".today-prompt h2"));
    await (await button("Next step")).click();
    await page.waitForFunction(() => location.pathname === "/rematch");
    reset(1500);
    await page.evaluate(() => localStorage.clear());

    // The game ends: its last position stays until the player moves on.
    await page.evaluate(() => sessionStorage.setItem("chess-rivet:rematch:fixture", "m1"));
    await page.goto(origin + "/rematch");
    await (await button("Resign")).click();
    await (await button("Confirm resignation")).click();
    await button("Wrap up");
    await page.waitForSelector(".match-result");
    await new Promise(resolve => setTimeout(resolve, 2000));
    assert.equal(new URL(page.url()).pathname, "/rematch", "the result stays on screen, also after the clock's time");
    assert.equal(await text(".today-bar strong, .today-bar a"), "Game over");
    assert.equal(book.value.session.finishedGame, "rematch:m1");
    await shot("game-over");

    // Wrap up closes the session: one screen with one thing for the next game and the board that shows it.
    await (await button("Wrap up")).click();
    await page.waitForFunction(() => location.pathname === "/today");
    await page.waitForSelector(".today-done", { timeout: 8000 }).catch(async error => {
      throw new Error("No closing screen: " + await text("main") + " " + errors.join(" "), { cause: error });
    });
    assert.equal(await text(".today-done"), "Done for today3 to try again tomorrow");
    assert.equal(await text(".today-prompt h2"), "Before you move, check which of your pieces is under attack.");
    assert.equal(book.value.session, undefined);
    assert.equal(book.value.last.finishedGame, "rematch:m1");
    await button("▶ Show again");
    assert(await page.$(".today-prompt p") && (await text(".today-prompt p")).includes("knight"), "the replay ends with the reason");
    await page.reload();
    await page.waitForSelector(".today-done");
    assert.equal(await page.$(".today-bar"), null);
    await shot("done");
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.deepEqual(errors, []);
    await context.close();
  }
  console.log("today session: ok");
} finally {
  await browser.close();
  server.closeAllConnections();
  server.close();
}
