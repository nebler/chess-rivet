// How a session ends: the Nemesis game stays on screen, the clock never throws you off a page, and Today says "done".
// Run after a build: node --import tsx test/web/today-session.mjs   (CHESS_WEB_BUILD_DIR may point at a private build.)
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { Chess } from "chess.js";
import puppeteer from "puppeteer-core";
import { captureExchange } from "../../src/domain/threats.ts";
import { serveDrillWeb } from "../../src/web/serve.ts";
import { book as openings } from "./openings-fixture.mjs";

const output = process.env.TODAY_OUTPUT ?? "/tmp/chess-rivet-today";
await mkdir(output, { recursive: true });
const chrome = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const minute = 60_000, api = "/api/players/fixture";
const blocks = [{ phase: "play", duration: 10 * minute }, { phase: "wrap", duration: 2 * minute }];
const session = left => ({ blocks, index: 0, left, paused: false, started: Date.now(), solved: 0, missed: 3, attempted: [],
  warmRight: 0, warmDone: 0, warmMs: 0, matchId: "m1" });
// One game of the player's own. The warm-up finds its boards in it.
const sans = "d4 d5 c4 e6 Nc3 Nf6 Bg5 Be7 e3 O-O Nf3 Nbd7 Rc1 c6 Bd3 dxc4 Bxc4 Nd5 Bxe7 Qxe7 O-O Nxc3 Rxc3 e5 dxe5 Nxe5 Nxe5 Qxe5 f4 Qe4 Qe2 Bf5 Bd3 Qd5 e4 Qd4+ Kh1 Rfe8 Rc4 Qd7 exf5 Rxe2 Bxe2 Re8 Bf3 Qd2".split(" ");
const warm = { games: ["white", "black"].map(color => ({ color, sans })), avoid: [], rating: 1300 };
const plan = { pending: false, selection: "blitz", kinds: ["blitz"], player: "fixture", warm, queue: [], lesson: null, lines: [], cue: "hangingPiece",
  // The knight on c3 is under attack. Kf2 leaves it there.
  habit: { games: 3, of: 10, example: { gameId: "g", ply: 14, fen: "4k3/8/8/8/1b6/2N5/8/4K3 w - - 0 8", san: "Kf2", line: ["Bxc3"], moveNumber: 8, opponent: "rival", clear: 2 } }, due: 0, active: [],
  recent: { count: 0 }, ownPractice: null };
