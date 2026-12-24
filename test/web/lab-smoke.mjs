// After pnpm build:web, run node --import tsx test/web/lab-smoke.mjs.
// Set LAB_OUTPUT to a directory to keep screenshots from both viewports.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { Chess } from "chess.js";
import puppeteer from "puppeteer-core";
import { serveDrillWeb } from "../../src/web/serve.ts";
import { example } from "../../src/web/lab/fork.ts";

const output = process.env.LAB_OUTPUT;
if (output) await mkdir(output, { recursive: true });
const chooser = "/drills?mode=lab";
const mocks = {
  "/api/local-session": { player: "fixture", token: "fixture" },
  "/api/players/fixture/games": { games: [] },
  "/api/players/fixture/today/state": {},
  "/api/players/fixture/import-progress": { gamesFound: 0, gamesReviewed: 0, gamesFailed: 0 },
  "/api/players/fixture/king-practice": {
    lesson: null, later: [], reviewed: 0,
    before: { chances: 0, converted: 0 }, after: { chances: 0, converted: 0 },
  },
};
const server = createServer(async (req, res) => {
  const { pathname } = new URL(req.url, "http://localhost");
  if (req.method === "GET" && Object.hasOwn(mocks, pathname)) {
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(mocks[pathname]));
  } else if (!await serveDrillWeb(pathname, res)) {
    res.writeHead(404).end();
  }
});

// Solve each shuffled pair from the board's square labels, independently of the drill.
async function mateAnswer(page) {
  await page.waitForSelector(".an-pick");
  const labels = await page.$$eval(".an-pick", keys => keys.map(k => k.dataset.label));
  assert.equal(labels.length, 64);
  const position = new Chess();
  position.clear();
  const types = { king: "k", rook: "r", pawn: "p", knight: "n", bishop: "b", queen: "q" };
  for (const label of labels) {
    const [square, color, piece] = label.split(" ");
    if (piece) assert(position.put({ color: color[0], type: types[piece] }, square));
  }
  const rook = position.board().flat().find(piece => piece?.type === "r");
  const to = rook.square[0] + (rook.color === "w" ? "8" : "1");
  position.setTurn(rook.color);
  position.move({ from: rook.square, to });
  if (position.isCheckmate()) return to;
  const replies = position.moves({ verbose: true });
  assert.equal(replies.length, 1);
  return replies[0].to;
}

async function mate({ page, button, panel, pick, shot, phone }) {
  await button("Learn untimed");
  for (let i = 0; i < 8; i++) {
    const answer = await mateAnswer(page);
    // Miss once, then verify the review round contains only that position.
    const square = i ? answer : await page.$eval('.an-pick[data-label$=" rook"]', key => key.dataset.square);
    await pick(square);
    await button(i === 7 ? "See recap" : "Next position");
  }
  await panel("7 of 8 correct");
  await shot("mate-recap");
  await button("Practice misses");
  await pick(await mateAnswer(page));
  await button("See recap");
  await panel("1 of 1 correct");
  await button("New set");
  if (!phone) {
    await button("Start 5-second practice");
    await panel("Time’s up");
    await button("Next position");
    await page.waitForSelector(".an-pick");
  }
}

async function pin({ pick, move, button, panel, shot, page, phone }) {
  for (const [capture, king] of [["e7f5", "f8g8"], ["c3d5", "f1g1"], ["d8c6", "b7a7"], ["d3e5", "c1d1"]]) {
    if (capture !== "e7f5") await button("Next position");
    await pick(capture.slice(0, 2));
    await pick(capture.slice(2));
    await panel("The knight is pinned");
    await button("Rewind");
    if (capture === "e7f5") {
      if (!phone) {
        // A legal move with the wrong piece must not leave the sprite at the drop point.
        const center = sq => page.$eval(`.an-key[data-square="${sq}"]`, key => {
          const box = key.getBoundingClientRect();
          return [box.x + box.width / 2, box.y + box.height / 2];
        });
        const from = await center("a7"), to = await center("a6");
        await page.mouse.move(...from);
        await page.mouse.down();
        await page.mouse.move(...to, { steps: 6 });
        await page.mouse.up();
        await panel("Move the king on f8");
        assert(await page.$$eval('.an-piece[src$="bP.svg"]', (pawns, [x, y]) =>
          pawns.some(pawn => {
            const box = pawn.getBoundingClientRect();
            return Math.abs(x - box.x - box.width / 2) < 1 && Math.abs(y - box.y - box.height / 2) < 1;
          }), from));
      }
      await move("f8e8");
      await button("Rewind");
    }
    await move(king);
    await move(capture);
    await panel("works");
  }
  await shot("pin-finish");
}

