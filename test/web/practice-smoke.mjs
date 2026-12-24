// Run after pnpm build:web. No external URL or persistent bank is accepted.
// Analysis films are recorded. Review, practice, grading and progress use a committed scan.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Chess } from "chess.js";
import puppeteer from "puppeteer-core";
import { DrillStore } from "../../src/actors/bank/drills.ts";
import { migrateBankSchema } from "../../src/actors/bank/schema.ts";
import { BankStore } from "../../src/actors/bank/store.ts";
import { judgeMove } from "../../src/drill/judge.ts";
import { createMistakeBankActor } from "../../src/actors/bank/actor.ts";
import { DAY } from "../../src/domain/recall.ts";
import { open } from "../drill/sqlite.ts";

const directory = await mkdtemp(join(tmpdir(), "practice-smoke-"));
const output = process.argv[2] ?? directory;
await mkdir(output, { recursive: true });
process.env.CHESS_PUZZLES_DIR = process.env.CHESS_RIVET_ANALYSIS_CACHE = directory;
const { buildReplay, parseGame } = await import("../../src/server/analysis/moment.ts");
const { readCached, storeCached } = await import("../../src/server/analysis/game-cache.ts");
const { startHttpServer } = await import("../../src/server/http.ts");
const sql = open(":memory:");
const store = new BankStore(sql), drills = new DrillStore(sql);
const playerId = "practicefixture", profileId = "fixture";
let now = Date.now();
const actions = createMistakeBankActor({
  profile: { profileId, profileVersion: "1" }, now: () => now,
  practiceCache: { readCached, storeCached, version: "smoke" },
}).config.actions;
const ctx = { db: sql, key: [playerId], vars: { store, scanSlots: 1 } };
const fixtures = [["f3", "e5", "g4", "Nc6", "e4"], ["e4", "d5", "Qg4", "Nc6", "d3"]].map(line => {
  const chess = new Chess();
  for (const move of line) chess.move(move);
  return chess;
});
const games = ["new", "older"].map((id, i) => ({
  gameId: id, externalId: id, provider: "chesscom", pgnHash: id, pgn: fixtures[i].pgn(),
  playedAt: 1700000000 - i, color: "black", result: "loss", termination: "resigned",
  rated: true, timeClass: "blitz", timeControl: "180", myRating: 700, opponentRating: 720,
  // A real game carries a long opening name and a source link: both must stay clear of the board.
  opponent: "Rival " + id, opening: i ? "" : "Englund Gambit Declined, Reversed Mokele Mbembe, Modern Variation", url: i ? "" : "https://www.chess.com/game/live/1",
  reviewPhase: "completed", momentCount: 0,
}));
const game = games[0];
const parsed = parseGame(game);
const move = { ply: 3, moveNumber: 2, san: "Nc6", before: 100, after: 60, drop: 40, confirmed: true };
const detail = buildReplay(parsed, 3, { moves: [move], source: "review", streak: {},
  replays: { 3: { best: "d8h4", bestLine: ["d8h4"], reply: ["e2e4"], mateIn: null } } });
detail.finding.headline = "You missed Qh4#.";
const story = { ...move, ...detail.finding, source: "review", practiceId: "new:ply:3", lesson: "missed-tactic",
  cost: detail.cost, focus: detail.focus };
