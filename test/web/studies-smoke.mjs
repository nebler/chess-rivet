import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Chess } from "chess.js";
import puppeteer from "puppeteer-core";
import { createClient } from "rivetkit/client";
import { example } from "../../src/web/lab/fork.ts";
import { hashPgn } from "../../src/domain/game-identity.ts";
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
  page.setDefaultTimeout(60000); // The first scan of a game takes long on a busy computer.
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
  await page.waitForSelector(".study-nav a");
  assert.equal(new URL(await page.$eval(".study-nav a", a => a.href)).pathname, "/analysis");
  await move("f6","g8");
  await page.waitForSelector(".match-result");
  assert.match(await page.$eval(".match-result", el => el.textContent), /Same position three times.*½–½/);
  await page.type(".study-coach textarea", "I repeated.");
  await page.click(".study-coach > .study-action button");
  await page.waitForSelector(".coach-log article");
  assert.doesNotMatch(await page.$eval(".study-coach", element => element.innerText), /Choose a Nemesis plan|Use this Nemesis plan/);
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
  // Test a real saved line. The runner picks a different reply to Bd3.
  const old = new Chess(example.fen);
  for (const lan of [example.mistake, example.check, "e1d1", "c2a1"]) old.move(lan);
  const oldPgn = old.pgn();
  const oldHash = hashPgn(oldPgn);
  await client.mistakeBank.get(["student"]).importRematch({
    gameId: "rematch:old-fork", pgnHash: oldHash, pgn: oldPgn, color: "white", externalId: "old-fork", provider: "rematch",
    result: "loss", termination: "resigned", rated: false, timeControl: "-", timeClass: null,
    playedAt: 124, myRating: 1300, opponentRating: 1450, opponent: "Nemesis", opening: "", url: "",
  }, "test-internal");
  await page.goto(url + "/analysis?" + new URLSearchParams({ game: "rematch:old-fork", hash: oldHash, view:"moment", ply:"0" }));
  // At phone widths the play-from-here action lives inside the lesson tools.
  await page.waitForSelector(".an-more > summary", { visible: true });
  await page.click(".an-more > summary");
  await page.waitForSelector(".an-actions .study-action button", { visible: true });
  await page.click(".an-actions .study-action button");
  await move("f1", "d3");
  await page.waitForSelector(".lab-nemesis-offer > button");
  await page.waitForSelector(".bd.playable");
  const board = () => page.$$eval(".bd [data-square]", squares => squares.map(s => s.getAttribute("aria-label")));
  const before = await board();
  assert.equal(before.length, 64);
  const writes = [];
  page.on("request", req => { if (req.method() !== "GET") writes.push(req.method()); });
  await page.click(".lab-nemesis-offer > button");
  const dialog = "dialog.lab-nemesis[open]";
  await page.waitForSelector(dialog);
  for (const square of ["b4", "c2", "d3", "c2"]) {
    await page.focus(`${dialog} .an-key[data-square="${square}"]`);
    await page.keyboard.press("Enter");
  }
  await page.waitForFunction(() => document.querySelector("dialog.lab-nemesis h2")?.innerText === "The defense worked");
  await page.click(dialog + " .button-primary");
  await page.waitForSelector(dialog, { hidden: true });
  assert.deepEqual(await board(), before);
  assert.deepEqual(writes, []);
  await page.reload();
  await page.waitForSelector(".lab-nemesis-offer > button");
  await page.waitForSelector(".bd.playable");
  assert.deepEqual(await board(), before);
  for (const result of ["draw", "win"]) {
    const id = "rematch:" + result;
    await client.mistakeBank.get(["student"]).importRematch({
      gameId: id, pgnHash, pgn, color: "black", externalId: result, provider: "rematch",
      result, termination: result === "draw" ? "agreed" : "resigned", rated: false, timeControl: "-", timeClass: null,
      playedAt: 125, myRating: 1300, opponentRating: 1450, opponent: "Nemesis", opening: "", url: "",
    }, "test-internal");
    const response = await fetch(url + "/api/players/student/studies", {
      method: "POST", headers: { authorization: "Bearer test-owner-token", "content-type": "application/json" },
      body: JSON.stringify({gameId: id, pgnHash, ply: 7}),
    });
    assert(response.ok, "create a study from the " + result);
    const study = await response.json();
    await page.goto(url + "/rematch?study=" + study.id + "&line=0");
    await page.waitForSelector(".study-nav a");
    const target = url + "/games?" + new URLSearchParams({game: id, ply: "7"});
    assert.equal(await page.$eval(".study-nav a", a => a.href), target);
    await page.goto(url + "/analysis?" + new URLSearchParams({game: id, view: "moment", ply: "7"}));
    await page.waitForFunction(target => location.href === target, {}, target);
  }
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