async function diagonal({ pick, move, button, panel, shot }) {
  await button("Watch the moves");
  await panel("Watch the diagonal");
  await panel("Which square became empty last?");
  await pick("f3"); // Earlier blocker first, then correct the order.
  await panel("f3 became empty earlier");
  await pick("d5");
  await pick("f3");
  await panel("Both blockers are back");
  await shot("diagonal-rewound");
  for (let i = 0; i < 4; i++) await button("Step forward");
  await move("g2b7");
  await button("Next example");
  await pick("e4");
  await pick("c6");
  await button("Replay");
  await move("b7g2");
  await panel("opened the line to g2");
  await button("Retry");
  await panel("Which square became empty last?");
}

async function nemesis({ button, move, panel, shot }) {
  await button("Change the defense");
  await move(example.mistake);
  await panel("try another way");
  await move(example.defense);
  await button("Try the old check");
  await move(example.check);
  await move(example.defense.slice(2) + example.check.slice(2));
  await panel("The defense worked");
  await shot("nemesis-capture");
  await button("Resume example");
  await panel("Back in the rematch");
  await button("Start over");
}

async function king({ page, move, button, panel, shot, phone }) {
  assert.match(await page.$eval(".lab-exercise header", el => el.innerText), /Demo/);
  await move("h4f3");
  await button("Try again");
  await move("d8d1");
  await panel("Rd1#");
  const target = await page.waitForSelector('.king-hold[data-square="g1"]', { visible: true });
  assert.doesNotMatch(await page.$eval(".lab-panel", el => el.innerText), /Nf3\+/);
  if (phone) {
    await target.touchStart();
  } else {
    await target.focus();
    await page.keyboard.down("Space");
  }
  await panel("Example · Re8#");
  await shot("king-held");
  if (phone) await page.touchscreen.touchEnd();
  else await page.keyboard.up("Space");
  await panel("Nf3+");
  assert.equal((await page.$$(".an-tag")).length, 2);
  await shot("king-released");
  await button("Replay");
  await page.waitForSelector(".an-stage.is-playable");
}

