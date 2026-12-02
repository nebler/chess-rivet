import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { Chess } from "chess.js";
import puppeteer from "puppeteer-core";

const origin = process.env.DRILL_SMOKE_URL ?? "http://127.0.0.1:3001";
const player = process.env.DRILL_SMOKE_PLAYER ?? "nebleroni";
const token = process.env.CHESS_OWNER_TOKEN;
const chrome = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const output = process.env.DRILL_SMOKE_OUTPUT ?? ".data/drill-smoke";
const count = Number(process.env.DRILL_SMOKE_COUNT ?? 1);
assert(token, "Set CHESS_OWNER_TOKEN for the test bank.");
assert([1, 2].includes(count), "A daily set can contain one or two own mistakes.");
await mkdir(output, { recursive: true });

const api = `${origin}/api/players/${encodeURIComponent(player)}`;
const headers = { authorization: `Bearer ${token}` };
const get = async (path) => {
  const response = await fetch(api + path, { headers });
  assert.equal(response.status, 200);
  return response.json();
};
assert.equal((await fetch(api + "/drills/next")).status, 401);
const { games } = await get("/games?limit=500");
const moments = new Map();
for (const { gameId } of games) {
  const review = await get(`/review?gameId=${encodeURIComponent(gameId)}`);
  for (const moment of review.moments ?? []) moments.set(moment.fen, { ...moment, gameId });
}

const browser = await puppeteer.launch({ executablePath: chrome, headless: true });
try {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setViewport({ width: 1280, height: 900 });
  const clickButton = (label) => page.locator(`::-p-xpath(//button[normalize-space(.)=${JSON.stringify(label)}])`).click();
  await page.goto(origin + "/drills");
  await page.$eval("[name=player]", (node, value) => { node.value = value; }, player);
  await page.type("[name=token]", token);
  await page.click("#login button");

  for (let index = 0; index < count; index++) {
    await page.waitForSelector(".board.playable");
    let { assignment } = await get("/drills/next");
    while (assignment?.source === "lichess") {
      const current = assignment;
      const move = new Chess(current.fen).move(current.hints.answer);
      await page.click(`[data-square="${move.from}"]`);
      await page.click(`[data-square="${move.to}"]`);
      if (move.promotion) await clickButton({ q: "Queen", r: "Rook", b: "Bishop", n: "Knight" }[move.promotion]);
      const pending = page.waitForResponse((response) => response.url().endsWith("/drills/attempts"));
      await clickButton(`Play ${move.san}`);
      const result = await (await pending).json();
      if (result.status === "continue") {
        await page.waitForFunction((san) => document.querySelector(".puzzle-panel")?.textContent.includes(`Opponent played ${san}.`),
          {}, result.assignment.lastMove.san);
        assignment = result.assignment;
      } else {
        assert.equal(result.status, "puzzle-complete");
        await clickButton("Next puzzle");
        await page.waitForSelector(".board.playable");
        ({ assignment } = await get("/drills/next"));
      }
    }
    assert(assignment, "The bank needs enough due mistakes for the smoke test");
    const moment = moments.get(assignment.fen);
    assert(moment?.bestUci, `Missing review evidence for ${assignment.fen}`);
    const flipped = assignment.fen.split(" ")[1] === "b";
    assert.equal(await page.$eval(".board", (node) => node.dataset.flipped), String(flipped));
    if (index % 2) await page.setViewport({ width: 390, height: 844 });
    else await page.setViewport({ width: 1280, height: 900 });

    const cell = (square) => `[data-square="${square}"]`;
    if (assignment.needsSquare) await page.click(cell(moment.evidence.threat.square));
    const from = cell(moment.bestUci.slice(0, 2));
    const to = cell(moment.bestUci.slice(2, 4));
    if (index % 2) {
      const a = await (await page.$(from)).boundingBox();
      const b = await (await page.$(to)).boundingBox();
      await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
      await page.mouse.down();
      await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 8 });
      await page.mouse.up();
    } else {
      await page.click(from);
      await page.click(to);
    }
    const promotion = { q: "Queen", r: "Rook", b: "Bishop", n: "Knight" }[moment.bestUci[4]];
    if (promotion) await clickButton(promotion);
    const pending = page.waitForResponse((response) => response.url().endsWith("/drills/attempts"), { timeout: 50_000 });
    await clickButton(`Play ${moment.bestSan}`);
    const response = await pending;
    const receipt = await response.json();
    assert.equal(receipt.status, "graded", JSON.stringify(receipt));
    assert.equal(receipt.movePassed, true, JSON.stringify(receipt));
    assert.notEqual(receipt.squarePassed, false);
    await clickButton("Best line");
    assert(await page.$(".replay [aria-pressed]"), "Expected a clickable SAN line");
    await page.screenshot({ path: join(output, `drill-${index + 1}.png`), fullPage: true });

    const retry = await fetch(api + "/drills/attempts", {
      method: "POST", headers: { ...headers, "content-type": "application/json" },
      body: response.request().postData(),
    });
    assert.deepEqual(await retry.json(), receipt);
    console.log(JSON.stringify({ gameId: moment.gameId, ply: moment.ply, move: moment.bestUci,
      flipped, receipt: receipt.attemptId, dueAt: new Date(receipt.dueAt).toISOString() }));
    if (index + 1 < count) await clickButton("Next puzzle");
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
