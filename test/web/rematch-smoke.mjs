// Run after pnpm build:web: node --import tsx test/web/rematch-smoke.mjs
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { Chess } from "chess.js";
import puppeteer from "puppeteer-core";
import { serveDrillWeb } from "../../src/web/serve.ts";

const output = process.env.REMATCH_SMOKE_OUTPUT ?? "/tmp/chess-rivet-rematch";
const liveOrigin = process.env.REMATCH_SMOKE_URL;
const player = process.env.REMATCH_SMOKE_PLAYER ?? "nebleroni";
const token = liveOrigin ? process.env.CHESS_OWNER_TOKEN : "rematch-smoke";
const chrome = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
assert(token, "Set CHESS_OWNER_TOKEN when testing a live server.");
await mkdir(output, { recursive: true });

const api = `/api/players/${encodeURIComponent(player)}`;
const matches = new Map();
const send = (res, code, body) => res.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify(body));
const mock = liveOrigin ? null : createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (req.method === "GET" && await serveDrillWeb(url.pathname, res)) return;
  if (req.headers.authorization !== `Bearer ${token}`) return send(res, 401, { error: "Unauthorized" });
  const path = url.pathname.slice(api.length);
  if (path === "/views/nemesis") {
    return res.writeHead(200, { "content-type": "text/html" }).end(
      '<section><h2>style.json</h2><pre>{"targetPatterns":[{"kind":"missed-threat"}]}</pre></section>',
    );
  }
  if (path === "/views/timeline") return res.end("<h1>Actor timeline</h1>");
  if (path === "/review") {
    assert(matches.has(url.searchParams.get("gameId")?.replace(/^rematch:/, "")));
    return send(res, 200, { review: { phase: "completed" } });
  }
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const input = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null;
  if (path === "/matches" && req.method === "POST") {
    const matchId = String(matches.size + 1);
    const chess = new Chess();
    const state = {
      matchId, playerId: player, ownerColor: input.ownerColor, fen: chess.fen(),
      history: [], status: "ongoing", botThinking: false,
    };
    if (state.ownerColor === "black") {
      const first = chess.move("e2e4");
      state.fen = chess.fen();
      state.history.push({ uci: first.lan, san: first.san, by: "bot", at: Date.now() });
    }
    matches.set(matchId, { state, chess, reject: matchId === "1", listeners: new Set(), polls: 0 });
    return send(res, 200, state);
  }
  const [, id, action] = /^\/matches\/([^/]+)(?:\/([^/]+))?$/.exec(path) ?? [];
  const match = matches.get(id);
  if (!match) return send(res, 404, { error: "Match not found" });
  const { state, chess, listeners } = match;
  const snapshot = () => `event: state\ndata: ${JSON.stringify(state)}\n\n`;
  if (action === "events") {
    if (id === "1") return send(res, 404, { error: "Streaming unavailable in this fixture" });
    res.writeHead(200, { "content-type": "text/event-stream" }).write(snapshot());
    listeners.add(res);
    res.on("close", () => listeners.delete(res));
    return;
  }
  if (!action) match.polls++;
  const play = (uci, by) => {
    const move = chess.move(uci);
    state.history.push({ uci, san: move.san, by, at: Date.now() });
    state.fen = chess.fen();
  };
  if (action === "moves") {
    assert.equal(input.ply, state.history.length);
    assert.ok(input.clientMoveId);
    if (match.reject) {
      match.reject = false;
      await new Promise((resolve) => setTimeout(resolve, 600));
      return send(res, 409, { error: "Move rejected by smoke fixture" });
    }
    play(input.uci, "owner");
    state.botThinking = true;
    setTimeout(() => {
      if (state.status !== "ongoing") return;
      play(state.ownerColor === "white" ? "e7e5" : "g1f3", "bot");
      state.botThinking = false;
      for (const listener of listeners) listener.write(snapshot());
    }, 1400);
  }
  if (action === "resign") Object.assign(state, { status: "resigned", result: state.ownerColor === "white" ? "0-1" : "1-0", botThinking: false });
  return send(res, 200, state);
});

