import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Chess } from "chess.js";
import puppeteer from "puppeteer-core";
import { createClient } from "rivetkit/client";
import { hashPgn } from "../../src/domain/game-identity.ts";
import { hasLedger } from "../../src/server/studies/selection.ts";
import { createLocalRivetHarness } from "../bank/rivet-harness.ts";

const harness = await createLocalRivetHarness(fileURLToPath(new URL("../match/runner.ts", import.meta.url)));
let client, browser, page;
try {
  await harness.start();
  client = createClient({ endpoint: harness.endpoint });
  const url = harness.events.findLast(e => e.event === "http").url;
  const chess = new Chess();
  for (const move of ["Nf3", "Nf6", "Ng1", "Ng8", "Nf3", "Nf6", "Ng1", "e5", "e4", "d5"]) chess.move(move);
  const pgn = chess.pgn();
  const gameId = "rematch:history";
  const pgnHash = hashPgn(pgn);
  await client.mistakeBank.getOrCreate(["student"]).importRematch({
    gameId, pgnHash, pgn, color: "black", externalId: "history", provider: "rematch",
    result: "loss", termination: "resigned", rated: false, timeControl: "-", timeClass: null,
    playedAt: 123, myRating: 1300, opponentRating: 1450, opponent: "Nemesis", opening: "", url: "",
  }, "test-internal");
  browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  });
  page = await browser.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  page.setDefaultTimeout(20000);
  await page.evaluateOnNewDocument(() => sessionStorage.setItem("chess-rivet:owner",
    JSON.stringify({ player: "student", token: "test-owner-token" })));
  await page.setViewport({ width: 1280, height: 900 });
  const move = async (from, to) => {
    await page.waitForSelector(".bd.playable");
    for (const square of [from, to]) {
      await page.focus('[data-square="' + square + '"]');
      await page.keyboard.press("Enter");
    }
  };
  const capture = async width => {
    await page.setViewport({ width, height: 844 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.screenshot({path:join(tmpdir(), "chess-study-"+width+".png"), fullPage:true});
  };
  await page.goto(url + "/analysis?" + new URLSearchParams({ game: gameId, hash: pgnHash, view:"moment", ply:"7" }));
  await page.waitForSelector(".an-actions .study-action button");
  await page.click(".an-actions .study-action button");
  await move("f6","g8");
  await page.waitForSelector(".match-result");
  assert.match(await page.$eval(".match-result", el => el.textContent), /Threefold repetition.*½–½/);
  await page.type(".study-coach textarea", "I repeated.");
  await page.click(".study-coach > .study-action button");
  await page.waitForSelector(".coach-log article");
  if (hasLedger()) {
    await page.click(".study-coach summary");
    await page.click(".study-coach details button");
    await page.waitForFunction(() => document.body.innerText.includes("Active for new Nemesis games"));
  }
  await capture(1280);
  await page.click(".study-switch button");
  await page.waitForSelector(".study-boards figure:nth-child(3)");
  await move("d7","d5");
  await page.waitForFunction(() => document.querySelector(".study-boards figure:last-child p").innerText.startsWith("d5 "));
  assert.equal(await page.$(".coach-log article"), null);
  await page.focus(".study-comparison input");
  await page.keyboard.press("Home");
  await page.waitForFunction(() => [...document.querySelectorAll(".study-boards figure p")].every(p => p.innerText === "Start"));
  await page.keyboard.press("End");
  await page.waitForFunction(() => document.querySelector(".study-boards figure:first-child p").innerText === "e5 e4 d5");
  await capture(390);
  await capture(360);
  await page.click(".study-switch a");
  await page.waitForSelector(".coach-log article");
  assert.match(await page.$eval(".coach-log", el => el.innerText), /I repeated/);
  await page.click(".study-coach .coach-log + div button");
  await page.waitForSelector(".study-boards figure:nth-child(4)");
  await page.waitForSelector(".coach-log article");
  assert.match(await page.$eval(".coach-log", el => el.innerText), /Line A · Ng8[\s\S]*I repeated/);
  assert.equal(await page.evaluate(() => sessionStorage.getItem("chess-rivet:rematch:student")), null);
  assert.deepEqual(errors, []);
  console.log("Historical takeover, independent lines, journal and comparison passed.");
} catch (error) {
  console.error(page?.url(), await page?.evaluate(() => document.body.innerText).catch(() => ""));
  throw error;
} finally {
  await browser?.close();
  await client?.dispose();
  await harness.close();
}
