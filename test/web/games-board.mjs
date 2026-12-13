// Games hero and game review boards: their reply drawn on the position, and the three-step replay.
// Run after a web build: node --import tsx test/web/games-board.mjs
// (CHESS_WEB_BUILD_DIR may point at a private build; GAMES_BOARD_OUTPUT sets the screenshot folder.)
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { Chess } from "chess.js";
import puppeteer from "puppeteer-core";
import { serveDrillWeb } from "../../src/web/serve.ts";

const output = process.env.GAMES_BOARD_OUTPUT ?? "/tmp/chess-rivet-games";
const chrome = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const player = "boardsmoke";
const token = "games-board";
await mkdir(output, { recursive: true });

const step = (fen, uci) => {
  const move = new Chess(fen).move(uci);
  return { uci: move.lan, san: move.san, from: move.from, to: move.to, fen: move.after };
};
const pgnFrom = (fen, moves) => {
  const chess = new Chess(fen);
  for (const move of moves) chess.move(move);
  return chess.pgn();
};
const evidence = (fen, played, punish, extra = {}) => ({
  bestLine: [], punishLine: punish ? [step(new Chess(fen).move(played).after, punish)] : [],
  cpBefore: 0, cpAfter: -300, mateBefore: null, mateAfter: null, classifierVersion: "smoke", ...extra,
});
const base = { revisionId: "r", pgnHash: "hash", profileId: "p", tags: [], patternKey: "k", beforeWin: 62, afterWin: 18, drop: 44 };

// White leaves a knight en prise: dxe5 takes it (and the game followed the engine).
const captureFen = "rnbqkbnr/ppp2ppp/3p4/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 0 3";
const captureGame = { gameId: "capture", pgnHash: "hash", pgn: pgnFrom(new Chess().fen(), ["e4", "e5", "Nf3", "d6", "Nxe5", "dxe5"]),
  opponent: "Rival", opponentRating: 1500, myRating: 1480, playedAt: 1_700_000_000, importedAt: 1, color: "white",
  result: "loss", opening: "Philidor Defense", reviewPhase: "completed", momentCount: 1, url: "" };
const captureMoment = { ...base, momentId: "cap", gameId: "capture", ply: 4, moveNumber: 3, kind: "blunder",
  fen: captureFen, playedUci: "f3e5", playedSan: "Nxe5", bestUci: "b1c3", bestSan: "Nc3", evidence: evidence(captureFen, "f3e5", "d6e5") };

// Black underpromotes and misses the Nf6+ fork: a practice position, so the reply starts hidden.
const forkFen = "4k3/3q4/8/8/4N3/8/7p/4K3 b - - 0 14";
const forkGame = { ...captureGame, gameId: "fork", pgn: pgnFrom(forkFen, ["h2h1n", "e4d6"]), color: "black", opponent: "Forker", playedAt: 1_690_000_000 };
const forkMoment = { ...base, momentId: "fork-m", gameId: "fork", ply: 0, moveNumber: 14, kind: "missed-threat", motif: ["fork"],
  fen: forkFen, playedUci: "h2h1n", playedSan: "h1=N", bestUci: "h2h1q", bestSan: "h1=Q+",
  evidence: evidence(forkFen, "h2h1n", "e4f6", { bestLine: [step(forkFen, "h2h1q")], threat: { square: "f6", uci: "e4f6" } }) };
// A second turning point with a broken position must not take the page down.
const brokenMoment = { ...forkMoment, momentId: "broken", ply: 9, moveNumber: 19, fen: "not a fen", drop: 10 };

const reviews = {
  capture: { game: captureGame, review: { phase: "completed" }, moments: [captureMoment], timeline: [] },
  fork: { game: forkGame, review: { phase: "completed" }, moments: [forkMoment, brokenMoment], timeline: [] },
};
const counts = { gamesReviewed: 2, moments: 2, byKind: {}, byMotif: { fork: 1 } };
const api = `/api/players/${player}`;
const send = (res, body) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body));
const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (req.method === "GET" && await serveDrillWeb(url.pathname, res)) return;
  if (req.headers.authorization !== `Bearer ${token}`) return res.writeHead(401).end("{}");
  const path = url.pathname.slice(api.length);
  if (path === "/import-progress" || path === "/import") return send(res, { playerId: player, gamesFound: 2, gamesReviewed: 2,
    gamesFailed: 0, archivesFound: 1, backfillPending: false, discoveryStatus: "complete", indexFailure: null, etaSeconds: 0 });
  if (path === "/games") return send(res, { games: [captureGame, forkGame] });
  if (path === "/progress") return send(res, { playerId: player, totals: counts, lastGames: { limit: 10, ...counts }, previous: counts, weekly: [] });
  if (path === "/review") return send(res, reviews[url.searchParams.get("gameId")]);
  res.writeHead(404).end("{}");
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;

