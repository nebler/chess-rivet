// The merged Games board keeps solutions private until an explicit reveal.
// Run after a web build: node --import tsx test/web/games-board.mjs
// (CHESS_WEB_BUILD_DIR may point at a private build; GAMES_BOARD_OUTPUT sets the screenshot folder.)
import { reviewFixture } from "./review-fixture.mjs";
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

// The same mistake, saved as a practice position.
const waitingGame = { ...captureGame, gameId: "waiting", playedAt: 1_685_000_000 };
const waitingMoment = { ...captureMoment, momentId: "wait", gameId: "waiting",
  evidence: { ...captureMoment.evidence, tacticalLesson: true, bestLine: [step(captureFen, "b1c3")] } };

// Black underpromotes and misses the Nf6+ fork: a practice position, so the reply starts hidden.
const forkFen = "4k3/3q4/8/8/4N3/8/7p/4K3 b - - 0 14";
const forkGame = { ...captureGame, gameId: "fork", pgn: pgnFrom(forkFen, ["h2h1n", "e4d6"]), color: "black", opponent: "Forker", playedAt: 1_690_000_000 };
const forkMoment = { ...base, momentId: "fork-m", gameId: "fork", ply: 0, moveNumber: 14, kind: "missed-threat", motif: ["fork"],
  fen: forkFen, playedUci: "h2h1n", playedSan: "h1=N", bestUci: "h2h1q", bestSan: "h1=Q+",
  evidence: evidence(forkFen, "h2h1n", "e4f6", { bestLine: [step(forkFen, "h2h1q")], threat: { square: "f6", uci: "e4f6" },
    explanation: ["Your king and queen stood a knight's jump apart.", "Their knight lands on f6 with check."] }) };
// A second turning point with a broken position must not take the page down.
const brokenMoment = { ...forkMoment, momentId: "broken", ply: 9, moveNumber: 19, fen: "not a fen", drop: 10 };

