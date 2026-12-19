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
  evidence: evidence(forkFen, "h2h1n", "e4f6", { bestLine: [step(forkFen, "h2h1q")], threat: { square: "f6", uci: "e4f6" },
    explanation: ["Your king and queen stood a knight's jump apart.", "Their knight lands on f6 with check."] }) };
// A second turning point with a broken position must not take the page down.
const brokenMoment = { ...forkMoment, momentId: "broken", ply: 9, moveNumber: 19, fen: "not a fen", drop: 10 };

const clean = { ...captureGame, gameId: "clean", momentCount: 0 };
const scanned = { ...clean, gameId: "scanned" };
const reviews = {
  clean: { game: clean, moments: [], summary: { mistakes: 0, turningPoints: [], moves: [] } },
  scanned: { game: scanned, moments: [], summary: { mistakes: 1, turningPoints: [], moves: [{ ply: 4, grade: "mistake" }] } },
  capture: { game: captureGame, review: { phase: "completed" }, moments: [captureMoment], timeline: [] },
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
let practiceFirst = false;
const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (req.method === "GET" && await serveDrillWeb(url.pathname, res)) return;
  if (req.headers.authorization !== `Bearer ${token}`) return res.writeHead(401).end("{}");
  const path = url.pathname.slice(api.length);
  if (path === "/import-progress" || path === "/import") return send(res, { playerId: player, gamesFound: 4, gamesReviewed: 4,
    gamesFailed: 0, archivesFound: 1, backfillPending: false, discoveryStatus: "complete", indexFailure: null, etaSeconds: 0 });
  if (path === "/games") return send(res, { games: practiceFirst ? [{ ...forkGame, playedAt: captureGame.playedAt + 1 }, captureGame, clean, scanned] : [captureGame, forkGame, clean, scanned] });
  if (path === "/progress") return send(res, {
    playerId: player, totals: counts, lastGames: { limit: 10, ...counts }, previous: counts, weekly: [],
    ...(url.searchParams.get("games") === "1"
      ? { ownPractice: { waiting: 1, learning: 1, fixed: 0, nextMomentId: "fork-m" } }
      : { practicePending: true }),
  });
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
    assert.equal(await page.$eval(`${hero} .story-detail`, n => n.textContent), "dxe5 took your knight on e5.");
    assert.equal(await page.$eval(hero, n => n.dataset.consequence), "capture");
    assert.equal(await page.$eval(hero, n => n.dataset.step), "played");
    assert.equal((await page.$$(`${hero} .an-arrow.t-threat`)).length, 1);
    assert.equal((await page.$$(`${hero} .an-ring.t-threat`)).length, 1);
    assert.match(await page.$eval(`${hero} .an-stage`, n => n.getAttribute("aria-label")), /Arrow: their dxe5 from d6 to e5/);
    assert(await page.$(`.latest-review a[href^="/timeline?gameId=capture"]`), "review link stays");
    await page.waitForSelector("#game-clean + span .game-row-turn.clean");
    await page.waitForSelector("#game-scanned + span .game-row-turn.clean");
    assert.equal(await page.$eval("#game-clean + span .game-row-turn", n => n.textContent), "No mistakes");
    assert.equal(await page.$eval("#game-scanned + span .game-row-turn", n => n.textContent), "1 mistake");
    await page.waitForSelector(".practice-queue a");
    assert.equal(await page.$eval(".practice-queue", n => n.innerText), "1 waiting · 1 learning · 0 fixed");
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "no sideways scroll on Games");
    assert.equal(await page.$eval(".import-summary", n => n.dataset.status), "done");
    assert.equal(await page.$eval(".import-counts", n => [n.querySelector("dd").textContent, n.querySelector("dt").textContent].join(" ")), "4 games checked");
    // Every part of the context line is separated, however it wraps.
    assert.match(await page.$eval(".latest-context", n => n.innerText.replace(/\s+/g, " ")), /· White · lost\s?(·\s)?vs Rival 1500$/);
    if (width === 390) assert.match(await page.$eval(".latest-context", n => n.innerText), /White · lost · vs Rival/);
    if (width === 390) {
      await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
      await page.evaluate(() => scrollTo(0, 0));
      const box = await page.$eval(".latest-review", hero => {
        const r = (sel) => hero.querySelector(sel).getBoundingClientRect();
        return { reason: r(".statement").bottom, swing: r(".swing").bottom, board: r(".an-stage").top };
      });
      assert(box.board < box.reason && box.board < box.swing, `board before explanation: ${JSON.stringify(box)}`);
      assert(box.swing <= 844, `hero win chance visible without scrolling: ${JSON.stringify(box)}`);
      await page.screenshot({ path: join(output, "games-top-390.png") });
    }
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

    // Game review: the practice fork names and outlines its targets at once, but the route waits.
    await page.goto(origin + "/timeline?gameId=fork");
    await page.waitForSelector(".report-moment .story");
    const card = "#moment-1 .story";
    assert.equal(await page.$eval(card, n => n.dataset.guarded), "true");
    // What's at stake (your outlined king and queen, a fork) shows at once; nothing names the attacker.
    const guardedState = async (label, before = false) => {
      assert.equal(await page.$eval(card, n => n.dataset.guarded), "true", label);
      assert.equal(await page.$eval("#moment-1 .moment-headline", n => n.textContent), "That allowed a fork of your king and queen.", label);
      assert.equal(await page.$eval(`${card} .story-detail`, n => n.textContent), before ? "Before h1=N. Black to move."
        : "Outlined: your king on e8 and queen on d7. Find the move that hits both, then show the threat.", label);
      assert.equal((await page.$$(`${card} .an-ring.t-threat`)).length, before ? 0 : 2, `targets outlined after your move (${label})`);
      assert.equal((await page.$$(`${card} .an-arrow, ${card} .an-knight-arrow`)).length, 0, `no route before the reveal (${label})`);
      // Everything a reader or screen reader gets: visible text outside the board, plus every label.
      const said = await page.$eval("#moment-1", n => {
        const copy = n.cloneNode(true);
        for (const hidden of copy.querySelectorAll("[hidden], .an-stage")) hidden.remove();
        return [copy.textContent, ...[...n.querySelectorAll("[aria-label]")].map(e => e.getAttribute("aria-label"))].join(" | ");
      });
      assert.doesNotMatch(said, /Nf6|f6|e4|h1=Q|knight lands|their knight/i, `nothing names the attacker (${label}): ${said}`);
      assert.equal(await page.$eval(`${card} [data-step="reply"]`, n => n.hidden), true, `reply step waits for the reveal (${label})`);
      assert.equal(await page.$eval("#moment-1 [data-after-reveal]", n => n.hidden), true, `the naming sentence waits (${label})`);
      // Takeaways about this position, or naming its attacker anywhere, wait too; the unrelated one stays.
      assert.equal((await page.$$(".review-insights .takeaway-wait:not([hidden])")).length, 2, `withheld takeaways say why (${label})`);
      const takeaways = await page.$$eval(".review-insights li p", ns => ns.map(n => [n.textContent, n.hidden]));
      assert.deepEqual(takeaways, [["The underpromotion left your king and queen exposed.", true], ["White’s knight decided the game.", true],
        ["You spent most of your clock early.", false]], `takeaways wait (${label})`);
      const page_ = await page.$eval("main", n => n.innerText);
      assert.doesNotMatch(page_, /White’s knight|knight lands/, `nothing on the page names the attacker (${label})`);
    };
    await guardedState("on load");
    assert.match(await page.$eval(".report-meta", n => n.textContent), /2 mistakes, 1 turning point/);
    assert.deepEqual(await page.$$eval(".turning-point", nodes => nodes.map(n => [n.closest("header").id, n.textContent])),
      [["ply-0", "Turning point"]]);
    assert.equal(await page.$eval("#moment-1 .tag b", n => n.textContent), "Blunder · missed threat");
    assert.equal(await page.$eval(`${card} .story-better`, n => n.textContent), "Show best move");
    assert.match(await page.$eval("#moment-1 h3", n => n.textContent), /Move 14 · You played h1=N/);
    // All engine free text on a practice position waits for the reveal, even a sentence that seems harmless.
    assert.deepEqual(await page.$$eval("#moment-1 .moment-copy > p", ns => ns.map(n => n.hidden)), [true, true]);
    // The win-chance drop is the estimate after your move, not proof the threat happened.
    assert.equal(await page.$eval("#moment-1 .swing-note", n => n.textContent), "The engine rates your move before your opponent replies.");
    assert.equal(await page.$(".latest-review .swing-note"), null);
    // Practice is beside the mistake, with the lesson below the board controls.
    assert(await page.$("#moment-1 .moment-heading a.button-primary"));
    assert.equal(await page.$eval("#moment-1 .story + .moment-copy > :first-child", n => n.className), "moment-actions");
    // Replaying before the reveal stops on your move and keeps everything hidden.
    if (width === 390) {
      assert.equal(await page.$eval(`${card} .story-replay`, n => n.offsetWidth), 0);
      assert.equal(await page.$eval(`${card} .story-better`, n => n.offsetWidth), 0);
      await page.tap(`${card} .story-options`);
    }
    await page.click(`${card} .story-replay`);
    await page.waitForFunction((sel) => document.querySelector(sel)?.dataset.step === "before", {}, card);
    await page.waitForFunction((sel) => document.querySelector(sel)?.dataset.step === "played", { timeout: 5000 }, card);
    await new Promise((resolve) => setTimeout(resolve, 1200));
    assert.equal(await page.$eval(card, n => n.dataset.step), "played", "replay stops before their reply");
    await guardedState("after replay");
    await page.click(`${card} [data-step="before"]`);
    await guardedState("before step", true);
    await page.click(`${card} [data-step="played"]`);
    assert.match(await page.$eval("#moment-1", n => n.textContent), /You played h1=N/);
    assert(await page.$('#moment-1 a.button-primary[href="/drills?moment=fork-m"]'), "practice is primary");
    assert(await page.$('#moment-1 a[href^="/analysis?"]'), "analysis replay link stays");
    assert(await page.$('#moment-1 a[href^="/games"]'), "history link stays");
    assert.equal(await page.$eval("#moment-2 .story-unavailable", n => n.textContent), "Position unavailable.");
    assert.equal(await page.$('#moment-2 a[href^="/drills?"]'), null);
    assert.match(await page.$eval("#moment-2 .moment-copy", n => n.innerText), /Can’t practice this position\. It couldn’t be read\./);
    if (width === 390) {
      // A move link lands on the board followed by Practice, then the explanation.
      await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
      await page.$eval("#ply-0", n => n.closest(".report-moment").scrollIntoView({ block: "start" }));
      const box = await page.$eval("#moment-1", card => {
        const r = (sel) => card.querySelector(sel).getBoundingClientRect();
        return { reason: r(".moment-headline").top, swing: r(".swing").bottom, board: r(".an-stage").bottom, practice: r("a.button-primary").top };
      });
      await page.screenshot({ path: join(output, "review-top-390.png") });
      assert(box.board <= box.practice && box.practice < box.reason, `board, Practice, explanation: ${JSON.stringify(box)}`);
      assert(box.swing <= 844, `win chance visible without scrolling: ${JSON.stringify(box)}`);
    }
    await page.$eval(card, n => n.scrollIntoView({ block: "center" }));
    await page.screenshot({ path: join(output, `review-guarded-${width}.png`) });
    // Keyboard: Enter on "Show threat" reveals it and moves focus to the threat step.
    await page.focus(`${card} .story-reveal`);
    await page.keyboard.press("Enter");
    assert.equal(await page.$eval(card, n => n.dataset.guarded), "revealed");
    assert.equal(await page.$(`${card} .story-reveal`), null, "the reveal control goes once used");
    assert.equal(await page.$eval(card, n => n.dataset.step), "played", "the threat is drawn on the position after your move");
    // Nf6+ was the threat; Nd6+ is what was played. Headline, detail and controls agree.
    assert.equal(await page.$eval("#moment-1 .moment-headline", n => n.textContent), "That allowed Nf6+, a fork of your king and queen.");
    assert.equal(await page.$eval(`${card} .story-detail`, n => n.textContent),
      "Nf6+ from e4 would fork your king on e8 and queen on d7. In the game they played Nd6+ instead, which checked your king but did not fork your queen.");
    assert.equal(await page.$eval(`${card} [data-step="reply"]`, n => n.textContent), "Threat Nf6+");
    assert.equal(await page.$eval(`${card} [data-step="reply"]`, n => n.getAttribute("aria-label")), "The threat Nf6+, not played in the game");
    assert.equal(await page.$eval(`${card} .story-replay`, n => n.getAttribute("aria-label")), "Replay h1=N and the threat");
    assert.equal(await page.$eval("#moment-1 [data-after-reveal]", n => n.hidden), false, "the naming sentence shows after the reveal");
    assert.deepEqual(await page.$$eval(".review-insights li p", ns => ns.map(n => n.hidden)), [false, false, false], "takeaways show after the reveal");
    assert.equal(await page.$(".review-insights .takeaway-wait:not([hidden])"), null);
    assert.equal((await page.$$(`${card} .an-knight-arrow.t-threat`)).length, 1, "the threat arrow after your move");
    assert.equal((await page.$$(`${card} .an-ring.t-threat`)).length, 2);
    assert.equal(await page.evaluate(() => document.activeElement?.dataset.step), "reply", "focus moves to the reply step");
    await page.keyboard.press("Enter");
    assert.equal(await page.$eval(card, n => n.dataset.step), "reply", "Enter on the focused threat step shows it");
    assert.equal((await page.$$(`${card} .an-ring.t-threat`)).length, 2);
    assert.equal((await page.$$(`${card} .an-knight-arrow.t-threat`)).length, 2, "the knight reaches both targets");
    assert.match(await page.$eval(`${card} .an-stage`, n => n.getAttribute("aria-label")), /After the threat Nf6\+, not played in the game, Black at the bottom/);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "no sideways scroll on the review");
    await page.screenshot({ path: join(output, `review-revealed-${width}.png`) });
    await page.click(`${card} .story-better`);
    assert.match(await page.$eval(`${card} .story-detail`, n => n.textContent), /h1=Q\+/);
    assert(await page.$(`${card} .an-arrow.t-good`));
    await page.click(`${card} .story-better`);
    assert.equal(await page.$eval(card, n => n.dataset.step), "played");
    if (width === 390) {
      practiceFirst = true;
      for (const w of [375, 390]) {
        await page.setViewport({ width: w, height: w === 375 ? 667 : 844, isMobile: true, hasTouch: true });
        await page.goto(origin + "/games");
        await page.waitForSelector(".latest-review .actions a[href*='fork-m']");
        const actions = await page.$$eval(".latest-review .actions a", links => links.map(a => {
          const {left,right,top,bottom,height} = a.getBoundingClientRect();
          return {label:a.innerText, left,right,top,bottom,height};
        }));
        assert(actions.every(a => a.left >= 15 && a.right <= w - 15 && a.height >= 44 &&
          a.bottom <= (w === 375 ? 667 : 844)), JSON.stringify(actions));
        const hero = await page.$eval(".latest-review", el => ({
          board: el.querySelector(".an-stage").getBoundingClientRect().bottom,
          reason: el.querySelector(".statement").getBoundingClientRect().top,
        }));
        assert(hero.board <= actions[0].top && actions[0].top - hero.board <= 20 && actions[0].bottom <= hero.reason,
          JSON.stringify({ hero, actions }));
        assert.equal(actions[1].top, actions[2].top);
        await page.screenshot({path:join(output, "games-practice-" + w + ".png")});
        assert.deepEqual(actions.map(a => a.label), ["Practice this position","Lesson · Move 14","See mistakes"]);
        assert(await page.$('.latest-review .actions > a.button-primary:first-child[href="/drills?moment=fork-m"]'));
        assert.doesNotMatch(await page.$eval(".latest-review", e => e.innerText), /Nf6|h1=Q/);
      }
    }
    assert.deepEqual(errors, []);
    await page.close();
    console.log(`Games board smoke passed at ${width}px${reduced ? " (reduced motion)" : ""}.`);
  }
} finally {
  await browser.close();
  server.close();
}
