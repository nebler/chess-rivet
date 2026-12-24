// Run after pnpm build:web: node --import tsx test/drill/feedback-smoke.mjs
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Chess } from "chess.js";
import puppeteer from "puppeteer-core";
import { DrillStore } from "../../src/actors/bank/drills.ts";
import { migrateBankSchema } from "../../src/actors/bank/schema.ts";
import { playLine } from "../../src/domain/threats.ts";
import { continuation } from "../../src/drill/continuation.ts";
import { judgeMove } from "../../src/drill/judge.ts";
import { createEngineService } from "../../src/engines/index.ts";
import { startHttpServer } from "../../src/server/http.ts";
import { open } from "./sqlite.ts";

const output = process.env.DRILL_FEEDBACK_OUTPUT ?? ".data/feedback-smoke";
const chrome = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const fen = "7k/5Q2/6K1/8/8/8/8/8 w - - 0 1";
const { end } = playLine(new Chess(fen), ["f7e6"]);
const bestLine = playLine(new Chess(fen), ["f7f8"]).steps;
const now = () => Date.UTC(2026, 11, 2, 12);
const token = "feedback-smoke-token";
const examples = [
  { profile: "phone", width: 390, height: 844, move: "f7e8", san: "Qe8#", passed: true },
  { profile: "desktop", width: 1280, height: 900, move: "f7e6", san: "Qe6", passed: false },
];
const directory = await mkdtemp(join(tmpdir(), "rivet-feedback-"));
process.env.CHESS_PUZZLES_DIR = directory;
await mkdir(output, { recursive: true });

