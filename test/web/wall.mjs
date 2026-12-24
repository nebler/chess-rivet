// After pnpm build:web, run node --import tsx test/web/wall.mjs.
// (CHESS_WEB_BUILD_DIR may point at a private build; WALL_OUTPUT keeps screenshots.)
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { Chess } from "chess.js";
import puppeteer from "puppeteer-core";
import { serveDrillWeb } from "../../src/web/serve.ts";

const output = process.env.WALL_OUTPUT;
if (output) await mkdir(output, { recursive: true });

// Forty invented games from a fixed seed. Every blunder and check below is made up; the moves are legal.
let seed = 11;
const random = n => (seed = seed * 48271 % 2147483647) % n;
const games = Array.from({ length: 40 }, (_, i) => {
  const chess = new Chess(), moves = [];
  for (let k = 0; k < 24 + i % 9 && !chess.isGameOver(); k++) {
    const legal = chess.moves({ verbose: true });
    moves.push(chess.move(legal[random(legal.length)].san));
  }
  const color = i % 2 ? "black" : "white";
  const own = at => (at % 2 === 1) === (color === "white");
  const checks = [];
  for (let at = 8; at < moves.length; at++) if (own(at)) {
    const reply = moves[at];
    checks.push({ at, takes: i < 12 && reply.captured ? { uci: reply.lan, san: reply.san, square: reply.to } : null });
  }
  const first = own(7) ? 7 : 8;
  return {
    id: `fixture:${i}`, playedAt: 1_790_000_000 - i * 86400, opponent: `rival-${i}`, color, result: ["win", "loss", "loss", "draw"][i % 4],
    timeClass: i % 3 ? "blitz" : "rapid", fen: new Chess().fen(), moves: moves.map(m => m.lan).join(" "), sans: moves.map(m => m.san).join(" "),
    win: Array.from({ length: moves.length + 1 }, (_, at) => at < first ? 50 : i % 5 ? 20 : 80),
    blunders: i % 5 ? [first] : [], mistakes: [], checks,
  };
});
assert(games.filter(g => g.checks.some(c => c.takes)).length >= 5, "the fixture needs boards in danger");