const analysis = {
  "moment/scan": { state: "done", owner: game.color, moves: [move], decisivePly: 3 },
  "moment/at": detail,
  "decided/game": { status: "done", result: { story, plies: [], causes: ["tactic"], decisive: { ply: 4 } } },
  "streak/set": { selection: {}, losses: [game], results: { new: { story, pgnHash: game.pgnHash,
    decisive: { ...move, bestSan: "Qh4#", uci: "b8c6", fen: detail.fenBefore, reply: ["e4"], classification: { cause: "other" } } } } },
};
const imported = () => ({ playerId, gamesFound: 2, gamesReviewed: 2, gamesFailed: 0, discoveryStatus: "complete" });
const bank = {
  startImport: imported, getImportProgress: imported, listGames: () => ({ games }),
  getProgress: input => actions.getProgress(ctx, input),
  getReview: input => actions.getReview(ctx, input),
  nextDrill: ({ momentId }) => drills.forMoment(now, profileId, momentId),
  previewAttempt: async input => {
    const { position, pgn } = await drills.assigned(input, () => now);
    return judgeMove({ ...position, pgn }, input, { defaultProfileFingerprint: "recorded" });
  },
  drillLine: ({ fen }) => {
    const board = new Chess(fen);
    const line = ["e5", "e6", "d3", "c6"].map(san => {
      const m = board.move(san);
      return { from: m.from, to: m.to, uci: m.lan, san: m.san, fen: m.after };
    });
    return { line, accepted: true };
  },
  submitAttempt: input => drills.submit(input, () => now, position =>
    judgeMove(position, input, { defaultProfileFingerprint: "recorded" })),
};
let http, browser;
try {
  await migrateBankSchema(sql);
  for (const g of games) {
    await store.importGame(g, profileId, now);
    await store.enqueueReview(g.gameId, profileId);
    const claim = await store.claimReviewSlice({ gameId: g.gameId, profileId, now, leaseMs: 1000 });
    const main = g === game;
    const history = fixtures[games.indexOf(g)].history({ verbose: true });
    const fens = [history[0].before, ...history.map(m => m.after)];
    const lines = main ? [["e2e4"], ["d7d5"], ["d2d4"], ["d8h4"], ["d2d4"], ["d8h4"]]
      : [["d2d4"], ["e7e5"], ["e4d5"], ["c8g4"], ["g4g3"], ["c8g4"]];
    const data = { ...claim.review, totalSteps: fens.length, leaseUntil: 0 };
    await store.checkpointReviewSlice({ ...data, nextCursor: fens.length,
      evaluations: fens.map((fen, ply) => ({
        stepKey: "ply:" + ply, fen, evaluatedAt: now,
        eval: { cp: [0, 100, 0, main ? 9999 : 900, -100, 100][ply], pv: lines[ply],
          mate: main && ply === 3, mateIn: main && ply === 3 ? 1 : null },
      })),
    });
    assert(await store.commitReviewMoments({ ...data, moments: [], now }));
  }
  await sql.execute("UPDATE reviews SET profile_fingerprint='recorded', phase='completed'");
  const saved = await bank.getReview({ gameId: game.gameId, includeScan: true });
  assert.equal(saved.moments.length, 0);
  assert.equal(saved.practiceMoments[0].bestSan, "Qh4#");
  assert.deepEqual(saved.fixedPlies, []);
  http = await startHttpServer({ mistakeBank: { getOrCreate: () => bank } }, {
    port: 0, localAutoLogin: true, defaultPlayerId: playerId, ownerToken: "fixture", studyDir: directory, enableNemesisGit: false,
  });
  browser = await puppeteer.launch({ channel: "chrome", headless: true });
  for (const width of [1440, 390]) for (const theme of ["light", "dark"]) {
    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    page.setDefaultTimeout(7500);
    await page.setViewport({ width, height: width === 390 ? 844 : 800, isMobile: width === 390, hasTouch: width === 390 });
    await page.evaluateOnNewDocument(value => localStorage.setItem("chess-rivet:theme", value), theme);
    await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: theme === "dark" ? "reduce" : "no-preference" }]);
    await page.setRequestInterception(true);
    page.on("request", r => {
      const fixture = analysis[new URL(r.url()).pathname.split("/analysis/")[1]];
      return fixture ? r.respond({ contentType: "application/json", body: JSON.stringify(fixture) }) : r.continue();
    });
    const shot = name => page.screenshot({ path: join(output, name + "-" + width + "-" + theme + ".png") });
    // White hangs the queen. Review's real note and reply name Black's
    // answer one move early, including on the automatic reply playback path.
    await page.goto(http.url + "/review?game=older");
    await page.waitForSelector(".rv-caption a.button-primary");
    const noAnswer = async answer => {
      const shown = await page.$eval("#app", n => [n.innerText, ...Array.from(
        n.querySelectorAll("[aria-label],[title],[aria-valuetext]"), el =>
          [el.title, el.getAttribute("aria-label"), el.getAttribute("aria-valuetext")].join(" "))].join(" "));
      assert(!shown.includes(answer), shown);
    };
    await noAnswer("Bxg4");
    await page.keyboard.press("ArrowLeft");
    await noAnswer("Bxg4");
    await page.locator(".rv-position button:first-child").click(); // Compare moves
    await noAnswer("Bxg4");
    await page.locator(".rv-position button:last-child").click(); // Show move played
    await noAnswer("Bxg4");
    assert.equal(await page.$(".rv-board .an-arrow, .rv-play:not([hidden])"), null);
    if (theme === "light") {
      await new Promise(resolve => setTimeout(resolve, 1550));
      await noAnswer("Bxg4");
      assert.equal(await page.$(".rv-variation span, .rv-board .an-arrow"), null);
    }
    await shot("opponent");
    await page.keyboard.press("ArrowLeft");
    await noAnswer("Bxg4");
    await page.keyboard.press("m");
    await page.locator(".rv-caption button.quiet").click();
    await page.keyboard.press("ArrowLeft");
    assert.match(await page.$eval(".rv-caption", n => n.innerText), /Bxg4/);
    await page.locator(".rv-position button:first-child").click();
    await page.locator(".rv-position button:last-child").click();
    assert.match(await page.$eval(".rv-play", n => n.innerText), /Bxg4/);
    for (const [path, container] of [
      ["/games?game=new&ply=3", ".rv-caption"], ["/timeline?gameId=new#ply-3", ".rv-caption"], ["/review?game=new", ".rv-caption"],
      ["/analysis?view=moment", ".an-film-side"], ["/analysis?view=decided", ".an-film-side"], ["/analysis?view=streak", ".an-streak-side"],
    ]) {
      await page.goto(http.url + path);
      if (path.endsWith("decided")) await page.locator(".an-decided-chips button:last-child").click();
      const selector = container + " a.button-primary";
      await page.waitForSelector(selector, { visible: true });
      assert.equal(await page.$eval(selector, a => new URL(a.href).searchParams.get("moment")), story.practiceId);
      assert.equal((await page.$$(container + " .button-primary")).length, 1);
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      assert.doesNotMatch(await page.$eval("#app", n => n.innerText), /Qh4/, path);
      if (width === 390) {
        for (const [w, height] of [[375, 667], [390, 844]]) {
          await page.setViewport({ width: w, height, isMobile: true, hasTouch: true });
          await page.evaluate(() => document.fonts.ready);
          const box = await page.$eval(selector, a => {
            const board = document.querySelector(".an-stage").getBoundingClientRect();
            const link = a.getBoundingClientRect();
            // Board, then Practice directly under it: no sentence, name or link in between.
            const between = Array.from(document.querySelectorAll("main *")).filter(e =>
              !e.closest(".an-stage") && !a.contains(e) && e.getClientRects().length &&
              Array.from(e.childNodes).some(n => n.nodeType === 3 && n.textContent.trim())).filter(e => {
              const r = e.getBoundingClientRect();
              return r.top >= board.bottom - 1 && r.bottom <= link.top + 1;
            }).map(e => e.textContent.trim());
            return { boardTop: board.top, boardBottom: board.bottom, linkTop: link.top, linkBottom: link.bottom,
              // During a transition Chrome can subtract fractional bounds to get 43.999969 for a 44px link.
              linkHeight: Number(link.height.toFixed(3)), between };
          });
          assert(box.boardTop >= 0 && box.boardBottom <= box.linkTop && box.linkBottom <= height,
            path + " at " + w + " needs the board followed by Practice on screen " + JSON.stringify(box));
          assert(box.linkHeight >= 44, path + " at " + w + " needs a 44px Practice target " + JSON.stringify(box));
          if (container === ".rv-caption") {
            const controls = await page.$eval(".rv-controls", c => c.getBoundingClientRect().toJSON());
            assert(controls.top >= box.boardBottom && controls.top - box.boardBottom <= 10 && controls.bottom <= box.linkTop);
            const next = await page.$eval(".rv-controls button:nth-child(2)", c => c.getBoundingClientRect().toJSON());
            await page.touchscreen.tap(next.x + 22, next.y + 22);
            await page.waitForSelector('.rv-controls button:nth-child(2):disabled');
            assert.equal(await page.$eval(".rv-controls button:nth-child(2)", c => c.getBoundingClientRect().top), next.top);
            await page.keyboard.press("m");
            await page.waitForSelector(selector);
          } else assert.deepEqual(box.between, [], path + " at " + w + " has text between the board and Practice");
          if (path.endsWith("moment") && await page.$(".an-inspect")) {
            // Asking who covers a square writes below Practice: the button stays where it was.
            await page.$eval(".an-inspect", square => square.click());
            await page.waitForSelector(".an-pressure:not(:empty)");
            const asked = await page.$eval(selector, a => ({ top: a.getBoundingClientRect().top, bottom: a.getBoundingClientRect().bottom,
              text: document.querySelector(".an-pressure").getBoundingClientRect().top }));
            assert(Math.abs(asked.top - box.linkTop) < 1 && asked.text >= asked.bottom - 1,
              "Inspecting a square must not move Practice at " + w + " " + JSON.stringify({ asked, box }));
            await page.$eval(".an-inspect", square => square.click());
          }
          if (w === 375) await page.screenshot({ path: join(output, path.split(/[=/]/).at(-1) + "-" + container.slice(1) + "-375-" + theme + ".png") });
        }
      }
      await shot(path.split(/[=/]/).at(-1) + "-" + container.slice(1));
      if (path.startsWith("/review")) {
        assert.equal(await page.$(".rv-board .an-arrow.t-good, .rv-play"), null);
        assert(await page.$(".rv-board .an-arrow.t-played"));
        assert.doesNotMatch(await page.$eval(".rv-caption", n => n.textContent), /Qh4/);
        await page.keyboard.press("ArrowLeft");
        await noAnswer("Qh4");
        await page.locator(".rv-position button:first-child").click();
        await noAnswer("Qh4");
        await page.locator(".rv-position button:last-child").click();
        await noAnswer("Qh4");
        assert.equal(await page.$(".rv-board .an-arrow"), null);
        await page.keyboard.press("ArrowRight");
        await page.locator(".rv-caption button.quiet").click();
        // The mistake is told as a replay that ends with the better move.
        await page.waitForFunction(() => /Qh4/.test(document.querySelector(".rv-position strong").innerText), { timeout: 15000 });
        assert.match(await page.$eval(".rv-variation", n => n.innerText), /Qh4/);
        await shot("revealed");
        await page.keyboard.press("ArrowLeft");
        assert.equal(await page.$(".rv-caption a"), null, "opponent mistake");
        await page.keyboard.press("ArrowLeft");
        assert.doesNotMatch(await page.$eval(".rv-caption", n => n.innerText), /No puzzle/);
        assert.equal(await page.$(".rv-caption a.button-primary"), null, "unsaved owner mistake");
        await page.keyboard.press("m");
      }
      const loaded = page.waitForResponse(r => r.url().includes("/drills/next?"));
      await page.click(selector);
      const { assignment } = await (await loaded).json();
      assert.equal(assignment.source, "own");
      assert.equal(assignment.clearAnswer, true);
      assert.equal(assignment.context.momentId, story.practiceId);
      assert.equal(assignment.fen, detail.fenBefore);
      await page.waitForSelector(".puzzle-board .board.playable");
    }
    await page.goto(http.url + "/progress");
    await page.waitForSelector(".practice-queue a");
    assert.match(await page.$eval(".practice-queue", n => n.innerText), /2 waiting · 0 learning · 0 fixed/);
    await shot("progress");
    await page.goto(http.url + "/games");
    await page.waitForSelector(".practice-queue a");
    assert.match(await page.$eval(".practice-queue", n => n.innerText), /2 waiting · 0 learning · 0 fixed/);
    if (width === 390 && theme === "dark") {
      // The scheduler prioritises threats. Choose the mate fixture explicitly from Games.
      await page.locator('.rv-entry[href="/games?game=new"]').click();
      await page.locator('.rv-caption a.button-primary').click();
      await page.waitForSelector(".puzzle-board .board.playable");
      await page.waitForSelector(".practice-queue a");
      assert.match(await page.$eval("#app", n => n.innerText), /Find the best move/);
      await shot("own");
      async function solve(squares = ["d8", "h4"]) {
        const graded = page.waitForResponse(r => r.url().endsWith("/drills/attempts"));
        const progress = page.waitForResponse(r => r.url().includes("/progress?"));
        for (const sq of squares) await page.locator('[data-square="' + sq + '"]').click();
        const receipt = await (await graded).json();
        assert.equal(receipt.status, "graded");
        assert.equal(receipt.movePassed, true);
        return (await (await progress).json()).ownPractice;
      }
      const after = await solve();
      assert.deepEqual(after, { waiting: 1, learning: 1, fixed: 0, nextMomentId: "older:ply:3", retryAt: now + DAY });
      const next = '.line-footer a[href^="/drills?moment="]';
      await page.waitForSelector(next);
      assert.equal(await page.$eval(next, a => new URL(a.href).searchParams.get("moment")), "older:ply:3");
      assert(await page.$('.line-footer a[href="/games?game=new&ply=3"]'));
      assert.equal(await page.$eval(".line-footer", n => n.innerText.includes("Next mistake")), false, "only one mistake in this game");
      assert.match(await page.$eval(".practice-counts", n => n.innerText), /1 waiting · 1 learning · 0 fixed/);
      assert.match(await page.$eval("body", n => n.innerText), /Next review tomorrow/);
      assert.equal(await page.$$eval(".line-footer .button-primary, .line-footer .puzzle-primary", n => n.length), 1);
      assert.notEqual(await page.$eval(next, a => getComputedStyle(a).backgroundColor),
        await page.$eval(".line-footer button.control", b => getComputedStyle(b).backgroundColor));
      await shot("graded");
      await page.click(".line-footer .line-actions button.control");
      await page.waitForSelector(".puzzle-board .board.playable");
      assert.deepEqual(await solve(), after, "retry does not count twice");
      await page.waitForSelector(next);
      await page.click(next);
      await page.waitForSelector(".puzzle-board .board.playable");
      assert.match(await page.$eval(".puzzle-eyebrow", n => n.textContent), /Rival older/);
      await page.goto(http.url + "/games");
      await page.waitForSelector(".practice-queue a");
      assert.match(await page.$eval(".practice-queue", n => n.innerText), /1 waiting · 1 learning · 0 fixed/);
      await shot("queue-after");
      await page.click(".practice-queue a");
      await page.waitForSelector(".puzzle-board .board.playable");
      assert.match(await page.$eval("#app", n => n.innerText), /Find a better move/);
      assert.deepEqual(await solve(["c8", "g4"]), { waiting: 0, learning: 2, fixed: 0, nextMomentId: null, retryAt: now + DAY });
      await Promise.all([page.waitForNavigation(), page.locator('.line-footer a[href="/games?game=older&ply=3"]').click()]);
      await page.waitForSelector(".rv-moves [aria-current]");
      assert.equal(new URL(page.url()).searchParams.get("ply"), "3");
      await page.goto(http.url + "/games");
      await page.waitForSelector(".practice-queue span");
      assert.match(await page.$eval(".practice-queue", n => n.innerText), /0 waiting · 2 learning · 0 fixed/);
      assert.equal(await page.$(".practice-queue a"), null);
      await shot("queue-done");
      await page.goto(http.url + "/review?game=new");
      await page.waitForSelector(".rv-caption button.quiet");
      for (const days of [1, 3, 7]) {
        now += days * DAY;
        await page.goto(http.url + "/drills?moment=new:ply:3");
        await page.waitForSelector(".puzzle-board .board.playable");
        await page.waitForSelector(".practice-queue a");
        const queue = await solve();
        assert.equal(queue.fixed, days === 7 ? 1 : 0);
      }
      await page.goto(http.url + "/review?game=new");
      // A fixed mistake hides nothing any more.
      await page.waitForSelector(".rv-board .an-arrow.t-good");
      assert.equal(await page.$eval(".rv-play", n => n.innerText), "▶ Show why");
    }
    assert.deepEqual(errors, []);
    console.log("Practice links passed", width, theme);
    await context.close();
  }
  console.log("Graded Qh4# in memory. Queue now", (await bank.getProgress({ games: 1, weeks: 1 })).ownPractice);
} finally {
  await browser?.close();
  await http?.close();
  await sql.close();
  await rm(directory, { recursive: true, force: true });
}
