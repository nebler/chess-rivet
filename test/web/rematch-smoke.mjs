// Run after pnpm build:web: node --import tsx test/web/rematch-smoke.mjs
import { reviewFixture } from "./review-fixture.mjs";
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { Chess } from "chess.js";
import puppeteer from "puppeteer-core";
import { renderNemesis, renderTimeline } from "../../src/server/views/launch.ts";
import { planHit } from "../../src/web/rematch/plan.ts";
import { behaviors } from "../../src/bot/strategy.ts";
import { serveDrillWeb } from "../../src/web/serve.ts";

const output = process.env.REMATCH_SMOKE_OUTPUT ?? "/tmp/chess-rivet-rematch";
const liveOrigin = process.env.REMATCH_SMOKE_URL;
const player = process.env.REMATCH_SMOKE_PLAYER ?? "nebleroni";
const token = liveOrigin ? process.env.CHESS_OWNER_TOKEN : "rematch-smoke";
const chrome = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
assert(token, "Set CHESS_OWNER_TOKEN when testing a live server.");
await mkdir(output, { recursive: true });

const captureReplay = new Chess();
const captureHistory = ["e2e4", "d7d5", "g1f3", "d5e4", "f1c4", "e4f3"].map((uci, index) => {
  const { san } = captureReplay.move(uci);
  return { uci, san, by: index % 2 ? "bot" : "owner", at: index };
});
const captureMatch = { fen: captureReplay.fen(), history: captureHistory };
assert.deepEqual(planHit(captureMatch, behaviors.hangingPiece), {
  arrow: { from: "e4", to: "f3", tone: "bad" },
  caption: "Its pawn took your knight on f3.",
});
assert.equal(planHit(captureMatch, behaviors["time-pressure"]), null);
assert.equal(planHit({ ...captureMatch, fen: new Chess().fen() }, behaviors.hangingPiece), null);

const threatReplay = new Chess();
const threatHistory = ["e2e4", "d7d5", "d2d3", "a7a6", "g1f3", "d5e4"].map((uci, index) => {
  const { san } = threatReplay.move(uci);
  return { uci, san, by: index % 2 ? "bot" : "owner", at: index };
});
assert.deepEqual(planHit({ fen: threatReplay.fen(), history: threatHistory }, behaviors["hung-material"]), {
  arrow: { from: "e4", to: "f3", tone: "bad" },
  caption: "Its pawn attacks your knight on f3.",
});

const checkmateFen = "7k/5Q2/6K1/8/8/8/8/8 w - - 0 1";
const stalemateFen = checkmateFen.replace(" w ", " b ");
const promotionFen = "7k/P7/6K1/8/8/8/8/8 w - - 0 1";
const longName = "LongOpeningName".repeat(12);
const stats = { games: 500, wins: 210, draws: 90, losses: 200, moments: 55, lastPlayedAt: 1 };
const weakness = { patternKey: "missed-threat:fork", kind: "missed-threat", count: 40,
  recent: [{ gameId: "played-later", moveNumber: 4, playedSan: "Nc3" },
    { gameId: "demo", moveNumber: 14, playedSan: "Rd1" }] };
const forkFen = "4k3/3q4/8/8/4N3/8/7p/4K3 b - - 0 14";
const forkBoard = new Chess(forkFen);
const played = forkBoard.move("h2h1n");
const actual = forkBoard.move("e4d6");
const bestReply = new Chess(played.after).move("e4f6");
const step = m => ({ uci: m.lan, san: m.san, from: m.from, to: m.to, fen: m.after });
const demoGame = {
  pgnHash: "fork-revision", pgn: forkBoard.pgn(), timeClass: "blitz", opponentRating: 1500, termination: "resigned", url: "",
  gameId: "demo", opponent: longName, playedAt: 1, importedAt: 2000, color: "black",
  result: "loss", myRating: 1500, opening: longName, reviewPhase: "completed", momentCount: 1,
};
let learnedGames = 500;
let livePlan = "fork";
function publishProfile() {
  assert(profileStreams.size);
  for (const stream of profileStreams) stream.write('event: profileUpdated\ndata: {"gameId":"demo","commitHash":"new"}\n\n');
}
const profileStreams = new Set();
const ownerFixture = {
  nemesis: { get: () => ({
    log: async () => [{ oid: "1234567890", parents: ["parent"], message: "Reviewed the game\n\nNemesis-Game: demo\n" }],
    diff: async () => Array.from({ length: 500 }, (_, i) =>
      ({ path: i === 0 ? "weaknesses.json" : i === 1 ? "openings.json" : `receipts/${i}.json`, status: "modified" })),
    readFile: async (path, commit) => ({
      "weaknesses.json": JSON.stringify({ gamesAnalyzed: commit === "parent" ? 499 : learnedGames,
        patterns: { [weakness.patternKey]: { ...weakness, count: commit === "parent" ? 39 : 40 } },
        history: "long".repeat(55_000) }),
      "openings.json": JSON.stringify({ white: { [longName]: { ...stats, games: commit === "parent" ? 499 : 500 } } }),
      "style.json": JSON.stringify({ generation: 4, targetPatterns: [{ ...weakness, exploit: livePlan, behavior: behaviors[livePlan], gamesSeen: 38 }] }),
      "README.md": "# Nemesis",
    })[path],
  }) },
  mistakeBank: { get: () => ({
    listGames: async () => ({ games: [demoGame] }),
    getReview: async (input) => ({
      game: { ...demoGame, gameId: input.gameId },
      review: { phase: "completed" },
      moments: [{ fen: forkFen, ply: 0, motif: ["fork"], momentId: "smoke", bestUci: "h2h1q",
        playedUci: "h2h1n", playedSan: "h1=N", bestSan: "h1=Q+",
        moveNumber: 14, kind: "missed-threat", patternKey: weakness.patternKey, evidence: { bestLine: [step(new Chess(forkFen).move("h2h1q"))], threat: { uci: "e4f6" }, punishLine: [step(bestReply)] }, beforeWin: 90, afterWin: 37, drop: 53 }],
      timeline: [{ step: "reviewCommitted", at: 3000 }, { step: "nemesisCommit", at: 4000, ref: "a1b2c3d4e5" }],
    }),
    getTimeline: async () => [{ step: "poll", at: 2000 }],
  }) },
};
const reviewRecord = await ownerFixture.mistakeBank.get().getReview({ gameId: demoGame.gameId });
const graded = await reviewFixture([reviewRecord]);
/** @returns {import("../../src/progress/query.ts").PlayerProgress} */
function progressFixture(games) {
  const count = (gamesReviewed, moments, fork) => ({
    gamesReviewed, moments,
    byKind: { "missed-threat": Math.max(0, moments - 1), "thrown-win": 0, blunder: 0, ...(moments ? { mistake: 1 } : {}) },
    byMotif: { fork },
  });
  const monday = new Date();
  monday.setUTCDate(monday.getUTCDate() - (monday.getUTCDay() + 6) % 7 - 77);
  const weekly = Array.from({ length: 12 }, (_, i) => {
    const weekStart = monday.toISOString().slice(0, 10);
    monday.setUTCDate(monday.getUTCDate() + 7);
    return { weekStart, ...count(6, i === 1 ? 0 : (i * 3) % 8 + 1, i === 1 ? 0 : i % 4) };
  }).slice(1);
  return { playerId: player, profileId: "smoke", practiceTargets: { fork: "smoke" }, previous: count(games, games, games), totals: count(1000, 750, 375), weekly,
    lastGames: { limit: games, ...count(games, Math.round(games / 2), Math.round(games / 4)) },
    recurrence: [
      { theme: "fork", startedAt: Date.now(), gamesPerSide: 20, availableBefore: 40, availableAfter: 20, beforeAffected: 8, afterAffected: 3 },
      { theme: "pin", startedAt: Date.now(), gamesPerSide: 10, availableBefore: 10, availableAfter: 10, beforeAffected: 3, afterAffected: 3 },
      { theme: "promotion", startedAt: Date.now(), gamesPerSide: 5, availableBefore: 5, availableAfter: 8, beforeAffected: 0, afterAffected: 1 },
      { theme: "skewer", startedAt: Date.now(), gamesPerSide: 1, availableBefore: 20, availableAfter: 1, beforeAffected: 1, afterAffected: 0 },
      { theme: "endgame", startedAt: Date.now(), gamesPerSide: 0, availableBefore: 100, availableAfter: 0, beforeAffected: 0, afterAffected: 0 },
    ],
    practiceByTheme: [{ theme: "fork", attempts: 80, clean: 60 }, { theme: "endgame", attempts: 30, clean: 12 }] };
}