async function run(browser, phone) {
  const width = phone ? 390 : 1440;
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  const errors = [], reads = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("request", req => {
    const { pathname } = new URL(req.url());
    if (!pathname.startsWith("/api/")) return;
    if (req.method() === "GET" && Object.hasOwn(mocks, pathname)) reads.push(pathname);
    else errors.push(`Unexpected request: ${req.method()} ${pathname}`);
  });
  page.setDefaultTimeout(10000);
  await page.setViewport({ width, height: phone ? 844 : 900, isMobile: phone, hasTouch: phone });
  await page.emulateMediaFeatures([
    { name: "prefers-color-scheme", value: phone ? "dark" : "light" },
    { name: "prefers-reduced-motion", value: phone ? "no-preference" : "reduce" },
  ]);
  const shot = async name => {
    await page.evaluate(() => document.fonts.ready);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      `Horizontal overflow at ${name} (${width}px)`);
    if (output) await page.screenshot({ path: join(output, `${name}-${width}.png`), fullPage: true });
  };
  const activate = handle => phone ? handle.tap() : handle.click();
  const follow = async selector => {
    const link = await page.waitForSelector(selector, { visible: true });
    await Promise.all([page.waitForNavigation(), activate(link)]);
  };
  const panel = text => page.waitForFunction(
    value => document.querySelector(".lab-panel")?.innerText.includes(value), {}, text);
  const button = async label => {
    const handle = await page.waitForFunction(value => {
      const buttons = document.querySelectorAll(".lab-panel button:enabled");
      return [...buttons].find(b => b.textContent.trim() === value);
    }, {}, label);
    await activate(handle.asElement());
  };
  const select = async selector => {
    const key = await page.waitForSelector(selector, { visible: true });
    if (phone) return key.tap();
    await key.focus();
    await page.keyboard.press("Enter");
  };
  const pick = square => select(`.an-pick[data-square="${square}"]`);
  const move = async uci => {
    await select(`.is-playable .an-key[data-square="${uci.slice(0, 2)}"][aria-pressed]`);
    await select(`.is-playable .an-key[data-square="${uci.slice(2)}"][aria-label$="legal destination"]`);
  };

  try {
    await page.goto(`http://127.0.0.1:${server.address().port}${chooser}`);
    await page.waitForSelector(".lab-chooser");
    assert.equal((await page.$$(".board-tools")).length, 0, "No drawing tools without a board");
    await shot("chooser");
    for (const [lesson, exercise] of Object.entries({ mate, pin, diagonal, nemesis, king })) {
      await follow(`.lab-chooser a[href="${chooser}&lesson=${lesson}"]`);
      await page.waitForSelector(".lab-panel h2", { visible: true });
      await page.waitForSelector(".an-stage", { visible: true });
      assert.equal((await page.$$(".an-stage")).length, 1);
      assert.equal((await page.$$(".board-tools")).length, 1, "One row of drawing tools");
      await shot(lesson);
      await exercise({ page, phone, shot, button, panel, pick, move });
      await follow(`.lab-exercise a[href="${chooser}"]`);
      await page.waitForSelector(".lab-chooser");
      assert.deepEqual(errors, []);
    }
    // A real lesson and later game use the same flow, with the actual move
    // and aggregate counts withheld until the player has made a prediction.
    const historyPath = "/api/players/fixture/king-practice";
    const empty = mocks[historyPath];
    mocks[historyPath] = {
      lesson: { fen: "6k1/5ppp/8/8/8/8/5PPP/R3R1K1 w - - 0 1", color: "white", mate: "a1a8" },
      later: [{ fen: "3r2k1/pp3ppp/2p5/8/7n/1P2P3/P1R2PPP/6K1 b - - 0 29",
        color: "black", mate: "d8d1", played: "h4f3", opponent: "Rival" }],
      reviewed: 5, before: { chances: 3, converted: 1 }, after: { chances: 2, converted: 0 },
    };
    try {
      await follow(`.lab-chooser a[href="${chooser}&lesson=king"]`);
      await panel("Rated Blitz against Rival");
      await move("d8d1");
      assert.doesNotMatch(await page.$eval(".lab-panel", el => el.innerText), /Nf3|Before practice/);
      await button("Show example");
      await panel("Example · Ra8#");
      await button("Show game");
      await panel("You played Nf3+");
      await panel("1 of 3");
      await panel("0 of 2");
      await shot("king-personal");
    } finally {
      mocks[historyPath] = empty;
    }
    assert.deepEqual(errors, []);
    assert(reads.includes("/api/local-session"));
    assert(reads.includes("/api/players/fixture/games"));
    assert(reads.includes("/api/players/fixture/king-practice"));
  } catch (error) {
    console.error(width, page.url(), errors, await page.evaluate(() => document.body.innerText).catch(() => ""));
    throw error;
  } finally {
    await context.close();
  }
}

let browser;
try {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  });
  await run(browser, false);
  await run(browser, true);
  console.log("Five lab exercises passed on desktop and phone.");
} finally {
  await browser?.close();
  server.close();
}