const server = createServer(async (req, res) => {
  const { pathname } = new URL(req.url, "http://localhost");
  const json = body => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body));
  if (pathname === "/api/local-session") return json({ player: "fixture", token: "fixture" });
  if (pathname === "/api/players/fixture/analysis/review/wall") return json({ games, total: games.length });
  if (!await serveDrillWeb(pathname, res)) res.writeHead(404).end();
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const browser = await puppeteer.launch({ headless: true,
  executablePath: process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" });

try {
  await Promise.all([390, 1280].map(async width => {
    const page = await (await browser.createBrowserContext()).newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", m => { if (m.type() === "error" && !m.text().includes("404")) errors.push(m.text()); });
    await page.setViewport({ width, height: 844 });
    await page.goto(`http://127.0.0.1:${server.address().port}/wall`);
    await page.waitForSelector(".wl-tile");
    const text = selector => page.$eval(selector, n => n.textContent);
    const at = () => page.$eval(".wl-thumb input", n => Number(n.value));
    const until = (fn, ...args) => page.waitForFunction(fn, { timeout: 5000 }, ...args);
    const press = label => page.evaluate(label => [...document.querySelectorAll("button")].find(b => b.textContent.startsWith(label)).click(), label);
    const shot = async name => {
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${name} overflows at ${width}px`);
      if (output) await page.screenshot({ path: join(output, `${name}-${width}.png`) });
    };

    assert.equal(await text(".wl-headline"), "40 games, all at the start. Press play.");
    const bottom = await page.$eval(".wl-transport", n => Math.round(innerHeight - n.getBoundingClientRect().bottom));
    assert.equal(bottom, 0, "the slider stays at the bottom of the window");
    if (width === 1280) assert.equal((await page.$$(".wl-tile")).length, 40, "every game fits a desktop window");
    await shot("start");

    // One key press is one half-move on every board, wherever the focus is.
    for (let i = 0; i < 8; i++) await page.keyboard.press("ArrowRight");
    await until(() => document.querySelector(".wl-headline").textContent === "By move 4 you’d blundered in 32 of 40 games.");
    await page.focus(".wl-thumb input");
    await page.keyboard.press("ArrowRight");
    await until(() => document.querySelector(".wl-thumb input").value === "9");
    await shot("move");

    // The first board shows its own game's position.
    const drawn = await page.$eval(".wl-seat .wl-board", board => [...board.querySelectorAll(".wl-p:not(.is-taken)")].map(p => {
      const [x, y] = p.style.transform.match(/-?\d+/g).map(n => n / 100);
      return p.classList[1] + "abcdefgh"[x] + (8 - y);
    }).sort());
    const chess = new Chess();
    games[0].sans.split(" ").slice(0, 9).forEach(san => chess.move(san));
    assert.deepEqual(drawn, chess.board().flat().filter(Boolean).map(p => p.color + p.type.toUpperCase() + p.square).sort());

    // In a small window the boards are drawn on a canvas. Every square still shows what chess.js says, also after a step back.
    if (width === 1280) {
      await page.setViewport({ width: 800, height: 320, deviceScaleFactor: 4 });
      await page.waitForSelector("canvas.wl-board");
      await page.keyboard.press("ArrowRight");
      await page.keyboard.press("ArrowLeft");
      await until(() => document.querySelector(".wl-thumb input").value === "9");
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => setTimeout(done, 100))));
      const boards = await page.$$eval("canvas.wl-board", nodes => nodes.map(node => {
        const cell = node.width / 8, image = node.getContext("2d");
        const seen = Array.from({ length: 64 }, (_, i) => {
          const { data } = image.getImageData(i % 8 * cell, (i >> 3) * cell, cell, cell);
          let white = 0, black = 0; // The last-move tint is neither.
          for (let p = 0; p < data.length; p += 4) if (data[p + 3] > 200) {
            if (data[p + 2] > 170) white++;
            else if (data[p] < 90) black++;
          }
          return white + black < cell * cell * .03 ? "" : white > black * .5 ? "w" : "b";
        });
        return [node.dataset.game, seen];
      }));
      assert(boards.length > 10);
      for (const [id, seen] of boards) {
        const game = games.find(g => g.id === id), chess = new Chess();
        game.sans.split(" ").slice(0, 9).forEach(san => chess.move(san));
        const expected = chess.board().flat().map(p => p?.color ?? "");
        assert.deepEqual(seen, game.color === "white" ? expected : expected.reverse(), `drawn board ${id}`);
      }
      await shot("small");
      await page.setViewport({ width, height: 844 });
      await page.waitForSelector("div.wl-board");
    }

    // Sorting moves the same elements. It never rebuilds them.
    // The second game is losing by now, so it has to leave its place.
    await page.evaluate(() => { document.querySelector(".wl-seat:nth-child(2)").dataset.kept = "yes"; });
    const before = await page.$eval("[data-kept]", n => n.style.transform);
    await press("Best to worst");
    await until(before => {
      const kept = document.querySelector("[data-kept]");
      return kept ? kept.style.transform !== before : innerWidth < 700; // On a phone it can leave the part that is drawn.
    }, before);
    await press("Newest");

    // Space on a board opens it. Space on nothing plays.
    await page.focus(".wl-tile");
    await page.keyboard.press("Space");
    await page.waitForSelector(".wl-popup .wl-side");
    assert.equal(await page.$eval(".wl-play", n => n.getAttribute("aria-label")), "Play every game");
    assert.equal(await text(".wl-popup h2"), "Won against rival-0");
    await new Promise(r => setTimeout(r, 300));
    await shot("game");
    const now = await at();
    await page.keyboard.press("ArrowLeft");
    await until(now => document.querySelector(".wl-thumb input").value === String(now - 1), now);
    await page.keyboard.press("Escape");
    await until(() => !document.querySelector(".wl-popup"));
    assert(await page.evaluate(() => document.activeElement.matches(".wl-tile")), "focus returns to the board that was opened");
    await page.evaluate(() => document.activeElement.blur());
    await page.keyboard.press("Space");
    await until(now => Number(document.querySelector(".wl-thumb input").value) > now, now);
    await page.keyboard.press("Space");
    await until(() => document.querySelector(".wl-play").getAttribute("aria-label") === "Play every game");

    // The filters.
    await press("Lost");
    await until(() => document.querySelector(".wl-headline").textContent.endsWith("of 20 games."));
    await page.click(".wl-select button");
    await page.waitForSelector(".wl-option");
    await new Promise(r => setTimeout(r, 250));
    await page.evaluate(() => [...document.querySelectorAll(".wl-option")].find(o => o.textContent === "Rapid").click());
    await until(n => document.querySelector(".wl-headline").textContent.endsWith(`of ${n} games.`),
      games.filter(g => g.result === "loss" && g.timeClass === "rapid").length);
    await press("All");

    // The danger check: the answers match the data, and the board shows the reply only afterwards.
    await press("Danger check");
    await page.waitForSelector(".wl-q");
    assert.equal((await page.$$(".wl-q")).length, 9);
    assert.equal(await page.$(".wl-arrow"), null);
    assert.equal(await page.$(".wl-q[data-state]"), null, "nothing gives the answer away");
    await shot("danger");
    await page.keyboard.press("1");
    await page.click(".wl-q:nth-child(2) .wl-pick");
    await until(() => document.querySelectorAll('.wl-pick[aria-pressed="true"]').length === 2);
    await press("Check 2");
    await page.waitForSelector(".wl-q[data-state]");
    const states = await page.$$eval(".wl-q", qs => qs.map(q => [q.dataset.state, !!q.querySelector(".wl-arrow")]));
    const dangers = states.filter(([state]) => state === "found" || state === "missed").length;
    assert(dangers >= 2 && dangers <= 5);
    for (const [state, arrow] of states) assert.equal(arrow, state === "found" || state === "missed");
    assert(states.slice(0, 2).every(([state]) => state === "found" || state === "alarm"));
    assert.match(await text(".wl-ask h2"), new RegExp(`of ${dangers}\\.|all ${dangers}`));
    await shot("answer");
    await press("Next nine");
    await until(() => document.querySelectorAll(".wl-q").length === 9 && !document.querySelector(".wl-q[data-state]"));
    await press("Back to all games");
    await page.waitForSelector(".wl-tile");
    if (width === 390) {
      // Back returns to the same place, although the boards arrive after the page.
      await page.setViewport({ width, height: 500 });
      const place = await page.evaluate(() => { scrollTo(0, 120); return scrollY; });
      assert.equal(place, 120);
      await page.goto("about:blank");
      await page.goBack();
      await page.waitForSelector(".wl-tile");
      await until(place => scrollY === place, place);
    }
    assert.deepEqual(errors, []);
  }));
  console.log("wall: ok");
} finally {
  await browser.close();
  server.close();
}