// Production has one bank per player. Two players can start on the same board.
const banks = new Map(examples.map(({ profile }) => [profile, open(":memory:")]));
const engine = createEngineService();
let http;
let browser;
try {
  for (const [profile, sql] of banks) {
    await migrateBankSchema(sql);
    await sql.execute(`INSERT INTO games
      (game_id, provider, external_id, pgn_hash, pgn, played_at, color, result, termination,
       rated, time_control, my_rating, opponent_rating, opponent, opening, url, imported_at)
      VALUES (?, 'chesscom', ?, 'hash', ?, 1, 'white', 'draw', 'stalemate', 1, '600',
        700, 700, 'RookRiver', 'Unknown', '', 1)`, profile, profile, end.pgn());
    await sql.execute(`INSERT INTO moments
      (moment_id, revision_id, game_id, pgn_hash, profile_id, ply, move_number, kind, tags, pattern_key,
       before_win, after_win, drop_points, fen, played_uci, played_san, best_uci, best_san, evidence_json,
       motif, phase, side)
      VALUES (?, 'v', ?, 'hash', ?, 0, 1, 'thrown-win', '[]', 'thrown-win:queenEndgame',
        100, 50, 50, ?, 'f7e6', 'Qe6', 'f7f8', 'Qf8#', ?, '["queenEndgame"]', 'endgame', 'attack')`,
      profile, profile, profile, fen, JSON.stringify({
        bestLine, punishLine: [], cpBefore: 9999, cpAfter: 0, mateBefore: 1, mateAfter: null, classifierVersion: "fixture",
        conversion: { source: "engine" },
      }));
  }
  http = await startHttpServer({ mistakeBank: { getOrCreate: ([profile]) => {
    const store = new DrillStore(banks.get(profile));
    return {
      nextDrill: () => store.next(now(), profile),
      // As in the bank actor: a try is judged, and the line played out, before anything is saved.
      previewAttempt: async (input) => {
        const source = await store.assigned(input, now);
        return judgeMove({ ...source.position, pgn: source.pgn }, input, engine);
      },
      drillLine: (input) => continuation(engine, input.fen, input.move),
      submitAttempt: (input) => store.submit(input, now, (position) => judgeMove(position, input, engine)),
    };
  } } }, { ownerToken: token, port: 0, enableNemesisGit: false });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true });
  for (const { profile, width, height, move, san, passed } of examples) {
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.setViewport({ width, height });
    await page.goto(http.url + "/drills");
    await page.$eval("[name=player]", (node, value) => { node.value = value; }, profile);
    await page.type("[name=token]", token);
    await page.click("#login button");
    await page.waitForSelector(".puzzle-board .board.playable");
    assert.match(await page.$eval(".puzzle-instruction", (node) => node.textContent), /White to move.*Find a better move/);
    const placement = await page.evaluate(() => {
      const prompt = document.querySelector(".puzzle-instruction").getBoundingClientRect();
      const board = document.querySelector(".puzzle-board").getBoundingClientRect();
      return { below: prompt.top >= board.bottom && prompt.bottom <= innerHeight, beside: prompt.left > board.right,
        fits: document.documentElement.scrollWidth <= innerWidth };
    });
    assert(placement.fits && (width === 390 ? placement.below : placement.beside));
    await page.screenshot({ path: join(output, `prompt-${width}.png`), fullPage: true });

    const pending = page.waitForResponse((response) => response.url().endsWith("/drills/attempts"));
    await page.locator(`[data-square="${move.slice(0, 2)}"]`).click();
    await page.locator(`[data-square="${move.slice(2, 4)}"]`).click();
    const receipt = await (await pending).json();
    assert.equal(receipt.status, "graded");
    assert.equal(receipt.movePassed, passed);
    // The played-out result comes first. The move comparison opens from it.
    await page.waitForSelector(".line-footer .button-primary");
    assert.equal(await page.$eval(".line-prompt h2", n => n.textContent), passed ? "Checkmate" : "Stalemate");
    assert.match(await page.$eval(".line-prompt p", n => n.textContent), passed ? /Solved without help.*you played Qe6/ : /game ends after Qe6/);
    if (passed) assert.deepEqual(await page.$$eval(".line-path button", nodes => nodes.map(n => n.textContent)), [san]);
    else assert(await page.$$eval(".line-prompt > .line-actions button", nodes => nodes.some(n => n.textContent === "Try again")));
    assert(await page.$eval(".line-footer .button-primary", n => n.getBoundingClientRect().bottom <= innerHeight));
    await page.screenshot({ path: join(output, `result-${width}.png`), fullPage: true });
    await page.evaluate(() => [...document.querySelectorAll(".line-footer button")].find(n => n.textContent === "Compare moves").click());
    await page.waitForSelector(".puzzle-review");
    const more = await page.$(".puzzle-notes summary");
    assert(more);
    assert(await page.$eval(".puzzle-review :is(.puzzle-primary, .puzzle-retry)", n => n.getBoundingClientRect().bottom <= innerHeight));
    if (!passed) {
      assert.equal(await page.$$eval(".bd-closed", nodes => nodes.length), 3);
      assert.equal(await page.$$eval(".bd-guard", nodes => nodes.length), 3);
      assert.match(await page.$eval(".puzzle-explanation", n => n.textContent), /draw/);
      await page.click(".puzzle-lines button:nth-child(2)");
      await page.waitForFunction(() => document.querySelector(".puzzle-heading").textContent === "Checkmate");
      await page.click(".puzzle-lines button:first-child");
      await page.waitForSelector(".bd-closed");
    }
    await new Promise(resolve => setTimeout(resolve, 600));
    await page.screenshot({path:join(output, `feedback-${width}.png`),fullPage:true});
    await more.click();
    const feedback = await page.$eval(".puzzle-notes", (node) => node.textContent);
    assert.match(feedback, /Qe6 stalemates/);
    assert.match(feedback, /Qf8# gives checkmate/);
    if (passed) {
      assert.match(feedback, /Qe8# works/);
      assert.equal(await page.$eval(".puzzle-replay button:last-child", (node) => node.textContent), san);
    }
    assert(await page.evaluate(() => document.querySelector(".puzzle-explanation").getBoundingClientRect().bottom
      < document.querySelector(".puzzle-replay").getBoundingClientRect().top));
    await page.screenshot({ path: join(output, `notes-${width}.png`), fullPage: true });
    if (!passed) assert.match(await page.$eval(".puzzle-retry", n => n.href), /drills\?moment=/);
    await page.click(".puzzle-review :is(.puzzle-primary, .puzzle-next)");
    await page.waitForSelector(".puzzle-completed button");
    await page.click(".puzzle-completed button");
    await page.waitForSelector(".puzzle-review .puzzle-nemesis");
    const study = page.waitForRequest(req => req.method()==="POST" && req.url().endsWith("/studies"));
    await page.setRequestInterception(true);
    page.on("request",req=>req.url().endsWith("/studies") ? req.respond({status:200, contentType:"application/json",body:'{"id":"abc"}'}) : req.continue());
    const redirect = page.waitForNavigation();
    await page.click(".puzzle-nemesis");
    assert.deepEqual(JSON.parse((await study).postData()),{gameId:profile, pgnHash:"hash", ply:0});
    await redirect;
    assert.equal(new URL(page.url()).search, "?study=abc&line=0");
    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log("Passed 390 px and 1280 px feedback smoke with an accepted alternative and a stalemate correction.");
} finally {
  await browser?.close();
  await http?.close();
  await engine.close();
  for (const sql of banks.values()) await sql.close();
  await rm(directory, { recursive: true, force: true });
}