const api = `/api/players/${encodeURIComponent(player)}`;
const matchUrl = origin => origin + api + "/matches";
const matches = new Map();
const send = (res, code, body) => res.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify(body));
const mock = liveOrigin ? null : createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (req.method === "GET" && await serveDrillWeb(url.pathname, res)) return;
  if (!url.pathname.startsWith(api + "/") || req.headers.authorization !== `Bearer ${token}`) {
    return send(res, 401, { error: "Unauthorized" });
  }
  const path = url.pathname.slice(api.length);
  if (path === "/nemesis/events") {
    res.writeHead(200, { "content-type": "text/event-stream" });
    profileStreams.add(res);
    res.on("close", () => profileStreams.delete(res));
    res.write("event: ready\ndata: {}\n\n");
    return;
  }
  if (path === "/views/nemesis" || path === "/views/timeline") {
    const html = path.endsWith("nemesis") ? await renderNemesis(ownerFixture, player)
      : await renderTimeline(ownerFixture, player, url.searchParams.get("gameId") ?? undefined);
    return res.writeHead(200, { "content-type": "text/html" }).end(html);
  }
  if ((path === "/import" && req.method === "POST") || path === "/import-progress") return send(res, 200, {
    playerId: player, gamesFound: 1, gamesReviewed: 1, gamesFailed: 0, archivesFound: 1,
    backfillPending: false, discoveryStatus: "complete", indexFailure: null, etaSeconds: 0,
  });
  if (path === "/analysis/review/games") return send(res, 200, graded.index);
  if (path === "/analysis/review/game") return send(res, 200, graded.game(url.searchParams.get("id")));
  if (path === "/games") return send(res, 200, await ownerFixture.mistakeBank.get().listGames());
  if (path === "/analysis/streak/set") return send(res, 200, {
    selection: { rule: "last" }, losses: [demoGame, { ...demoGame, gameId: "clear" }],
    results: { clear: { status: "ok", decisive: null, story: null }, demo: {
      pgnHash: demoGame.pgnHash,
      decisive: { ply: 0, moveNumber: 14, uci: played.lan, fen: forkFen, before: 90, after: 37, classification: { cause: "other" } },
    } },
  });
  if (path === "/analysis/decided/game") return send(res, 200, { status: "done", result: {
    causes: ["move"], clock: { has: true, lostOnTime: false }, termination: "resigned", plies: [],
    decisive: { ply: 1, clockLeft: 128 }, story: { ply: 0, headline: "A knight fork was possible.", rule: "Check for forks." },
  } });
  if (path === "/analysis/moment/scan") return send(res, 200, {
    state: "done", owner: "black", decisivePly: null, moves: [{ ply: 0, san: played.san, moveNumber: 14, before: 90, after: 37, drop: 53 }],
  });
  if (path === "/analysis/moment/at" && url.searchParams.get("replay") === "1" && url.searchParams.get("ply") === "0") return send(res, 200, {
    source: "review", owner: "black", ply: 0, moveNumber: 14, fenBefore: forkFen, fenAfter: played.after,
    played: step(played), actual: [step(actual)], before: 90, after: 37, threat: {}, punish: { line: [step(bestReply)] },
    finding: { headline: "A knight fork was possible.", rule: "Check for forks." }, best: step(new Chess(forkFen).move("h2h1q")),
  });
  if (path === "/progress") return send(res, 200, progressFixture(Number(url.searchParams.get("games"))));
  if (path === "/drills/blitz") return send(res, 200, Array.from({ length: 10 }, (_, i) => i % 2
    ? { fen: "2r3k1/8/8/8/8/8/5PPP/6K1 b - - 0 1", solution: "c8c1", source: "lichess", rating: 1020,
      ...(i === 9 ? {} : { match: { theme: "fork", games: 3, group: "rapid" } }) }
    : { fen: "6k1/5ppp/8/8/8/8/8/Rn4K1 w - - 0 1", solution: "a1a8",
      ...(i === 8 ? { source: "lichess", rating: 990 } : { source: "own", outcome: i === 0 ? "win" : i === 4 ? "draw" : "loss", played: "Ra3", moveNumber: 14, opponent: "Rival", pressure: true,
        gameId: "game/" + i, pgnHash: "pgn+" + i, ply: 26, momentId: "moment/" + i }) }));
  if (path === "/drills/next") return send(res, 200, {
    due: 1, catalog: "ready", total: 6, completed: 0, clean: 0, streak: 0,
    assignment: { source: "own", id: "smoke", fen: "7k/p4Q2/6K1/8/8/8/8/8 w - - 0 1", kind: "missed-threat",
      context: { opponent: longName, moveNumber: 14, playedSan: "Rd1" }, needsSquare: true,
      hints: { threat: "Look at the black king.", square: "f7", answer: "Qg7#" } },
  });
  if (path === "/review") {
    const gameId = url.searchParams.get("gameId");
    if (gameId === demoGame.gameId) return send(res, 200, reviewRecord);
    if (gameId?.startsWith("rematch:") && matches.has(gameId.slice("rematch:".length))) {
      return send(res, 200, await ownerFixture.mistakeBank.get().getReview({ gameId }));
    }
    return send(res, 404, { error: "Game not found" });
  }
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const input = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null;
  if (path === "/analysis/moment/try") {
    const position = new Chess(input.fen);
    position.move(input.uci);
    if (input.uci === "d7d8") return send(res, 200, { reply: step(position.move("e1f2")), win: 87 });
    const queen = input.uci === "h2h1q";
    const reply = position.move(queen ? "e1e2" : "e4f6");
    return send(res, 200, { reply: step(reply), win: queen ? 90 : 37 });
  }
  if (path === "/matches" && req.method === "POST") {
    const matchId = String(matches.size + 1);
    const chess = new Chess(input.initialFen);
    const state = {
      matchId, playerId: player, ownerColor: input.ownerColor === "random" ? "black" : input.ownerColor, fen: chess.fen(),
      nemesisCommit: "1234567890", plan: { id: "fork", behavior: behaviors.fork, gamesSeen: 38, source: "commit" }, history: [], status: "ongoing", botThinking: false,
    };
    endIfTerminal(chess, state);
    if (!input.initialFen && state.ownerColor === "black") {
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
  if (!action) {
    match.polls++;
    if (match.failGet) {
      match.failGet = false;
      return send(res, 503, { error: "Connection interrupted" });
    }
  }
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
      match.failGet = true;
      return send(res, 409, { error: "Move rejected by smoke fixture" });
    }
    play(input.uci, "owner");
    endIfTerminal(chess, state);
    if (state.status !== "ongoing") {
      // Stream a permanent failure followed by a late snapshot from before the failure.
      state.importStatus = { state: "pending" };
      const pending = snapshot();
      setTimeout(() => {
        state.importStatus = { state: "failed" };
        for (const listener of listeners) listener.write(snapshot() + pending);
      }, 350);
      return send(res, 200, state);
    }
    state.botThinking = true;
    if (state.ownerColor === "black") setTimeout(() => {
      if (!state.botThinking) return;
      const stale = snapshot();
      state.botRetry = { failures: 1, retryAt: Date.now() + 1000 };
      for (const listener of listeners) listener.write(snapshot() + stale);
    }, 400);
    setTimeout(() => {
      if (state.status !== "ongoing") return;
      play(state.ownerColor === "white" ? "e7e5" : "g1f3", "bot");
      delete state.botRetry;
      state.botThinking = false;
      for (const listener of listeners) listener.write(snapshot());
    }, 1400);
  }
  if (action === "resign") {
    Object.assign(state, { status: "resigned", result: state.ownerColor === "white" ? "0-1" : "1-0", botThinking: false,
      importStatus: { state: "retrying", failures: 1, retryAt: Date.now() + 700 } });
    setTimeout(() => {
      const retrying = snapshot();
      state.importStatus = { state: "imported" };
      for (const listener of listeners) listener.write(snapshot() + retrying);
    }, 700);
  }
  return send(res, 200, state);
});

function endIfTerminal(chess, state) {
  if (chess.isCheckmate()) Object.assign(state, { status: "checkmate", result: chess.turn() === "w" ? "0-1" : "1-0" });
  else if (chess.isStalemate()) Object.assign(state, { status: "stalemate", result: "1/2-1/2" });
  else if (chess.isDraw()) Object.assign(state, { status: "draw", result: "1/2-1/2" });
}