if (mock) await new Promise((resolve) => mock.listen(0, "127.0.0.1", resolve));
const origin = liveOrigin ?? `http://127.0.0.1:${mock.address().port}`;
let browser;
try {
  browser = await puppeteer.launch({ executablePath: chrome, headless: true });
  for (const width of [1280, 390]) {
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.setViewport({ width, height: width === 390 ? 844 : 900, isMobile: width === 390, hasTouch: width === 390 });
    await page.goto(origin + "/drills");
    await page.click('.app-nav a[href="/rematch"]');
    await page.waitForFunction(() => location.pathname === "/rematch");
    await page.$eval("[name=player]", (node, value) => { node.value = value; }, player);
    await page.type("[name=token]", token);
    await page.click("#login button");
    const button = (label) => page.locator(`::-p-xpath(//button[normalize-space(.)=${JSON.stringify(label)}])`);
    const status = (label) => page.waitForFunction((text) => document.querySelector(".rematch-score h2")?.textContent === text, {}, label);
    const cell = (square) => `[data-square="${square}"]`;
    const play = async () => {
      await page.waitForSelector(".board.playable");
      if (width === 390) {
        await page.tap(cell("e7"));
        await page.tap(cell("e5"));
      } else {
        const from = await (await page.$(cell("e2"))).boundingBox();
        const to = await (await page.$(cell("e4"))).boundingBox();
        await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
        await page.mouse.down();
        await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 8 });
        await page.mouse.up();
      }
    };
    await button(width === 390 ? "Black" : "White").click();
    await page.waitForSelector(".board.playable");
    assert.equal(await page.$eval(".board", (board) => board.dataset.flipped), String(width === 390));
    if (mock && width === 1280) {
      await play();
      await status("Sending move…");
      await page.waitForSelector(`${cell("e4")} .board-piece`);
      await page.waitForFunction(() => document.querySelector('[role="alert"]')?.textContent.includes("Move rejected"));
      await page.waitForSelector(`${cell("e2")} .board-piece`);
    }
    await play();
    if (mock) await status("Nemesis is thinking…");
    await page.waitForFunction((mobile) => {
      const rows = document.querySelectorAll(".rematch-moves li");
      if (mobile) return rows[0]?.children[2]?.textContent === "e5" && !!rows[1]?.children[1]?.textContent;
      return rows[0]?.children[1]?.textContent === "e4" && !!rows[0].children[2]?.textContent;
    }, {}, width === 390);
    await status("Your move");
    if (mock) {
      const match = matches.get(width === 1280 ? "1" : "2");
      assert.equal(match.polls > 0, width === 1280);
    }
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const playing = join(output, `rematch-${width}-playing.png`);
    await page.screenshot({ path: playing, fullPage: true });
    await button("Resign").click();
    await button("Confirm resignation").click();
    await status("Nemesis won");
    const review = '.rematch a[href*="/views/timeline"]';
    await page.waitForSelector(review, { timeout: 90_000 });
    const finished = join(output, `rematch-${width}-finished.png`);
    await page.screenshot({ path: finished, fullPage: true });
    await page.click(review);
    const frame = await page.waitForSelector("iframe[srcdoc]");
    const reviewFrame = await frame.contentFrame();
    await reviewFrame.waitForSelector("h1");
    assert.equal(await reviewFrame.$eval("h1", (heading) => heading.textContent), "Actor timeline");
    await button("Close view").click();
    await page.click('.rematch a[href$="/views/nemesis"]');
    const profileFrame = await (await page.waitForSelector("iframe[srcdoc]")).contentFrame();
    await profileFrame.waitForSelector(mock ? "pre" : "h1");
    await page.click('.app-nav a[href="/drills"]');
    await page.waitForFunction(() => location.pathname === "/drills");
    assert.deepEqual(errors, []);
    await page.close();
    console.log(playing, finished);
  }
} finally {
  await browser?.close();
  mock?.close();
}