// An opening line that comes back today.
const line = { moves: ["e2e4", "e7e5", "g1f3", "b8c6", "f1c4", "f8c5", "c2c3"], color: "white", name: "Italian Game: Classical Variation", at: Date.now() - 1000, due: true };
let book, match;
const reset = left => {
  book = { writer: "fixture", sequence: 1, base: "", value: { days: [], session: session(left) } };
  const chess = new Chess();
  match = { matchId: "m1", playerId: "fixture", ownerColor: "white", fen: chess.fen(), nemesisCommit: null, plan: null,
    history: [], status: "ongoing", botThinking: false };
};
const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost"), path = url.pathname.slice(api.length);
  const send = (value, status = 200) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value));
  if (req.method === "GET" && await serveDrillWeb(url.pathname === "/today" ? "/" : url.pathname, res)) return;
  if (url.pathname.startsWith("/api/openings")) { const reply = openings(url); return reply ? send(reply) : send({}, 404); }
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const input = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null;
  if (path === "/today/state") {
    if (input?.book) book = input.book;
    return send({ book });
  }
  if (path === "/openings/lines") {
    if (input) plan.lines = [];
    return send({ lines: input ? [{ ...line, due: false, at: Date.now() + 3 * 86_400_000 }] : plan.lines });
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

    // The warm-up starts where the rating says, follows the answers, and is remembered with the session.
    reset(120 * 1000);
    // Saved before the warm-up had steps.
    book.value.scores = { 20000: "2.5" };
    book.value.session.blocks = [{ phase: "warm", duration: 2 * minute }, ...blocks];
    delete book.value.session.matchId;
    await page.evaluate(() => localStorage.clear());
    await page.goto(origin + "/today");
    // What stands on the board and in the question is all the solver knows.
    const ask = async () => {
      await page.waitForSelector(".today-exercise .an-key");
      const seen = await page.evaluate(() => ({ title: document.querySelector(".today-prompt h2").textContent,
        line: [...document.querySelectorAll(".today-line li")].map(item => item.textContent), first: document.querySelector(".today-line li")?.dataset.color,
        pieces: [...document.querySelectorAll(".an-key")].map(key => key.dataset.label.split(" ")).filter(([, color]) => color !== "empty") }));
      const board = new Chess();
      board.clear();
      for (const [square, color, name] of seen.pieces) board.put({ color: color[0], type: name === "knight" ? "n" : name[0] }, square);
      const end = new Chess(board.fen().split(" ")[0] + " " + seen.first + " - - 0 20");
      for (const san of seen.line) end.move(san);
      const won = [...new Set(end.moves({ verbose: true }).filter(m => m.captured && captureExchange(end, m) > 0).map(m => m.to))];
      return { ...seen, won };
    };
    const nothing = () => page.evaluate(() => [...document.querySelectorAll(".today-prompt button")].find(b => b.textContent === "Nothing").click());
    const answer = square => square ? page.click(`.an-key[data-square="${square}"]`) : nothing();
    let question = await ask();
    assert.equal(question.line.length, 1, "1300 starts one move ahead");
    assert.match(question.title, /^What can (you|they) win after this\?$/);
    assert(question.won.length < 2, "one answer at most");
    await shot("warm-up");
    await answer(question.won[0]);
    assert.match(await text(".today-prompt h2"), /^Right/);
    // A right answer goes on by itself, one move further.
    await page.waitForFunction(() => document.querySelectorAll(".today-line li").length === 2 && document.querySelector(".an-key"));
    question = await ask();
    if (question.won.length) await nothing(); else await answer("a1");
    assert.match(await text(".today-prompt h2"), /^(No, look at|Nothing this time)/);
    await button("Next");
    await new Promise(resolve => setTimeout(resolve, 2500));
    assert.equal(await page.$(".an-key"), null, "a miss stays until it was looked at");
    assert.equal(book.value.warm.step, 3);
    assert.equal(book.value.warm.found, true);
    assert.equal(book.value.warm.seen.length, 2);
    assert.equal(book.value.session.warmRight + " of " + book.value.session.warmDone, "1 of 2");
    assert.equal(book.value.scores, undefined);

    // Leaving saves the session, so leave before the next one is set up.
    await page.goto(origin + "/progress");
    reset(1500);
    await page.evaluate(() => localStorage.clear());

    // An opening line that comes back is a step of its own, on the page where lines are played.
    plan.lines = [line];
    reset(120 * 1000);
    book.value.session.blocks = [{ phase: "line", duration: 3 * minute }, ...blocks];
    delete book.value.session.matchId;
    await page.goto(origin + "/today");
    await page.waitForFunction(() => document.querySelector(".today-prompt h2")?.textContent === "Italian Game: Classical Variation");
    await shot("line");
    await Promise.all([page.waitForNavigation(), page.click(".today-prompt a")]);
    await page.waitForSelector(".today-bar time");
    assert.match(await text(".today-bar"), /^Opening line/);
    for (const uci of ["e2e4", "g1f3", "f1c4", "c2c3"]) {
      await page.waitForFunction(() => document.querySelector(".line-prompt h2")?.textContent === "What do you play?" && document.querySelector(".personal-board .an-key"));
      for (const square of [uci.slice(0, 2), uci.slice(2)]) { await page.focus(`.personal-board .an-key[data-square="${square}"]`); await page.keyboard.press("Enter"); }
      await page.waitForFunction(() => document.querySelector(".line-prompt h2")?.textContent !== "What do you play?");
    }
    await page.waitForFunction(() => document.querySelector(".today-bar strong")?.textContent === "Line done");
    assert.match(await text(".line-prompt"), /comes back in 3 days/);
    await shot("line-done");
    await (await button("Next step")).click();
    await page.waitForFunction(() => location.pathname === "/rematch");
    assert.equal(book.value.session.lines, 1);
    await page.goto(origin + "/progress");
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
// A timer of the browser library would keep the process open for minutes.
process.exit(0);