if (mock) await new Promise((resolve) => mock.listen(0, "127.0.0.1", resolve));
const origin = liveOrigin ?? `http://127.0.0.1:${mock.address().port}`;
let browser;
try {
  browser = await puppeteer.launch({ executablePath: chrome, headless: true });
  for (const width of [1280, 390]) {
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
    await page.setViewport({ width, height: width === 390 ? 844 : 900, isMobile: width === 390, hasTouch: width === 390 });
    let initialFen;
    let matchesStarted = 0;
    let failProgress = Boolean(mock);
    await page.setRequestInterception(true);
    page.on("request", (req) => {
      if (failProgress && req.url().startsWith(origin + api + "/progress?")) {
        failProgress = false;
        return req.respond({ status: 503, contentType: "application/json", body: "{}" });
      }
      if (req.method() === "POST" && req.url() === matchUrl(origin)) {
        matchesStarted++;
        if (initialFen) {
          const input = JSON.parse(req.postData());
          const fen = initialFen;
          initialFen = undefined;
          return req.continue({ postData: JSON.stringify({ ...input, initialFen: fen }) });
        }
      }
      return req.continue();
    });
    const signIn = async (asPlayer = player, asToken = token) => {
      await page.$eval("[name=player]", (node, value) => { node.value = value; }, asPlayer);
      await page.$eval("[name=token]", (node, value) => { node.value = value; }, asToken);
      await page.click("#login button");
    };
    const openMenu = async () => {
      if (width !== 390) return;
      await page.click(".site-menu-toggle");
      await page.waitForSelector("#site-menu:popover-open .app-nav", { visible: true });
      assert.deepEqual(await page.$$eval("#site-menu .app-nav a", links => links.map(a => a.textContent)),
        ["Today", "Games", "Practice", "Guides", "Nemesis", "Progress"]);
    };
    const screenshot = async (name) => {
      const currentWidth = page.viewport().width;
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${name} overflow at ${currentWidth}px`);
      const path = join(output, `${name}-${currentWidth}.png`);
      await page.screenshot({ path, fullPage: true });
      console.log(path);
    };
    if (!mock) {
      const freshPlayer = `ui-empty-${width}`;
      await page.goto(origin + "/nemesis");
      await signIn(freshPlayer);
      const empty = await (await page.waitForSelector("iframe[srcdoc]")).contentFrame();
      await empty.waitForSelector("h1");
      assert.match(await empty.$eval("main", (node) => node.textContent), /After we check your first game/);
      await screenshot("nemesis-empty");
      await page.goto(origin + "/progress");
      await page.waitForSelector(".progress-intro");
      assert.match(await page.$eval(".progress-intro", (node) => node.textContent), /Once Chess Sense checks a finished game/);
      await screenshot("progress-empty");
      await openMenu();
      await Promise.all([page.waitForNavigation(), page.click("#switch-account")]);
      await page.waitForSelector("#login", { visible: true });
    }
    await page.goto(origin + "/drills");
    await openMenu();
    await page.click('.app-nav a[href="/rematch"]');
    await page.waitForFunction(() => location.pathname === "/rematch");
    await page.waitForSelector('.app-nav [aria-current="page"]');
    assert.equal(await page.$eval('.app-nav [aria-current="page"]', (node) => node.getAttribute("href")), "/rematch");
    await signIn();
    await page.waitForSelector(".rematch-score h2");
    const assertPhoneLayout = async (control, detail) => {
      if (width !== 390) return;
      assert(await page.evaluate((control, detail) => {
        const bounds = selector => document.querySelector(selector).getBoundingClientRect();
        const board = bounds(".board");
        return bounds(control).bottom < board.top && board.bottom < bounds(detail).top;
      }, control, detail));
    };
    await assertPhoneLayout(".rematch-score .drill-controls", ".rematch-details");
    if (mock) {
      await page.waitForSelector(".plan-v");
      const exampleBoard = await page.waitForSelector('.board-col a[href*="/analysis"]');
      const exampleUrl = new URL(await exampleBoard.evaluate(a => a.href));
      assert.equal(exampleUrl.searchParams.get("ply"), "0");
      assert.equal(exampleUrl.searchParams.get("hash"), "fork-revision");
      assert(await page.$('.board-col .board[data-flipped="true"][data-playable="false"]'));
      const reveal = ".board-col .example-caption button";
      await page.waitForSelector(reveal);
      assert.doesNotMatch(await page.$eval(".board-col", n => n.innerText), /Nf6/);
      assert.equal(await page.$(".board-col .board svg path"), null);
      await page.click(reveal);
      await page.waitForSelector(".board-col .board svg path");
      assert.match(await page.$eval(".board-col", n => n.innerText), /Nf6/);
      await page.click(reveal);
      await page.waitForFunction(() => document.querySelector("#profile iframe")?.contentDocument?.querySelector(".nem-head h1"));
      assert.equal(await page.$eval(".plan-v", n => n.textContent),
        await page.$eval("#profile iframe", f => f.contentDocument.querySelector(".nem-head h1").textContent));
    }
    await screenshot("rematch-start");
    if (mock && width === 1280) {
      const firstPlan = await page.$eval(".plan-v", n => n.textContent);
      livePlan = "promotion";
      publishProfile();
      await page.waitForFunction(() => document.querySelector(".plan-v")?.textContent.includes("last rank"));
      assert.equal(await page.$('.board-col a[href*="/analysis"]'), null);
      livePlan = "fork";
      publishProfile();
      await page.waitForFunction(text => document.querySelector(".plan-v")?.textContent === text, {}, firstPlan);
    }
    const button = (label) => page.locator(`::-p-xpath(//button[normalize-space(.)=${JSON.stringify(label)}])`);
    const status = (label) => page.waitForFunction((text) => document.querySelector(".rematch-score h2")?.textContent === text, {}, label);
    const cell = (square) => `[data-square="${square}"]`;
    // A target in the accessibility tree can still be invisible against the board.
    const assertMarkers = async (stage) => {
      const styles = await page.evaluate((stage) => {
        const marker = (ring) => {
          const el = document.querySelector(stage ? ring ? ".an-dest.cap" : ".an-dest:not(.cap)" : ring ? ".bd-ring" : ".bd-dot");
          const style = getComputedStyle(el, stage ? "::after" : null);
          return {
            width: parseFloat(style.width), color: style.backgroundColor, opacity: Number(style.opacity),
            fill: style.backgroundImage, clip: style.clipPath, shadow: style.boxShadow,
          };
        };
        return [marker(false), marker(true)];
      }, stage);
      const [dot, capture] = styles;
      assert(dot.width >= 10 && capture.width > dot.width);
      assert.equal(dot.color, "rgb(16, 32, 51)");
      assert(dot.opacity >= .55 && dot.opacity < 1 && dot.shadow === "none");
      assert(capture.opacity >= .35 && capture.opacity < dot.opacity && capture.width > 4 * dot.width);
      assert(capture.fill.includes("radial-gradient") && capture.fill.includes(dot.color));
      assert(capture.clip === "none" && capture.shadow === "none");
    };
    const assertDeselect = async () => {
      await page.focus(cell("f7"));
      await page.keyboard.press("Enter");
      await page.waitForSelector(`${cell("g7")}.is-target`);
      assert.equal(await page.$eval(cell("f7"), n => n.ariaPressed), "true");
      await page.keyboard.press("ArrowRight");
      assert.match(await page.$eval(`${cell("g7")}:focus`, n => n.ariaLabel), /legal destination/);
      await page.keyboard.press("Escape");
      await page.waitForSelector('.board .is-target, .board .bd-sel, .board [aria-pressed="true"]', { hidden: true });
      assert.equal(await page.$eval(cell("f7"), n => n.ariaPressed), "false");
      assert.equal(await page.$eval(`${cell("g7")}:focus`, n => n.ariaLabel), "g7");
      assert.deepEqual(await page.$$eval('.board [tabindex="0"]', nodes => nodes.map(n => n.dataset.square)), ["g7"]);
    };
    const center = async (square) => page.$eval(cell(square), n => {
      const box = n.getBoundingClientRect();
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    });
    const centerBoard = () => page.$eval(".board", n => n.scrollIntoView({ block: "center", behavior: "instant" }));
    const play = async () => {
      await page.waitForSelector(".board.playable");
      if (width === 390) {
        await centerBoard();
        const from = await center("e7");
        const to = await center("e5");
        const scroll = await page.evaluate(() => scrollY);
        const touch = await page.touchscreen.touchStart(from.x, from.y);
        await page.waitForSelector(`${cell("e5")} .bd-dot`);
        await touch.move(from.x, (from.y + to.y) / 2);
        await touch.move(to.x, to.y);
        await page.waitForSelector(`${cell("e7")} .bd-lifted`);
        await page.waitForSelector(`${cell("e5")}[data-over]`);
        assert.equal(await page.evaluate(() => scrollY), scroll);
        await touch.end();
      } else {
        const from = await (await page.$(cell("e2"))).boundingBox();
        const to = await (await page.$(cell("e4"))).boundingBox();
        await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
        await page.mouse.down();
        await page.waitForSelector(`${cell("e4")} .bd-dot`);
        await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 8 });
        await page.mouse.up();
      }
    };
    const started = page.waitForResponse((response) =>
      response.url() === matchUrl(origin) && response.request().method() === "POST" && response.ok());
    await button(width === 390 ? "Black" : "White").click();
    const { matchId: openingId } = await (await started).json();
    await page.waitForSelector(".board.playable");
    assert.equal(await page.$eval(".board", (board) => board.dataset.flipped), String(width === 390));
    const moveListHeight = () => page.$eval(".rematch-moves ol", (node) => node.offsetHeight);
    const initialMoveListHeight = await moveListHeight();
    if (mock && width === 1280) {
      await play();
      await status("Sending move…");
      await page.waitForSelector(`${cell("e4")} .bd-piece`);
      await page.waitForFunction(() => document.querySelector('.rematch [role="alert"]')?.textContent.includes("Move rejected"));
      await page.waitForSelector(`${cell("e2")} .bd-piece`);
      await status("Syncing game…");
      await page.waitForFunction(() => document.querySelector(".rematch [role=status]:not(h2)")?.textContent.includes("Connection interrupted"));
      await status("Your move");
    }
    await play();
    if (mock) await status("Nemesis is thinking…");
    if (mock && width === 390) {
      await status("Retrying Nemesis…");
      assert.match(await page.$eval('.thinking .retry-status[role="status"]', n => n.textContent), /Game saved · Retry 1 is automatic/);
    }
    await page.waitForFunction((mobile) => {
      const rows = document.querySelectorAll(".rematch-moves li");
      if (mobile) return rows[0]?.children[2]?.textContent === "e5" && !!rows[1]?.children[1]?.textContent;
      return rows[0]?.children[1]?.textContent === "e4" && !!rows[0].children[2]?.textContent;
    }, {}, width === 390);
    await status("Your move");
    if (mock) {
      const embedded = await (await page.waitForSelector("#profile iframe[srcdoc]")).contentFrame();
      await embedded.waitForSelector("a.nem-play");
      assert.equal(await embedded.$eval("a.nem-play", n => n.getAttribute("href")), "/rematch#app");
      assert.equal(await page.$eval(".plan-k", n => n.textContent), "Nemesis plan · From 38 of your games");
      assert.equal(await page.$eval(".plan-v", n => n.textContent), await embedded.$eval(".nem-head h1", n => n.textContent));
      assert.equal(await page.$eval(".plan-counter", n => n.textContent), await embedded.$eval(".nem-counter", n => n.textContent));
      assert.match(await page.$eval(".profile-link", n => n.textContent), /What Nemesis knows about you/);
      if (width === 390) {
        const viewport = page.viewport();
        await page.setViewport({ ...viewport, width: 360 });
        await screenshot("rematch-playing");
        await page.click("#profile summary.profile-link");
        assert(await embedded.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        await page.click("#profile summary.profile-link");
        await page.setViewport(viewport);
      }
      const match = matches.get(openingId);
      assert.equal(match.polls > 0, width === 1280);
    }
    assert.equal(await moveListHeight(), initialMoveListHeight);
    await screenshot("rematch-playing");
    if (mock && width === 1280) {
      const pinned = await page.$eval(".plan-v", n => n.textContent);
      livePlan = "promotion";
      publishProfile();
      await page.waitForFunction(() => document.querySelector("#profile iframe")?.contentDocument?.querySelector("h1")?.textContent.includes("last rank"));
      assert.equal(await page.$eval(".plan-v", n => n.textContent), pinned);
      livePlan = "fork";
    }
    await assertPhoneLayout(".match-status", ".rematch-moves");
    if (mock) await assertPhoneLayout(".match-status", "#profile summary.profile-link");

    const boardAndMoves = () => page.evaluate(() => ({
      flipped: document.querySelector(".board").dataset.flipped,
      pieces: [...document.querySelectorAll(".board [data-square]")].map((cell) =>
        [cell.dataset.square, cell.querySelector(".bd-piece")?.getAttribute("src")]),
      moves: document.querySelector(".rematch-moves").textContent,
    }));
    const position = await boardAndMoves();
    async function assertRestored(navigate) {
      const restored = page.waitForResponse((response) =>
        response.url() === `${matchUrl(origin)}/${openingId}` && response.request().method() === "GET" && response.ok());
      await navigate();
      await restored;
      await status("Your move");
      await page.waitForSelector(".board.playable");
      assert.deepEqual(await boardAndMoves(), position);
      assert.equal(matchesStarted, 1, "Restoring should use the existing match ID");
      assert(await page.$eval("#login", (node) => node.hidden));
      assert(await page.$eval("#switch-account", (node) => !node.hidden));
    }
    if (mock && width === 390) {
      // Swiping from empty board space should still scroll the page on a playable turn.
      await centerBoard();
      const empty = await center("a4");
      const scroll = await page.evaluate(() => scrollY);
      // Deliver a gesture over multiple frames so Chrome does not coalesce
      // both moves into the end event on a busy runner.
      assert.equal(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest("[data-square]")?.dataset.square, empty), "a4");
      const swipe = await page.touchscreen.touchStart(empty.x, empty.y);
      for (let distance = 20; distance <= 120; distance += 20) {
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => resolve())));
        await swipe.move(empty.x, empty.y - distance);
      }
      await swipe.end();
      await page.waitForFunction(before => scrollY > before, {}, scroll);
      assert.deepEqual(await boardAndMoves(), position);
    }
    await page.goto(origin + "/nemesis");
    await page.waitForSelector('.owner-frame[srcdoc]');
    assert(await page.$eval("#login", (node) => node.hidden));
    await openMenu();
    await assertRestored(() => Promise.all([page.waitForNavigation(), page.click('.app-nav a[href="/rematch"]')]));
    await assertRestored(() => page.reload());
    await screenshot("rematch-restored");

    await button("Resign").click();
    await button("Confirm resignation").click();
    await status("Nemesis won");
    if (mock) {
      await page.waitForSelector(".import-status");
      assert.match(await page.$eval(".import-status", node => node.textContent), /Trying the import again/);
    }
    await assertPhoneLayout(".rematch-replay", ".rematch-moves");
    assert.match(await page.$eval(".match-result", (node) => node.textContent), /You resigned/);
    const review = '.rematch a[href^="/games?game="]';
    await page.waitForSelector(review, { timeout: 90_000 });
    assert.equal(await page.$(".import-status"), null);
    await screenshot("rematch-resigned");
    assert.match(new URL(await page.$eval(review, a => a.href)).searchParams.get("game"), /^rematch:/);

    initialFen = checkmateFen;
    await button("White").click();
    await page.waitForSelector(".board.playable");
    await assertDeselect();
    await page.focus(cell("f7"));
    await page.keyboard.press("Enter");
    await page.waitForSelector(`${cell("g7")}.is-target`);
    await page.keyboard.press("ArrowRight");
    assert.equal(await page.evaluate(() => document.activeElement?.dataset.square), "g7");
    await page.keyboard.press("Space");
    await status("You won");
    assert.match(await page.$eval(".match-result", (node) => node.textContent), /Checkmate/);
    if (mock) {
      await page.waitForFunction(() => document.querySelector('.rematch-details [role="alert"]')?.textContent.includes("We couldn’t save this game."));
      assert.equal(await page.$(".import-status"), null);
      assert.equal(await page.$(review), null);
    }
    await screenshot("rematch-checkmate");

    initialFen = stalemateFen;
    await button("White").click();
    await status("Draw");
    assert.match(await page.$eval(".match-result", (node) => node.textContent), /Stalemate/);
    await screenshot("rematch-stalemate");

    initialFen = promotionFen;
    await button("White").click();
    await page.waitForSelector(".board.playable");
    const activate = (square) => width === 390 ? page.tap(cell(square)) : page.click(cell(square));
    await activate("a7");
    await activate("a8");
    await page.waitForSelector("dialog[open]");
    await page.keyboard.press("Escape");
    await page.waitForSelector("dialog", { hidden: true });
    await activate("a7");
    await activate("a8");
    await page.waitForSelector("dialog[open]");
    await screenshot("rematch-promotion");
    await button("Knight").click();
    await status("Draw");
    assert.match(await page.$eval(".match-result", (node) => node.textContent), /Insufficient material/);
    assert.match(await page.$eval(`${cell("a8")} img`, (node) => node.getAttribute("src")), /wN\.svg$/);
    await screenshot("rematch-draw");

    await button("Random").click();
    await status("Your move");
    const side = await page.$eval(".match-status .drill-meta", (node) => node.textContent);
    assert.match(side, /You play (black|white)/);
    assert.equal(await page.$eval(".board", (board) => board.dataset.flipped), String(side.endsWith("black")));

    await page.goto(origin + "/nemesis");
    const profileFrame = await (await page.waitForSelector("iframe[srcdoc]")).contentFrame();
    await profileFrame.waitForSelector("h1");
    if (mock) {
      assert.equal(await profileFrame.$eval(".nem-evidence", n => n.textContent), "From 38 of your games · 500 games checked");
      const example = await profileFrame.$eval('.nem-head a[href*="/analysis"]', (node) => node.textContent);
      assert.match(example, /Move 14/);
      assert.doesNotMatch(example, /Move 4\b/);
      assert.match(await profileFrame.$eval(".nem-counter", n => n.textContent), /Guard it or move a target/);
      assert.equal(await profileFrame.$eval("a.nem-play", n => n.getAttribute("href")), "/rematch#app");
      assert.equal(await profileFrame.$eval('.nem-actions a[href="/drills?moment=smoke"]', n => n.target), "_top");
      if (width === 390) {
        assert(await page.$("#profile details[open]"));
        await page.$eval("#profile", n => n.scrollIntoView({ block: "start", behavior: "instant" }));
        // The profile is an iframe, so its own place in the page is part of every position.
        const order = await page.evaluate(() => {
          const frame = document.querySelector(".owner-frame"), top = frame.getBoundingClientRect().top, doc = frame.contentDocument;
          const board = doc.querySelector(".nem-head .board").getBoundingClientRect();
          const practice = doc.querySelector(".nem-head a.nem-practice");
          const link = practice.getBoundingClientRect();
          const between = Array.from(doc.querySelectorAll(".nem-head *")).filter(e =>
            !e.closest(".board") && e !== practice && e.getClientRects().length &&
            Array.from(e.childNodes).some(n => n.nodeType === 3 && n.textContent.trim())).filter(e => {
            const r = e.getBoundingClientRect();
            return r.top >= board.bottom - 1 && r.bottom <= link.top + 1;
          }).map(e => e.textContent.trim());
          return { boardTop: top + board.top, boardBottom: top + board.bottom, linkTop: top + link.top, linkBottom: top + link.bottom,
            linkHeight: practice.offsetHeight, between, screen: innerHeight, filled: doc.defaultView.getComputedStyle(practice).backgroundColor };
        });
        assert(order.boardTop >= 0 && order.boardBottom <= order.linkTop && order.linkBottom <= order.screen,
          "The profile needs its board followed by Practice on the first screen " + JSON.stringify(order));
        assert(order.linkHeight >= 44, "Practice on the profile is a 44px target " + JSON.stringify(order));
        assert.deepEqual(order.between, [], "No text between the profile board and Practice");
        assert.notEqual(order.filled, "rgba(0, 0, 0, 0)", "Practice is the filled action on the profile");
      }
      await profileFrame.click(".nem-extra > summary");
      learnedGames++;
      publishProfile();
      await page.waitForFunction(count => {
        const profile = document.querySelector(".owner-frame")?.contentDocument;
        return profile?.querySelector(".nem-extra[open]") && profile.querySelector(".nem-evidence")?.textContent === `From 38 of your games · ${count} games checked`;
      }, {}, learnedGames);
      learnedGames = 500;
      assert(await profileFrame.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    }
    await screenshot("nemesis");
    if (mock) {
      const url = await profileFrame.$eval("a.nem-board", link => link.href);
      assert.equal(new URL(url).searchParams.get("ply"), "0");
      assert.equal(new URL(url).searchParams.get("hash"), "fork-revision");
      await page.evaluate(() => {
        for (const key of Object.keys(localStorage)) if (key.startsWith("chess-rivet:decided:v2:")) localStorage.removeItem(key);
      });
      await page.goto(origin + "/analysis?view=streak&game=unavailable");
      await page.waitForSelector(".an-mini");
      assert.match(await page.$eval(".an-streak-summary .an-head", n => n.textContent), /1 of your last 2 losses/);
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      const meter = ".an-streak-focus .an-evaluation[role=meter]";
      assert(await page.$(meter));
      assert.equal(await page.$eval(meter, n => n.closest("button, a")), null);
      const streakUrl = page.url();
      await page.click(meter);
      assert.equal(page.url(), streakUrl);
      await page.click(".an-mini");
      await page.waitForSelector(".an-beats");
      assert.deepEqual(Object.fromEntries(new URL(page.url()).searchParams), {
        view: "moment", game: "demo", ply: "0", hash: "fork-revision",
      });
      await page.goto(url);
      await page.waitForSelector(".an-beats");
      const toggleOptions = async () => {
        if (await page.$eval(".an-options", b => b.offsetWidth > 0)) await page.click(".an-options");
      };
      await toggleOptions();
      await page.click('.an-tabs [aria-selected="true"]');
      assert.equal(page.url(), url);
      const hiddenReply = async () => {
        assert.doesNotMatch(await page.$eval(".an-moment", n => n.innerText), /Nf6|f6/);
        assert.doesNotMatch(await page.$eval(".an-moment .an-head", n => n.textContent), /knight/i);
        assert.equal(await page.$(".an-knight-arrow, .an-arrow"), null);
      };
      await hiddenReply();
      assert.deepEqual(await page.$$eval(".an-moment .button-primary", nodes =>
        nodes.filter(n => n.getClientRects().length).map(n => n.textContent)), ["Practice this position"]);
      assert.equal(await page.$eval(".an-beats button:last-child", n => n.textContent), "Find a better move");
      assert.equal(await page.$$eval(".an-chrome .board-tools button", nodes => nodes.filter(n => n.getBoundingClientRect().width > 30).length), 3);
      const labels = await page.$$eval(".an-chrome .board-tools button", nodes =>
        nodes.filter(n => parseFloat(getComputedStyle(n).fontSize) >= 12).map(n => n.innerText.trim()));
      assert.deepEqual(labels, ["Draw", "Clear", "Sound"]);
      assert.equal(await page.$eval(".an-more", el => el.open), false);
      await toggleOptions();
      await screenshot("analysis-before");
      await page.click(".an-beats button:last-child");
      await page.waitForSelector('.an-key[data-square="h2"][aria-pressed=false]');
      await hiddenReply();
      assert.equal(await page.$(".an-beats .button-primary:not([hidden])"), null);
      assert.equal(await page.$(".an-beats button:last-child:not([hidden])"), null);
      await screenshot("analysis-try");
      await page.click(".an-unveil");
      assert.match(await page.$eval(".an-film-cap", n => n.textContent), /Stop Nf6\+/);
      assert.equal((await page.$$(".an-knight-arrow.t-threat")).length, 1);
      assert.equal((await page.$$(".an-ring.t-threat")).length, 2);
      await screenshot("analysis-defense");
      await page.click(".an-beats button:first-child");
      await page.waitForSelector(".an-watch", { visible: true });
      const predict = async () => {
        if (await page.$(".an-more:not([open]):not([hidden])")) await page.click(".an-more summary");
        await page.click(".an-lesson-tools .an-predict");
        assert.match(await page.$eval(".an-film-cap", n => n.textContent), /Play as White/);
        assert.equal(await page.$(".an-arrow, .an-knight-arrow, .an-ring"), null);
      };
      const chooseSquare = async (square) => {
        await page.focus('.an-key[data-square="' + square + '"]');
        await page.keyboard.press("Enter");
      };
      await predict();
      await chooseSquare("e4");
      await chooseSquare("c5");
      assert.match(await page.$eval(".an-film-cap", n => n.textContent), /Nc5 is legal/);
      await page.click(".an-nudge");
      assert(await page.$(".an-ring"));
      await chooseSquare("e4");
      await chooseSquare("d6");
      assert.match(await page.$eval(".an-step-meta", n => n.textContent), /game reply/);
      const rewind = async () => {
        await page.click(".an-beats button:first-child");
        await page.click(".an-beats button:first-child");
      };
      await rewind();
      await predict();
      await screenshot("analysis-predict");
      await page.click(".an-beats button:last-child");
      await page.waitForSelector(".an-knight-arrow");
      assert.equal(await page.$eval(".an-notation", n => n.textContent), "Nf6+");
      await rewind();
      await predict();
      await chooseSquare("e4");
      await chooseSquare("f6");
      await page.waitForSelector(".an-pick");
      assert.equal(await page.$(".an-knight-arrow"), null);
      await chooseSquare("h1");
      assert.match(await page.$eval(".an-film-cap", n => n.textContent), /Try another square/);
      await chooseSquare("d7");
      await chooseSquare("d7");
      assert.equal((await page.$$(".an-knight-arrow")).length, 1);
      await screenshot("analysis-target");
      await page.click('.an-pick[data-square="e8"]');
      assert.equal((await page.$$(".an-knight-arrow")).length, 2);
      assert.match(await page.$eval(".an-step-meta", n => n.textContent), /Fork found · Engine line/);
      await screenshot("analysis-found");
      await page.click(".an-choices button:first-child");
      await rewind();
      await page.click(".an-beats .an-watch");
      assert.equal(await page.$eval(".an-meter-score", n => n.textContent), "90% → 37%");
      assert.match(await page.$eval(".an-film-cap", n => n.textContent), /becomes a knight/);
      await page.click(".an-beats button:last-child");
      assert.equal(await page.$eval(".an-meter-score", n => n.textContent), "90% → 37%");
      assert.match(await page.$eval(".an-film-cap", n => n.textContent), /Their knight moves to d6/);
      assert.equal(await page.$eval(".an-notation", n => n.textContent), "Nd6+");
      await page.click(".an-choices button:last-child");
      assert.match(await page.$eval(".an-step-meta", n => n.textContent), /Engine line/);
      assert.match(await page.$eval(".an-film-cap", n => n.textContent), /attacks your king and queen/);
      assert.equal(await page.$$eval(".an-knight-arrow.t-threat", arrows => arrows.length), 2);
      await screenshot("analysis-fork");
      await page.click(".an-beats button:last-child");
      assert.equal(await page.$eval(".an-notation", n => n.textContent), "h1=Q+");
      assert.match(await page.$eval(".an-film-cap", n => n.textContent), /must answer the check/);
      assert.deepEqual(await page.$$eval(".an-option img", imgs => imgs.map(img => img.src.split("/").pop())), ["bN.svg", "bQ.svg"]);
      await page.click(".an-option:first-child");
      assert.match(await page.$eval(".an-film-cap", n => n.textContent), /becomes a knight/);
      await page.click(".an-option:last-child");
      await screenshot("analysis-compare");
      await page.click(".an-beats button:last-child");
      assert.equal(await page.$(".an-arrow"), null);
      assert.doesNotMatch(await page.$eval(".an-film-cap", n => n.textContent), /becomes a queen|h1=Q/);
      assert.equal(await page.$$eval(".an-key", keys => keys.length), 64);
      await page.focus('.an-key[data-square="h2"]');
      await page.keyboard.press("Enter");
      await page.keyboard.press("ArrowUp");
      await page.keyboard.press("Enter");
      const request = page.waitForRequest(req => req.url().endsWith("/moment/try"));
      // Finish the promotion by keyboard. Focus should stay on a meaningful square.
      await page.focus(".an-promote button:nth-child(4)");
      await page.keyboard.press("Enter");
      assert.equal(JSON.parse((await request).postData()).uci, "h2h1n");
      await page.waitForSelector(".an-knight-arrow.t-threat");
      assert.equal((await page.$$(".an-knight-arrow.t-threat")).length, 2);
      assert.equal((await page.$$(".an-ring.t-threat")).length, 2);
      const feedback = await page.$eval(".an-film-cap", n => n.innerText);
      assert.match(feedback, /fork/i);
      assert.match(feedback, /played|game move|in your game/i);
      await screenshot("analysis-failed-defense");
      assert(await page.evaluate(() => document.activeElement.matches(".an-key")));
      assert.equal(await page.evaluate(() => document.activeElement.dataset.square), "h1");
      const reset = ".an-beats button:last-child";
      assert.equal(await page.$eval(reset, n => n.textContent), "Reset position");
      assert.equal(await page.$(reset + ".button-primary"), null);
      await page.click(reset);
      await page.waitForSelector('.an-key[data-square="h2"][aria-pressed=false]');
      assert.equal(await page.$eval(reset, n => n.hidden), true);
      const hint = ".an-beats .an-defense-hint";
      assert.equal(await page.$eval(hint, n => n.textContent), "Hint");
      await page.click(hint);
      assert.equal(await page.$eval(hint, n => n.textContent), "Show move");
      await page.click(hint);
      assert.match(await page.$eval(".an-notation", n => n.textContent), /h1=Q/);
      assert.equal(await page.$eval(".an-film-tail", n => n.hidden), true);
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await screenshot("analysis");
      await page.click(".an-beats button:first-child");
      if (await page.$(".an-more:not([open]):not([hidden])")) await page.click(".an-more summary");
      await page.waitForSelector('.an-moment a[href="/drills?moment=smoke"]', { visible: true });
      await toggleOptions();
      await page.focus('[role="tab"][aria-selected="true"]');
      await page.keyboard.press("ArrowRight");
      await page.waitForSelector(".an-decided-chips");
      assert.equal(await page.$eval(".an-options", b => b.getAttribute("aria-expanded")), "false");
      await page.click(".an-decided-chips button:nth-child(4)");
      await page.waitForSelector(".an-decided-facts");
      assert.match(await page.$eval(".an-decided-facts", n => n.textContent), /Ungraded.*2:08/);
      await page.click(".an-decided-lead button");
      await page.click(".an-decided-chips button:first-child");
      const firstGuess = await page.evaluate(() => JSON.parse(localStorage.getItem(
        Object.keys(localStorage).find(k => k.startsWith("chess-rivet:decided:v2:") && !k.endsWith(":latest") && !k.endsWith(":causes")))));
      assert.equal(Object.values(firstGuess)[0], "clock");
      await page.goBack();
      await page.waitForSelector(".an-moment .an-beats");
      assert.equal(new URL(page.url()).searchParams.get("ply"), "0");
      await page.goto(origin + "/analysis?view=moment&game=demo");
      await page.waitForSelector(".an-moment-picker");
      assert.equal(await page.$eval(".an-moment .an-head", n => n.textContent), "No mistakes found in this game.");
      assert.equal(await page.$(".an-moment .an-beats"), null);
      await page.select(".an-moment-picker", "0");
      await page.waitForSelector(".an-moment .an-beats");
    }

    await page.goto(origin + (mock ? "/timeline?gameId=demo#ply-0" : "/timeline"));
    await page.waitForSelector(mock ? ".rv-caption" : ".rv-entry");
    assert.equal(new URL(page.url()).pathname, "/games");
    if (mock) {
      assert.match(await page.$eval(".rv-caption", n => n.innerText), /h1=N/);
      const replay = new URL(await page.$eval('.rv-caption a[href^="/analysis"]', a => a.href));
      assert.deepEqual(Object.fromEntries(replay.searchParams), {
        view: "moment", game: "demo", ply: "0", hash: "fork-revision",
      });
    }
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await screenshot("timeline");
    if (mock && width === 390) {
      // The report and Games share a destination. Keep it accessible across rotation.
      await openMenu();
      const current = '.app-nav a[aria-current="page"]';
      assert.equal(await page.$eval(current, a => a.getAttribute("href")), "/games");
      await page.focus(current);
      const phone = page.viewport();
      await page.setViewport({ ...phone, width: 844, height: 390 });
      await page.waitForSelector(".site-menu-toggle", { hidden: true });
      assert(await page.$(current + ":focus"));
      await page.setViewport(phone);
      await page.waitForSelector(".site-menu-toggle:focus");
      await page.keyboard.press("Enter");
      await page.waitForSelector("#site-menu:popover-open");
      await page.keyboard.press("Escape");
      await page.waitForSelector("#site-menu", { hidden: true });
      assert(await page.$(".site-menu-toggle:focus"));
    }

    await page.goto(origin + "/progress");
    if (mock) {
      await page.waitForSelector("#app [role=alert]");
      await button("Try again").click();
    }
    await page.waitForSelector(".progress-hero");
    if (mock) {
      const recent = await page.$eval(".recent-analysis a", a => ({ href: a.href, text: a.textContent }));
      assert.match(recent.text, /Lesson · Move 14 vs /);
      assert.equal(new URL(recent.href).pathname, "/analysis");
      assert.deepEqual(Object.fromEntries(new URL(recent.href).searchParams), {
        view: "moment", game: "demo", ply: "0", hash: "fork-revision",
      });
      const lastTry = await page.$eval(".recent-analysis", n => n.outerHTML);
      assert.match(lastTry, /didn.t hold.*Hint used.*Excluded from stats/i);
      assert.doesNotMatch(lastTry, /h1=[NQ]|Nf6/);
    }
    await screenshot("progress");
    if (mock) {
      const viewport = page.viewport();
      if (width === 390) await page.setViewport({ ...viewport, width: 360 });
      assert.equal(await page.$(".progress-disclosure[open]"), null);
      assert.match(await page.$eval(".progress-hero", n => n.textContent), /8 of 20.*3 of 20/);
      await page.click('[data-section="practice"] > summary');
      assert.notEqual(await page.$eval(".practice-effect select", n => n.value), "fork");
      await page.select(".practice-effect select", "fork");
      const comparison = () => page.$eval('.practice-effect [aria-live="polite"]', n => n.textContent);
      assert.match(await comparison(), /8 of 20.*3 of 20.*This mistake showed up in fewer games after practice\. 5 fewer out of 20\..*Opponents/);
      assert.deepEqual(await page.$$eval(".practice-effect meter", meters => meters.map(m => m.ariaLabel)), ["Before", "After"]);
      if (width === 390) await screenshot("comparison");
      await page.select(".practice-effect select", "pin");
      assert.match(await comparison(), /same number of games before and after practice/);
      assert.doesNotMatch(await page.$eval(".practice-effect .practice-verdict", n => n.textContent), /percentage points/);
      assert.match(await page.$eval(".practice-effect .practice-caveat", n => n.textContent), /don’t show what caused/);
      await page.select(".practice-effect select", "promotion");
      assert.match(await comparison(), /About the same so far\. 1 more game after practice is too close to tell\..*Small sample/);
      await page.select(".practice-effect select", "skewer");
      assert.match(await comparison(), /Before 1 of 1 · After 0 of 1.*Too few games/);
      assert.doesNotMatch(await comparison(), /percentage|%|more games|fewer games/);
      assert.equal(await page.$(".practice-effect meter"), null);
      if (width === 390) {
        await screenshot("small-sample");
        await page.setViewport(viewport);
      }
      await page.select(".practice-effect select", "endgame");
      assert.match(await page.$eval(".practice-effect", n => n.textContent), /checked so far.*before.*after graded Endgame practice/);
      await page.click('[data-section="weekly"] > summary');
      await page.select(".trend-card select", "fork");
      assert(await page.$('.trend-current-summary a[href="/drills?moment=smoke"]'));
      assert.equal(await page.$eval(".trend-bars", (node) => node.children.length), 12);
      assert.equal(await page.$eval(".trend-no-games", (node) => node.title.split(" · ").at(-1)), "No games checked");
      assert.match(await page.$eval(".trend-zero", (node) => node.title), /0 lessons · 6 games · 0 per game/);
      await page.click(".trend-plot ~ details summary");
      assert.match(await page.$eval(".trend-plot ~ details tbody", (node) => node.textContent), /No games——/);
      await page.click('[data-section="types"] > summary');
      assert.match(await page.$eval(".progress-recent tbody", node => node.textContent), /Other \(older games\)1/);
      failProgress = true;
      await page.select(".progress-recent select", "500");
      await page.waitForSelector(".progress-recent [role=alert]");
      assert.equal(await page.$eval(".progress-recent select", n => n.value), "30");
      assert.match(await page.$eval(".progress-summary", n => n.textContent), /30 games/);
      await button("Retry 500 games").click();
      await page.waitForFunction(() => document.querySelector(".progress-summary")?.textContent.startsWith("500 games"));
      assert.equal(await page.$eval(".practice-effect select", n => n.value), "endgame");
      await page.select(".practice-effect select", "fork");
      assert.equal(await page.$eval(".trend-card select", n => n.value), "fork");
      assert(await page.$eval(".trend-card details", n => n.open));
      assert.equal(await page.$eval(".progress-recent select", n => n.value), "500");
      assert.match(await page.$eval(".progress-summary", (node) => node.textContent), /500 games · 250 lessons · 0\.5 per game/);
    }
    await screenshot("progress-expanded");
    if (mock) {
      // The unscored link reopens this exact loss, with hints hidden. Try a different promotion.
      await Promise.all([page.waitForNavigation(), page.click(".recent-analysis a")]);
      await page.waitForSelector(".an-beats button:last-child");
      await page.click(".an-beats button:last-child");
      await page.waitForSelector(".an-unveil", { visible: true });
      // Moving the queen out of the fork resolves it. Reset must restore the
      // original question without revealing the opponent's move.
      const boardTop = () => page.$eval(".an-moment .an-stage", board => Math.round(board.getBoundingClientRect().top + scrollY));
      const beforeDefense = await boardTop();
      for (const square of ["d7", "d8"]) {
        await page.focus('.an-key[data-square="' + square + '"]');
        await page.keyboard.press("Enter");
      }
      await page.waitForFunction(() => document.querySelector(".an-meter:not([hidden]) .an-meter-score")?.textContent.includes("87%"));
      assert.match(await page.$eval(".an-head", n => n.innerText), /stopped their fork/);
      if (width === 390) assert.equal(await boardTop(), beforeDefense);
      assert.equal(await page.$(".an-ring.t-threat, .an-knight-arrow.t-threat"), null);
      await screenshot("analysis-quiet-defense");
      await page.click(".an-beats button:last-child");
      await page.waitForSelector(".an-unveil", { visible: true });
      assert.match(await page.$eval(".an-head", n => n.innerText), /had a fork ready/);
      if (width === 390) assert.equal(await boardTop(), beforeDefense);
      assert.doesNotMatch(await page.$eval(".an-moment", n => n.innerText), /Nf6|f6/);
      for (const square of ["h2", "h1"]) {
        await page.focus('.an-key[data-square="' + square + '"]');
        await page.keyboard.press("Enter");
      }
      const request = page.waitForRequest(req => req.url().endsWith("/moment/try"));
      await page.click(".an-promote button:first-child");
      assert.equal(JSON.parse((await request).postData()).uci, "h2h1q");
      await page.waitForFunction(() => document.querySelector(".an-meter:not([hidden]) .an-meter-score")?.textContent.includes("90%"));
      assert.match(await page.$eval(".an-film-cap", n => n.innerText), /Your move[\s\S]*check[\s\S]*Play your defense/i);
      assert.doesNotMatch(await page.$eval(".an-head", n => n.innerText), /had a fork ready/i);
      assert.doesNotMatch(await page.$eval(".an-moment", n => n.innerText), /Nf6/);
      // The check buys a tempo. The fork is still possible after Ke2.
      assert.equal((await page.$$(".an-ring.t-threat")).length, 2);
      assert.equal((await page.$$(".an-knight-arrow.t-threat")).length, 0);
      await screenshot("analysis-held-defense");
      await page.goto(origin + "/progress");
      await page.waitForSelector(".progress-hero");
      const attempt = await page.$eval(".recent-analysis", n => n.innerText);
      assert.match(attempt, /Fork .*check bought time.*threat remained.*Excluded from stats/i);
      assert.doesNotMatch(attempt, /matched the engine/i);
      assert(await page.$(".recent-analysis .an-stage[inert] .an-piece"));
      assert.doesNotMatch(attempt, /Hint used/);
      assert.doesNotMatch(await page.$eval(".recent-analysis", n => n.outerHTML), /h1=[NQ]|Nf6/);
      assert.match(await page.$eval(".progress-hero", n => n.textContent), /8 of 20.*3 of 20/);
      await screenshot("progress-second-try");
    }

    if (mock) {
      assert.equal(await page.$eval(".progress-action", (node) => node.textContent), "Practice this theme");
      await Promise.all([page.waitForNavigation(), page.click('.progress-action[href="/drills?moment=smoke"]')]);
    } else await page.goto(origin + "/drills");
    await page.waitForSelector('#app .puzzle-panel[aria-busy="false"], #app .puzzle-finish[aria-busy="false"]');
    assert.deepEqual(await page.$$eval('#app [role="alert"]', (alerts) => alerts.map((alert) => alert.textContent)),
      [], "Puzzles should load without an alert");
    await screenshot("puzzles");
    if (mock) {
      // The first tap answers the square question, even when it lands on our own piece.
      await page.click(cell("f7"));
      await page.waitForSelector(`${cell("f7")} .bd-hint`);
      assert.equal(await page.$(".bd .is-target"), null);
      await assertDeselect();
      await centerBoard();
      const f7 = await center("f7");
      const g7 = await center("g7");
      await page.evaluate(() => { document.documentElement.dataset.theme = "light"; });
      await page.mouse.move(f7.x, f7.y);
      await page.mouse.down();
      await page.waitForSelector(`${cell("a7")} .bd-ring`);
      await assertMarkers(false);
      await page.mouse.up();
      await page.click(cell("f7"));
      await page.waitForSelector(".bd .is-target", { hidden: true });
      await page.mouse.down({ button: "right" });
      await page.mouse.move(g7.x, g7.y, { steps: 4 });
      await page.mouse.up({ button: "right" });
      await page.waitForSelector(".board .bd-user-arrow");
      await page.keyboard.press("Escape");
      assert.equal(await page.$(".board .bd-user-arrow"), null);
      for (const label of ["Show hint", "Show square hint", "Show answer"]) {
        await page.waitForFunction(text => document.querySelector(".puzzle-quiet")?.textContent === text, {}, label);
        await page.click(".puzzle-quiet");
      }
      await page.waitForSelector(".puzzle-board .bd-arrow");
      assert.match(await page.$eval(".puzzle-heading", n => n.textContent), /Answer · Qg7#/);
      assert.match(await page.$eval(".puzzle-answer", n => n.textContent), /queen from f7 to g7/);
      await Promise.all([page.waitForNavigation(), page.click('.puzzle-modes a[href="/drills?mode=blitz"]')]);
      const next = ".blitz-panel .button-primary";
      await page.waitForSelector(next);
      assert.match(await page.$eval(".blitz-status", n => n.textContent), /4 from your Blitz games · 4 on recurring themes · 2 random tactics/);
      await page.select(".blitz-duration select", "12");
      assert.equal(await page.$eval(".blitz-clock strong", n => n.textContent), "12.0");
      await page.reload();
      await page.waitForSelector(".blitz-duration select");
      assert.equal(await page.$eval(".blitz-duration select", n => n.value), "12");
      await page.select(".blitz-duration select", "5");
      await screenshot("blitz-start");
      assert.equal(await page.$eval(".blitz-clock strong", n => n.textContent), "5.0");
      assert.equal(await page.$(".blitz .an-key"), null);
      await page.click(next);
      await page.waitForSelector('.blitz[data-state="playing"] .an-key');
      assert.equal(await page.$eval(".blitz-source", n => n.textContent), "Your game vs Rival · move 14");
      await screenshot("blitz");
      const box = await page.$eval(".blitz .an-stage", board => board.getBoundingClientRect().toJSON());
      const x = box.x + box.width / 16;
      const y = box.y + box.height * 15 / 16;
      if (width === 390) {
        await page.click(".board-tools button:first-child");
        const bounds = await page.$eval(".blitz .an-stage", board => board.getBoundingClientRect().toJSON());
        const stroke = await page.touchscreen.touchStart(x, bounds.y + bounds.height * .8);
        await stroke.move(x, bounds.y + bounds.height * .25);
        await stroke.end();
        await page.waitForSelector(".blitz .bd-user-arrow");
        await page.click(".board-tools button:first-child");
      } else {
        await page.mouse.click(x, y, { button: "right" });
        await page.waitForSelector(".blitz .bd-user-ring");
        await page.mouse.move(x, y);
        await page.mouse.down({ button: "right" });
        await page.mouse.move(x, box.y + box.height / 16, { steps: 6 });
        await page.mouse.up({ button: "right" });
        await page.waitForSelector(".blitz .bd-user-arrow");
      }
      const choose = async (square) => {
        await page.focus(`.blitz .an-key[data-square="${square}"]`);
        await page.keyboard.press("Enter");
      };
      if (width === 390) {
        const box = await page.$eval(".blitz .an-stage", board => board.getBoundingClientRect().toJSON());
        const drag = await page.touchscreen.touchStart(box.x + box.width / 16, box.y + box.height * 15 / 16);
        await assertMarkers(true);
        await drag.move(box.x + box.width / 16, box.y + box.height / 16);
        await drag.end();
      } else {
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x, y - box.height / 8);
        await assertMarkers(true);
        await page.keyboard.press("Escape");
        await page.mouse.up();
        assert.equal(await page.$(".blitz .an-dest, .blitz .is-dragged"), null);
        await choose("a1");
        await assertMarkers(true);
        await choose("a8");
      }
      await page.waitForSelector('.blitz[data-state="correct"] .an-arrow');
      assert.equal(await page.$(".blitz .bd-user"), null);
      assert.match(await page.$eval(".blitz-progress", n => n.textContent), /1 correct/);
      assert.match(await page.$eval(".blitz-source", n => n.textContent), /Blitz win vs Rival.*Ra3.*under time pressure/);
      assert.equal(await page.$(".blitz-source a"), null);
      await page.click(next);
      await page.waitForSelector('.blitz[data-state="timeout"] .an-arrow', { timeout: 8000 });
      assert.equal(await page.$(".blitz .an-key"), null);
      assert.deepEqual(await page.$$eval(".blitz .an-arrow", nodes => nodes.map(n => n.getAttribute("class"))), ["an-arrow t-good"]);
      assert.equal(await page.$eval(".blitz .an-stage", n => n.ariaLabel), "Time’s up · Checkmate. Back-rank mate. The rook checks along the rank. The king’s own pawns block its escape.");
      assert.match(await page.$eval(".blitz-status", n => n.textContent), /Time’s up · Checkmate/);
      assert.match(await page.$eval(".blitz-source", n => n.textContent), /Lichess · 1020 · Matched to your games/);
      assert.match(await page.$eval(".blitz-status p", n => n.textContent), /Back-rank mate/);
      await screenshot("blitz-timeout");
      await page.click(".blitz-retry button");
      await page.waitForSelector("[data-practicing] .an-key");
      await page.click(".retry-back");
      assert.match(await page.$eval(".blitz-status h2", n => n.textContent), /Time’s up/);
      await page.click(next);
      await choose("a1");
      await choose("a2");
      await page.waitForSelector('.blitz[data-state="miss"]');
      assert.equal(await page.$eval(".blitz-status h2", n => n.textContent), "Miss · Ra2");
      await page.click(".blitz-compare button:last-child");
      assert.equal(await page.$eval(".blitz-status h2", n => n.textContent), "Solution · Checkmate");
      assert.equal(await page.$$(".blitz .an-ring").then(nodes => nodes.length), 3);
      assert.equal(await page.$eval(".blitz-source", n => n.textContent), "Your Blitz loss vs Rival · In that game you played Ra3 on move 14 under time pressure.");
      assert.equal(await page.$eval(".blitz .an-stage", n => n.ariaLabel), "Solution · Checkmate. Back-rank mate. The rook checks along the rank. The king’s own pawns block its escape.");
      assert.equal(await page.$(".blitz-panel a"), null);
      await screenshot("blitz-miss");
      assert.match(await page.$eval(".blitz-status p", n => n.textContent), /^Back-rank mate/);
      assert(await page.$(".blitz .an-trace"));
      await page.click(".blitz-compare button:first-child");
      assert.equal(await page.$eval(".blitz-status h2", n => n.textContent), "Miss · Ra2");
      assert.deepEqual(await page.$$eval(".blitz .an-arrow", nodes => nodes.map(n => n.getAttribute("class"))), ["an-arrow t-threat"]);
      await page.click(".blitz-compare button:last-child");
      assert.equal(await page.$eval(".blitz-status h2", n => n.textContent), "Solution · Checkmate");
      for (let i = 3; i < 10; i++) {
        await page.click(next);
        assert.equal(await page.$(".blitz-source a"), null);
        await choose(i % 2 ? "c8" : "a1");
        await choose(i % 2 ? "c1" : "a8");
      }
      assert.match(await page.$eval(".blitz-progress", n => n.textContent), /Round complete8 \/ 10/);
      await screenshot("blitz-recap");
      for (const [i, outcome] of [[0, "win"], [4, "draw"]]) {
        await page.click(`.blitz-marks button:nth-child(${i + 1})`);
        assert.match(await page.$eval(".blitz-source", n => n.textContent), new RegExp(`Blitz ${outcome} vs Rival`));
        assert.equal(await page.$eval(".blitz-retry a[href^='/timeline']", n => n.getAttribute("href")),
          `/timeline?gameId=game%2F${i}#ply-26`);
      }
      assert.equal((await page.$$(".blitz-practice li")).length, 2);
      await page.click(".blitz-marks button:nth-child(3)");
      await page.click('.blitz-practice [aria-label="Retry puzzle 2 untimed"]');
      await page.waitForSelector(".blitz-board .an-key");
      await page.click(".blitz-marks button:nth-child(3)");
      await page.waitForSelector(".blitz-retry .study-action");
      assert.deepEqual(await page.$$eval(".blitz-retry a.review-link", nodes => nodes.map(n => n.getAttribute("href"))), [
        "/drills?moment=moment%2F2", "/analysis?game=game%2F2&view=moment&hash=pgn%2B2&ply=26",
      ]);
      await page.click('.blitz-practice [aria-label="Retry puzzle 3 untimed"]');
      await choose("a1");
      await choose("a8");
      await page.waitForFunction(() => document.querySelector(".blitz-status h2").textContent.startsWith("Correct"));
      assert.match(await page.$eval(".blitz-progress", n => n.textContent), /8 \/ 10/);
      const expected = await page.$eval(".blitz-progress .drill-meta", n => n.textContent.match(/Next puzzle target (\d+)/)?.[1]);
      assert.equal(expected, width === 1280 ? "1100" : "1200");
      const replay = page.waitForRequest(req => req.url().endsWith("/drills/blitz?level=" + expected));
      await page.click(next);
      await replay;
      await page.waitForSelector(".blitz:not([data-state])");
      assert.match(await page.$eval(".blitz-panel .drill-meta", n => n.textContent), /Best 8\/10/);
    }
    await openMenu();
    await Promise.all([page.waitForNavigation(), page.click("#switch-account")]);
    await page.waitForSelector("#login", { visible: true });
    assert.equal(await page.evaluate(() => Object.keys(sessionStorage).some(k => k.startsWith("chess-rivet:last-analysis:"))), false);
    await page.goto(origin + "/rematch");
    await page.waitForSelector("#login", { visible: true });
    if (mock) {
      await page.goto(origin + "/games");
      await signIn(player, "wrong-token");
      await page.waitForSelector("#login-error", { visible: true });
      assert.equal(await page.$eval("#login-error", (node) => node.textContent), "Check your owner token.");
      const importing = page.waitForResponse((response) =>
        response.url() === origin + api + "/import" && response.request().method() === "POST" && response.ok());
      await signIn();
      await importing;
      await page.waitForSelector(".rv-entry");
      assert.equal(await page.$eval(".rv-entry", n => n.dataset.ready), "true");
      await screenshot("games-examples");
      await Promise.all([page.waitForNavigation(), page.click(".rv-entry")]);
      await page.waitForSelector(".rv-caption");
      assert.equal(new URL(page.url()).searchParams.get("game"), demoGame.gameId);
      await screenshot("onboarding-review");
      console.log(`Games onboarding smoke passed at ${width}px (mock).`);
    }
    assert.deepEqual(errors, []);
    await page.close();
    console.log(`Rematch smoke passed at ${width}px (${mock ? "mock" : "live"}).`);
  }
} finally {
  await browser?.close();
  mock?.close();
}