const browser = await puppeteer.launch({ executablePath: chrome, headless: true });
try {
  for (const [width, reduced] of [[1280, false], [390, true]]) {
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: reduced ? "reduce" : "no-preference" }]);
    await page.setViewport({ width, height: 900, isMobile: width === 390, hasTouch: width === 390 });
    await page.goto(origin + "/games");
    await page.waitForSelector("#login", { visible: true });
    await page.$eval("[name=player]", (node, value) => { node.value = value; }, player);
    await page.$eval("[name=token]", (node, value) => { node.value = value; }, token);
    await page.click("#login button");

    // Hero: the capture is drawn at once, naming both sides.
    await page.waitForSelector(".latest-review .story .an-stage");
    const hero = ".latest-review .story";
    assert.equal(await page.$eval(".latest-review .statement", n => n.textContent), "That let their pawn take your knight.");
    assert.equal(await page.$eval(`${hero} .story-detail`, n => n.textContent), "Their pawn took your knight on e5 (dxe5).");
    assert.equal(await page.$eval(hero, n => n.dataset.consequence), "capture");
    assert.equal(await page.$eval(hero, n => n.dataset.step), "played");
    assert.equal((await page.$$(`${hero} .an-arrow.t-threat`)).length, 1);
    assert.equal((await page.$$(`${hero} .an-ring.t-threat`)).length, 1);
    assert.match(await page.$eval(`${hero} .an-stage`, n => n.getAttribute("aria-label")), /Arrow: their dxe5 from d6 to e5/);
    assert(await page.$(`.latest-review a[href^="/timeline?gameId=capture"]`), "review link stays");
    assert(await page.$(".game-row"), "history stays");
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "no sideways scroll on Games");
    await page.$eval(hero, n => n.scrollIntoView({ block: "center" }));
    await page.screenshot({ path: join(output, `games-hero-${width}.png`), fullPage: false });

    // Replay: before → your move → their reply, ending on the reply.
    await page.click(`${hero} .story-replay`);
    await page.waitForFunction((sel) => document.querySelector(sel)?.dataset.step === "before", {}, hero);
    await page.waitForFunction((sel) => document.querySelector(sel)?.dataset.step === "reply", { timeout: 5000 }, hero);
    assert.equal(await page.$eval(`${hero} [data-step="reply"][aria-pressed="true"]`, n => n.textContent), "dxe5");
    assert.match(await page.$eval(`${hero} .an-stage`, n => n.getAttribute("aria-label")), /After their dxe5/);
    await page.click(`${hero} [data-step="before"]`);
    assert.equal(await page.$eval(hero, n => n.dataset.step), "before");
    assert.equal((await page.$$(`${hero} .an-arrow, ${hero} .an-ring`)).length, 0);

    // Game review: the practice fork stays hidden until asked, and the broken card degrades.
    await page.goto(origin + "/timeline?gameId=fork");
    await page.waitForSelector(".report-moment .story");
    const card = "#moment-1 .story";
    assert.equal(await page.$eval(card, n => n.dataset.guarded), "true");
    assert.equal((await page.$$(`${card} .an-arrow, ${card} .an-knight-arrow, ${card} .an-ring`)).length, 0);
    assert.doesNotMatch(await page.$eval("#moment-1", n => n.textContent), /Nf6|h1=Q/);
    assert.match(await page.$eval("#moment-1", n => n.textContent), /You played h1=N/);
    assert(await page.$('#moment-1 a[href="/drills?moment=fork-m"]'), "practice link stays");
    assert(await page.$('#moment-1 a[href^="/analysis?"]'), "analysis replay link stays");
    assert(await page.$('#moment-1 a[href^="/games"]'), "history link stays");
    assert.equal(await page.$eval("#moment-2 .story-unavailable", n => n.textContent), "Position unavailable.");
    await page.$eval(card, n => n.scrollIntoView({ block: "center" }));
    await page.screenshot({ path: join(output, `review-guarded-${width}.png`) });
    await page.click(`${card} [data-step="reply"]`);
    assert.equal(await page.$eval(card, n => n.dataset.guarded), "revealed");
    assert.equal(await page.$eval(`${card} .story-detail`, n => n.textContent),
      "Their knight could move from e4 to f6 with check, attacking your king on e8 and your queen on d7 at once (Nf6+). In the game they played Nd6+.");
    assert.equal((await page.$$(`${card} .an-ring.t-threat`)).length, 2);
    assert.equal((await page.$$(`${card} .an-knight-arrow.t-threat`)).length, 2, "the knight reaches both targets");
    await page.click(`${card} [data-step="played"]`);
    assert.equal((await page.$$(`${card} .an-knight-arrow.t-threat`)).length, 1, "the threat arrow on the position after your move");
    assert.equal((await page.$$(`${card} .an-ring.t-threat`)).length, 2);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "no sideways scroll on the review");
    await page.screenshot({ path: join(output, `review-revealed-${width}.png`) });
    assert.deepEqual(errors, []);
    await page.close();
    console.log(`Games board smoke passed at ${width}px${reduced ? " (reduced motion)" : ""}.`);
  }
} finally {
  await browser.close();
  server.close();
}
