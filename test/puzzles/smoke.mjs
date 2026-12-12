// Run after pnpm build:web: node --import tsx test/puzzles/smoke.mjs
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { DrillStore } from "../../src/actors/bank/drills.ts";
import { migrateBankSchema } from "../../src/actors/bank/schema.ts";
import { startHttpServer } from "../../src/server/http.ts";
import { open } from "../drill/sqlite.ts";

const output = process.env.PUZZLE_SMOKE_OUTPUT ?? ".data/puzzle-smoke";
const chrome = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
process.env.CHESS_PUZZLES_DIR = fileURLToPath(new URL("./fixtures", import.meta.url));
await mkdir(output, { recursive: true });

const sql = open(":memory:");
let http;
let browser;
try {
  await migrateBankSchema(sql);
  const store = new DrillStore(sql);
  const now = () => Date.UTC(2026, 11, 2, 12);
  const bank = {
    nextDrill: () => store.next(now(), "smoke"),
    submitAttempt: (input) => store.submit(input, now, () => { throw new Error("Catalog puzzles need no engine"); }),
  };
  const token = "puzzle-smoke-token";
  http = await startHttpServer({ mistakeBank: { getOrCreate: () => bank } }, {
    ownerToken: token, port: 0, enableNemesisGit: false,
  });
  const api = http.url + "/api/players/nebleroni/drills";
  assert.equal((await fetch(api + "/next")).status, 401);

  browser = await puppeteer.launch({ executablePath: chrome, headless: true });
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setViewport({ width: 390, height: 844 });
  await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: "dark" }]);
  await page.goto(http.url + "/puzzles");
  assert.equal(page.url(),http.url + "/drills");
  const alias = await fetch(http.url + "/puzzles/?mode=blitz", {redirect: "manual"});
  assert.equal(alias.headers.get("location"), "/drills?mode=blitz");
  await page.type("[name=player]", "nebleroni");
  await page.type("[name=token]", token);
  await page.click("#login button");
  await page.waitForSelector(".puzzle-board .board.playable");

  const button = (label) => page.locator(`::-p-xpath(//button[normalize-space(.)=${JSON.stringify(label)}])`);
  const cell = (square) => `[data-square="${square}"]`;
  // A finished move submits by itself; there is no confirm button.
  const play = async (from, to) => {
    const pending = page.waitForResponse((response) => response.url().endsWith("/drills/attempts"));
    await page.locator(cell(from)).click();
    await page.locator(cell(to)).click();
    return pending;
  };
  const noOverflow = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
  assert(await noOverflow());
  assert.equal(await page.$eval(".board", (node) => node.dataset.flipped), "false");

  const first = await play("e1", "a5", "Ba5+");
  const reply = await first.json();
  assert.equal(reply.status, "continue");
  assert.equal(reply.assignment.lastMove.san, "b6");
  await page.waitForFunction(() => document.querySelector(".puzzle-panel").textContent.includes("Opponent played b6."));
  assert(await page.$(`${cell("b6")} img[src$="/bP.svg"]`), "Expected the opponent pawn on b6");
  await page.screenshot({ path: join(output, "reply-390.png"), fullPage: true });

  const last = await play("f1", "d1", "Rxd1");
  const receipt = await last.json();
  assert.equal(receipt.status, "puzzle-complete");
  assert.equal(receipt.clean, true);
  await page.waitForSelector(".puzzle-review");
  await button("See exchange").click();
  await button("Recapture").click();
  await button("See their reply").click();
  await page.waitForSelector(".puzzle-review .puzzle-primary");
  assert(await noOverflow());
  await button("Finish daily set").click();
  await page.waitForFunction(() => document.querySelector(".puzzle-finish h2")?.textContent === "Daily set complete");
  assert.deepEqual(await page.$$eval(".puzzle-totals dd", (nodes) => nodes.map((node) => node.textContent)), ["1", "1", "1"]);
  await page.screenshot({ path: join(output, "finish-390.png"), fullPage: true });
  await page.reload();
  await page.waitForSelector(".puzzle-completed button");
  await page.setViewport({ width: 1280, height: 900 });
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all(document.getAnimations().filter(a => a.effect.getTiming().iterations !== Infinity)
      .map(a => a.finished.catch(() => {})));
  });
  await page.screenshot({ path: join(output, "finish-1280.png"), fullPage: true });
  await page.click(".puzzle-completed button");
  await page.waitForSelector(".puzzle-review");
  assert.equal(await page.$(".puzzle-lines"), null, "Catalog solutions do not have a game line");
  await button("Back to results").click();
  await page.waitForSelector(".puzzle-completed");
  const retried = await fetch(api + "/attempts", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: last.request().postData(),
  });
  assert.deepEqual(await retried.json(), receipt);
  assert.equal((await sql.execute("SELECT COUNT(*) AS count FROM puzzle_results"))[0].count, 1);
  assert.deepEqual(errors, []);
  console.log("Passed 390 px dark-mode smoke: Ba5+, b6, Rxd1, finish, and receipt retry.");
} finally {
  await browser?.close();
  await http?.close();
  await sql.close();
}