const clean = { ...captureGame, gameId: "clean", playedAt: 1_680_000_000, momentCount: 0 };
const scanned = { ...clean, gameId: "scanned" };
const reviews = {
  clean: { game: clean, moments: [], summary: { mistakes: 0, turningPoints: [], moves: [] } },
  scanned: { game: scanned, moments: [], summary: { mistakes: 1, turningPoints: [], moves: [{ ply: 4, grade: "mistake" }] } },
  capture: { game: captureGame, review: { phase: "completed" }, moments: [captureMoment], timeline: [] },
  waiting: { game: waitingGame, review: { phase: "completed" }, moments: [waitingMoment], timeline: [] },
  // Takeaways that would give the practice answer away: one tied to the position, one with no ply naming the attacker by side.
  fork: { game: forkGame, summary: { mistakes: 2, turningPoints: [0], primary: 0, lessons: [0],
    moves: [{ ply: 0, grade: "blunder" }, { ply: 9, grade: "mistake" }] }, review: { phase: "completed" }, moments: [forkMoment, brokenMoment], timeline: [], insights: [
    { kind: "moment", ply: 0, explanation: "The underpromotion left your king and queen exposed." },
    { kind: "game-summary", explanation: "White’s knight decided the game." },
    { kind: "time-pressure", explanation: "You spent most of your clock early." },
  ] },
};
const counts = { gamesReviewed: 4, moments: 2, byKind: {}, byMotif: { fork: 1 } };
const api = `/api/players/${player}`;
const send = (res, body) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body));
const fixture = await reviewFixture(Object.values(reviews));
let practiceOffline = false;
const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (req.method === "GET" && await serveDrillWeb(url.pathname, res)) return;
  if (req.headers.authorization !== `Bearer ${token}`) return res.writeHead(401).end("{}");
  const path = url.pathname.slice(api.length);
  if (path === "/import-progress" || path === "/import") return send(res, { playerId: player, gamesFound: 4, gamesReviewed: 4,
    gamesFailed: 0, archivesFound: 1, backfillPending: false, discoveryStatus: "complete", indexFailure: null, etaSeconds: 0 });
  if (path === "/analysis/review/games") return send(res, fixture.index);
  if (path === "/analysis/review/game") return send(res, fixture.game(url.searchParams.get("id")));
  if (path === "/progress") return send(res, {
    playerId: player, totals: counts, lastGames: { limit: 10, ...counts }, previous: counts, weekly: [],
    ...(url.searchParams.get("games") === "1"
      ? { ownPractice: { waiting: 1, learning: 1, fixed: 0, nextMomentId: "fork-m" } }
      : { practicePending: true }),
  });
  if (path === "/review" && practiceOffline) return res.writeHead(503).end("{}");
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

    await page.waitForSelector(".rv-entry");
    await page.waitForSelector(".practice-queue a");
    assert.match(await page.$eval(".practice-queue", n => n.innerText), /^Practice your mistakes\s*1 waiting · 1 learning · 0 fixed$/);
    assert.equal(await page.$eval(".rv-entry", n => new URL(n.href).searchParams.get("game")), "capture");
    assert.equal(await page.$eval(".rv-trends", n => n.open), false);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "no sideways scroll on Games");
    await page.screenshot({path:join(output, "games-" + width + ".png")});
    await Promise.all([page.waitForNavigation(), page.click(".rv-entry")]);
    await page.waitForSelector(".rv-caption");
    assert.equal(new URL(page.url()).searchParams.get("ply"), "4");
    assert.match(await page.$eval(".rv-caption", n => n.innerText), /Nxe5/);
    const played = ".rv-position button:last-child";
    const before = ".rv-position button:first-child";
    await page.click(played);
    assert.match(await page.$eval(".rv-position strong", n => n.innerText), /Played: .*Nxe5/);
    // The mistake is told as a short replay: what it left loose, the punishment, the better move.
    const told = () => page.$eval(".rv-position strong", n => n.innerText);
    assert.equal(await page.$eval(".rv-play", n => n.innerText), "▶ Show why");
    assert.match(await page.$eval(".rv-caption", n => n.innerText), /You took a pawn, but their pawn takes your knight\.[^]*Next game: before you let go/);
    assert(await page.$(".rv-board .an-arrow.t-threat"));
    const score = await page.$eval(".an-evaluation b", n => n.innerText);
    assert((await page.$eval(".rv-legend strong", n => n.innerText)).includes(score));

    await page.click(".rv-play");
    await page.waitForFunction(() => document.querySelectorAll(".rv-board .mk[data-by=them]").length === 1 && document.querySelector(".rv-board .mk-loose"));
    assert.equal(await told(), "You take a pawn, but now they can take your knight.");
    await page.click(".rv-play");
    assert.equal(await page.$eval(".rv-play", n => n.innerText), "▶ Continue");
    const paused = await told();
    await new Promise(resolve => setTimeout(resolve, 2600));
    assert.equal(await told(), paused, "a paused replay waits");
    await page.click(".rv-play");
    await page.waitForFunction(() => document.querySelector(".rv-play").innerText === "▶ Show again", { timeout: 15000 });
    assert.equal(await told(), "Better: your knight goes to c3.");
    await page.click(".mk-step:nth-child(2)");
    assert.equal(await told(), "Their pawn takes your knight.");
    assert.equal(await page.$(".rv-board .mk-loose"), null);
    await page.click(".rv-moves button");
    assert.equal(await page.$(".rv-board .mk"), null, "leaving the move ends its replay");

    // While the position waits for practice, the replay tells what the move allowed and then asks.
    await page.goto(origin + "/games?game=waiting&ply=4");
    await page.waitForSelector(".rv-cause");
    const hidden = async () => {
      assert.doesNotMatch(await page.$eval("main", n => n.innerText), /Nc3|knight goes to c3/);
      assert.equal(await page.$(".rv-board .an-arrow.t-good"), null);
    };
    await hidden();
    await page.click(".rv-cause");
    await page.waitForFunction(() => document.querySelector(".rv-position strong").innerText === "What would you play instead?", { timeout: 15000 });
    assert.equal(await page.$eval(".rv-cause", n => n.innerText), "▶ Show again");
    await hidden();
    await page.click(".rv-caption button.quiet");
    await page.waitForFunction(() => document.querySelector(".rv-position strong").innerText === "Better: your knight goes to c3.");
    assert.equal(await page.$(".rv-cause"), null);

    await page.goto(origin + "/timeline?gameId=fork#ply-0");
    await page.waitForSelector(".rv-caption a.button-primary");
    assert.equal(page.url(), origin + "/games?game=fork&ply=0");
    assert.equal(await page.$eval(".rv-position strong", n => n.innerText), "Before your move · Black to play");
    assert(await page.$('.rv-caption a.button-primary[href$="moment=fork-m&game=fork&ply=0"]'));
    assert(await page.$('.rv-caption a[href^="/analysis?"]'));
    const notes = () => page.$$eval(".rv-notes article p", nodes => nodes.map(n => n.textContent));
    const guarded = async () => {
      const said = await page.$eval("main", n => [n.innerText, ...Array.from(n.querySelectorAll("[aria-label]"), e => e.getAttribute("aria-label"))].join(" "));
      assert.doesNotMatch(said, /Nf6|h1=Q|knight lands|White’s knight|underpromotion/i);
      assert.equal(await page.$(".rv-board :is(.t-threat,.t-good)"), null);
      const text = await notes();
      assert.match(text[0], /Reveal the solution/);
      assert.match(text[1], /Reveal the solution/);
      assert.match(text[2], /most of your clock/);
    };
    await guarded();
    await page.click(played);
    assert.match(await page.$eval(".rv-caption a.button-primary", a => a.href), /position=played/);
    await guarded();
    await page.click(before);
    await guarded();
    await page.screenshot({path:join(output, "review-guarded-" + width + ".png")});
    await page.focus(".rv-caption button.quiet");
    await page.keyboard.press("Enter");
    assert(await page.$(".rv-play:focus"));
    // Revealing starts the replay at once; its steps name the better move.
    assert.equal(await page.$eval(".rv-play", n => n.innerText), "Pause");
    assert.match(await page.$eval(".rv-variation", n => n.innerText), /h1=Q/);
    await page.click(".rv-play");
    assert.match((await notes())[0], /underpromotion/);
    assert.match((await notes())[1], /White’s knight/);
    await page.click(played);
    assert.equal(await page.$eval(".rv-play", n => n.innerText), "▶ Show why");
    assert(await page.$(".rv-board .an-arrow.t-threat"));
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "no sideways scroll on the review");
    await page.screenshot({path:join(output, "review-revealed-" + width + ".png")});
    await page.keyboard.press("Home");
    assert.equal(new URL(page.url()).searchParams.get("position"), "start");
    await page.reload();
    await page.waitForSelector(".rv-caption");
    assert.match(await page.$eval(".rv-position", n => n.innerText), /Starting position/);

    // Losing the practice response must not expose the engine line in either view.
    practiceOffline = true;
    await page.goto(origin + "/games?game=fork&ply=0");
    await page.waitForSelector(".rv-caption button.quiet");
    for (const selector of [before, played]) {
      await page.click(selector);
      const text = await page.$eval(".rv-caption", n => n.innerText);
      assert.match(text, /Retry loading practice positions/);
      assert.doesNotMatch(text, /Nf6|h1=Q/);
      assert.equal(await page.$(".rv-board :is(.t-threat,.t-good)"), null);
    }
    practiceOffline = false;
    await page.reload();
    await page.waitForSelector(".rv-caption a.button-primary");
    await guarded();
    assert.deepEqual(errors, []);
    await page.close();
    console.log(`Games board smoke passed at ${width}px${reduced ? " (reduced motion)" : ""}.`);
  }
} finally {
  await browser.close();
  server.close();
}
