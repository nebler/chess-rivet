// Run after pnpm build:web. Isolated positions and delayed replies keep the test independent of accounts and Stockfish.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { Chess } from "chess.js";
import puppeteer from "puppeteer-core";
import { serveDrillWeb } from "../../src/web/serve.ts";

const output = process.env.BOARD_FEEL_OUTPUT ?? ".data/board-feel";
await mkdir(output, { recursive: true });
const fen = "4r3/1k6/3p4/8/2N5/8/P4PPP/6K1 w - - 0 1";
const moves = (...line) => {
  const board = new Chess(fen);
  return line.map(uci => {
    const { from, to, san, after } = board.move(uci);
    return { uci, from, to, san, fen: after };
  });
};
const bestLine = moves("c4d6", "b7a6", "d6e8");
const assignment = {
  source: "own", fen, id: "fork", kind: "missed-tactic", needsSquare: false,
  context: { opponent: "River", moveNumber: 24, playedSan: "Na3", momentId: "fork",
    origin: { gameId: "game", ply: 46, pgnHash: "fixture" } },
  hints: { threat: "Look for a forcing check.", square: "c4", answer: "Nxd6+" },
};
const blitz = [
  { fen, solution: "c4d6", source: "lichess", rating: 1050 },
  { fen: "6k1/5ppp/8/8/8/8/8/Rn4K1 w - - 0 1", solution: "a1a8", source: "lichess", rating: 1100 },
  ...Array(8).fill({ fen, solution: "c4d6", source: "lichess", rating: 1050 }),
];
const submitted = [];
const server = createServer(async (req, res) => {
  const { pathname } = new URL(req.url, "http://localhost");
  if (await serveDrillWeb(pathname, res)) return;
  const json = body => { res.setHeader("Content-Type","application/json"); res.end(JSON.stringify(body)); };
  if (pathname === "/api/local-session") return json({ player: "fixture", token: "fixture" });
  if (pathname.endsWith("/blitz")) return json(blitz);
  if (pathname.endsWith("/next")) return json({ day: "2026-12-12", total: 1, completed: 0, assignment });
  if (pathname.endsWith("/attempts")) {
    let body = "";
    for await (const chunk of req) body += chunk;
    const { move, attemptId } = JSON.parse(body);
    submitted.push(move);
    await wait(240);
    const passed = move === "c4d6";
    return json({ status: "graded", movePassed: passed, attemptId, clean: passed, bestLine, explanation: [],
      candidateLine: passed ? bestLine : moves(move), punishLine: moves("c4a3","e8e1") });
  }
  res.writeHead(404).end();
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const url = "http://127.0.0.1:" + server.address().port + "/drills";
const browser = await puppeteer.launch({ headless: true,
  executablePath: process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" });
const report = [];
try {
  await Promise.all([390, 1440].map(async width => {
    const mobile = width === 390;
    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    const errors = [];
    page.setDefaultTimeout(4500);
    page.on("pageerror", e => errors.push(e.message));
    await page.setViewport({ width, height: mobile ? 844 : 900, isMobile: mobile, hasTouch: mobile });
    await page.emulateMediaFeatures([{ name:"prefers-color-scheme", value:"dark" }]);
    const shot = async name => {
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), name);
      await page.screenshot({path:join(output, name + "-" + width + ".png"), fullPage:true});
    };
    const rect = () => page.$eval(".board,.blitz-board .an-stage", el => el.getBoundingClientRect().toJSON());
    const point = (r,s) => [r.x + (s.charCodeAt(0)-96.5)*r.width/8, r.y + (8.5-Number(s[1]))*r.height/8];
    const tap = async (box,s) => page.mouse.click(...point(box,s));
    const watch = () => page.evaluate(() => {
      const start = performance.now(), samples = [];
      window.samples = samples;
      const frame = () => {
        const board = document.querySelector(".board,.an-stage").getBoundingClientRect();
        const piece = document.querySelector('img[src$="/wN.svg"]:not(.bd-ghost)')?.getBoundingClientRect();
        const ms = Math.round(performance.now()-start);
        samples.push([ms,Math.round(board.top),piece ? +((piece.left-board.left)*8/board.width).toFixed(2) : null,
          [...document.querySelectorAll('img[src$="/bP.svg"]')].some(p=>+getComputedStyle(p).opacity > .05)]);
        if(ms<580) requestAnimationFrame(frame);
      };
      frame();
    });
    const trace = async name => {
      await wait(630);
      const samples = await page.evaluate(() => window.samples);
      report.push({name,width,samples});
      assert.equal(samples.at(-1)[2],3);
      assert(samples.every(sample => Math.abs(samples[0][1] - sample[1]) <= 1), "Board moved during " + name);
    };
    await page.goto(url);
    await page.waitForSelector(".board.playable");
    await page.evaluate(() => document.fonts.ready);
    await wait(320);
    const initial = await rect();
    await shot("daily");
    assert.equal(await page.$(".bd-arrow"), null);
    await page.click(".puzzle-original");
    await page.waitForSelector(".bd-arrow");
    // The arrow draws itself with clip-path only: never a property that repaints the stroke.
    const animated = await page.$eval(".bd-arrow", node => node.getAnimations().flatMap(animation =>
      animation.effect.getKeyframes().flatMap(frame => Object.keys(frame))).filter(key => !["offset", "computedOffset", "easing", "composite"].includes(key)));
    assert.deepEqual([...new Set(animated)].filter(key => key !== "clipPath"), [], "Board arrows may animate clip-path only");
    await wait(490);
    await shot("original");
    await page.click(".puzzle-original");
    const drawButton = ".board-tools button:first-child";
    await page.click(drawButton);
    await page.focus('[data-square="c4"]');
    await page.keyboard.press("Enter");
    await page.waitForSelector(".bd-user-ring.is-live");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("Enter");
    await page.waitForSelector(".bd-user-arrow:not(.is-live)");
    assert.equal(await page.$(".bd .bd-dot, .bd .bd-ring"), null, "Annotation must not select or play a piece");
    await page.keyboard.press("Escape");
    assert.equal(await page.$(".bd-user"), null);
    await page.mouse.move(...point(initial,"c4"));
    await page.mouse.down({button:"right"});
    await page.mouse.move(...point(initial,"d6"));
    await page.mouse.move(initial.x - 5, initial.y + 20);
    await page.mouse.up({button:"right"});
    assert.equal(await page.$(".bd-user"), null, "Release outside cancels drawing");
    const drag = async (from,to) => {
      if (mobile) {
        // A finger rarely lands on the exact center of a piece.
        const [x, y] = point(initial,from);
        const touch = await page.touchscreen.touchStart(x + initial.width / 32, y + initial.height / 32);
        await touch.move(...point(initial,to));
        return () => touch.end();
      }
      await page.mouse.move(...point(initial,from));
      await page.mouse.down();
      await page.mouse.move(...point(initial,to), {steps:4});
      return () => page.mouse.up();
    };
    const cancel = await drag("c4","c5");
    await page.waitForSelector(".bd-lifted");
    await cancel();
    await page.waitForSelector(".bd-lifted",{hidden:true});
    await wait(170);
    assert(await page.$('[data-square="c4"] .bd-piece'));
    if (!mobile) {
      await page.focus('[data-square="c4"]');
      await page.keyboard.press("Enter");
      await page.waitForSelector('[data-square="c4"][aria-pressed=true]');
      for (const key of ["ArrowUp", "ArrowUp", "ArrowRight"]) await page.keyboard.press(key);
      assert(await page.$('[data-square="d6"]:focus-visible .bd-ring'));
      await page.keyboard.press("Escape");
      await page.waitForSelector(".bd-ring", {hidden:true});
    }
    const captureSquare = '[data-square="d6"]';
    const captureColor = () => page.$eval(captureSquare, n => getComputedStyle(n).backgroundColor);
    const idleColor = await captureColor();
    const drop = await drag("c4","d6");
    await page.waitForSelector('.bd-lifted');
    await page.waitForSelector('[data-square="d6"] .bd-ring', { visible: true });
    assert.notEqual(await captureColor(), idleColor, "Highlight the drop square under the pointer");
    assert(await page.$('[data-square="d6"][data-over] .bd-ring'));
    assert(await page.$('[data-square="c4"] .bd-ghost'));
    if (mobile) {
      const [x,y] = point(initial,"d6");
      const held = await page.$eval(".bd-lifted", n => n.getBoundingClientRect().toJSON());
      assert(Math.abs(held.x + held.width / 2 - x) < 2, "Touch lift centered over contact");
      assert(held.bottom < y - initial.height / 32, "Leave the capture visible beneath the lift");
    }
    await shot("drag");
    await watch();
    await drop();
    await trace("Daily drag capture");
    await page.waitForSelector(".puzzle-review");
    assert(await page.$('[data-square="e8"] .bd-covered'));
    await shot("fork");
    assert.equal(await page.$(".line-picker"), null);
    assert.equal(await page.$(".puzzle-review .puzzle-primary"), null);
    await page.click(".puzzle-steps button:last-child");
    await wait(440);
    assert.match(await page.$eval(".puzzle-heading", n => n.textContent), /White to move/);
    assert.match(await page.$eval(".puzzle-eyebrow", el => el.textContent), /Move 2\/3/);
    assert.equal(await page.$('[data-square="e8"] .bd-covered'), null);
    await shot("reply");
    const prompt = await page.$eval(".puzzle-explanation", n => n.textContent);
    assert.match(prompt, /Play the capture/);
    assert.doesNotMatch(prompt, /knight|rook|Nxe8/);
    await page.click(".follow-hint");
    assert.match(await page.$eval(".puzzle-explanation", n => n.textContent), /knight/);
    await shot("hint");
    await tap(initial,"a2");
    await page.waitForFunction(() => document.querySelector(".puzzle-explanation").textContent.includes("Try again"));
    if (mobile) {
      const finish = await drag("d6","e8");
      await page.waitForSelector('[data-square="e8"][data-over]');
      assert.equal(await page.$eval(".bd-lifted", n => getComputedStyle(n.closest(".bd-sq").parentElement).overflowY),
        "visible", "Keep a touch lift visible above the last rank");
      await shot("edge-drag");
      await finish();
    } else {
      await tap(initial,"d6");
      await tap(initial,"e8");
    }
    await wait(400);
    assert(await page.$('[data-square="e8"] img[src$="/wN.svg"]'));
    assert.match(await page.$eval(".puzzle-heading", n => n.textContent), /fork pays off/);
    assert.equal((await page.$$(".puzzle-lines button")).length, 2);
    await shot("payoff");
    await page.click(".puzzle-notes summary");
    await page.click(".puzzle-replay button:nth-child(3)");
    await page.waitForSelector(".board.playable");
    await page.click(".follow-hint");
    await page.click(".follow-hint");
    await page.click(".follow-reveal");
    await page.waitForSelector('[data-square="e8"] img[src$="/wN.svg"]');
    await page.reload();
    await page.waitForSelector(".board.playable");
    await wait(330);
    await tap(initial,"c4");
    await page.waitForSelector(".bd-ring");
    await shot("targets");
    await watch();
    await tap(initial,"d6");
    await trace("Daily tap capture");
    await page.waitForSelector(".puzzle-review");
    await page.goto(url+"?mode=blitz");
    const next = ".blitz-panel .button-primary";
    await page.waitForSelector(next);
    await shot('start');
    await page.click(next);
    await page.waitForSelector(".an-key");
    const box = await rect();
    await tap(box,"c4");
    await page.waitForSelector(".an-dest.cap");
    await shot("blitz-targets");
    await watch();
    await tap(box,"d6");
    await trace("Blitz tap capture");
    await page.waitForSelector('[data-state=correct]');
    assert.equal((await page.$$(".an-knight-arrow")).length, 2);
    await shot("blitz-fork");
    await page.click(".blitz-example-line button:nth-child(2)");
    await wait(400);
    assert.match(await page.$eval(".blitz-status h2", n => n.textContent), /One reply/);
    await shot("example");
    assert.doesNotMatch(await page.$eval(".blitz-panel", el => el.textContent),/Nxe8/);
    if (mobile) {
      const [x,y] = point(box, "d6");
      const touch = await page.touchscreen.touchStart(x + box.width/32, y + box.width/32);
      const target = point(box, "e8");
      await touch.move(...target);
      await page.waitForSelector(".an-origin");
      const center = await page.$eval(".an-piece.touch-lift", el => {
        const rect = el.getBoundingClientRect();
        return rect.left + rect.width / 2;
      });
      assert(Math.abs(center - target[0]) < 2, "Blitz touch lift stays centered over the target file");
      assert(await page.evaluate(() => document.querySelector(".an-piece.touch-lift").getBoundingClientRect().top >=
        document.querySelector(".blitz-marks").getBoundingClientRect().bottom), "Lift clears the score strip");
      assert(await page.$eval(".an-piece.touch-lift", (el, y) => el.getBoundingClientRect().bottom < y, target[1]),
        "Keep the rook visible on the final rank");
      await shot("blitz-drag");
      await touch.end();
      await page.waitForSelector(".an-origin", {hidden:true});
    } else await page.click(".blitz-example-line button:last-child");
    await wait(400);
    assert.match(await page.$eval(".blitz-status p", p => p.textContent),/takes the rook/);
    assert.match(await page.$eval(".blitz-status h2", n => n.textContent), /Nxe8/);
    assert.equal((await page.$$(".an-knight-arrow")).length, 1);
    assert.equal(await page.$eval(".blitz-progress strong", n => n.textContent), "1 correct");
    await shot("take");
    await page.click(".blitz-example-line button:first-child");
    assert.equal((await page.$$(".an-knight-arrow")).length, 2);
    await page.click(next);
    const other = await rect();
    await tap(other,"a1");
    await tap(other,"a2");
    await page.waitForSelector('[data-state=miss]');
    await wait(430);
    const actionTop = () => page.$eval(".blitz-panel .button-primary", n => n.getBoundingClientRect().top);
    const attemptTop = await actionTop();
    await shot("attempt");
    await page.click(".blitz-retry button");
    await page.waitForSelector("[data-practicing] .an-key");
    assert(await page.$eval(next, el => el.hidden));
    assert(await page.$(".an-key:focus"));
    await shot("inline");
    await page.click(drawButton);
    await page.focus('.an-key[data-square="a1"]');
    await page.keyboard.press("Space");
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("Space");
    await page.waitForSelector(".an-stage .bd-user-arrow:not(.is-live)");
    assert.equal(await page.$(".an-dest"), null);
    await page.keyboard.press("Escape");
    assert(await page.$("[data-practicing] .an-key"), "Drawing must leave the retry playable");
    await page.click(".retry-clue");
    await page.click(".retry-back");
    assert.equal(await page.$("[data-practicing]"),null);
    assert.equal(await page.$eval(".blitz-progress strong", el => el.textContent), "1 correct");
    assert.doesNotMatch(await page.$eval(".blitz-panel", n => n.textContent), /Ra8/);
    assert.match(await page.$eval(".blitz-status p", n => n.textContent), /gives no check/);
    assert.doesNotMatch(await page.$eval(".blitz-status p", n => n.textContent), /Look for a check/);
    assert.equal(await page.$(".blitz-board .an-ring"), null, "Keep the pawn clue behind Hint");
    assert.equal(await page.$eval(".blitz-compare button:last-child", el => el.textContent), "Show solution");
    assert.equal(await page.$eval(".blitz-compare button:first-child", el => el.ariaPressed), "true");
    await page.click(".blitz-compare button:last-child");
    await wait(470);
    assert.equal((await page.$$(".blitz-board .an-tag")).length, 2);
    assert.match(await page.$eval(".blitz-status p", n => n.textContent), /covers f8 and h8/);
    await shot("miss");
    assert(await page.$eval(".blitz-compare [aria-pressed=true]", el =>
      getComputedStyle(el).borderRadius === getComputedStyle(el.previousElementSibling).borderRadius));
    assert(Math.abs(await actionTop() - attemptTop) < 1, "Blitz button moved on solution");
    await page.click(".blitz-retry button");
    const practice = await rect();
    await tap(practice,"a1");
    await tap(practice,"a8");
    await page.waitForFunction(() => document.querySelector(".blitz-status h2").textContent === "Correct · Ra8#");
    assert.equal(await page.$eval(".blitz-progress strong", el => el.textContent), "1 correct");
    await page.emulateMediaFeatures([{name:"prefers-reduced-motion", value:"reduce"}]);
    for (let i = 2; i < blitz.length; i++) {
      await page.click(next);
      await page.waitForSelector(".blitz[data-state=playing] .an-key");
      const final = await rect();
      await tap(final, "c4");
      await tap(final, "d6");
    }
    await page.waitForSelector('[data-state=complete]');
    assert.equal(await page.$(".an-stage :is(.is-moving,.is-taken)"), null);
    const recapTop = (await rect()).y;
    assert.equal(await page.$eval(".blitz-marks [aria-pressed=true]", el => el.ariaLabel), "See puzzle 2, Miss");
    if (mobile) assert(await page.$eval(next, el => el.getBoundingClientRect().bottom <= innerHeight));
    await shot('recap');
    await page.focus(".blitz-marks [aria-pressed=true]");
    await page.keyboard.press("End");
    assert.equal(await page.$eval(".blitz-marks :focus", el => el.ariaPressed), "true");
    assert(await page.$(".blitz-marks :last-child:focus"));
    await page.keyboard.press("Home");
    await page.keyboard.press("ArrowRight");
    assert(await page.$(".blitz-marks :nth-child(2):focus[aria-pressed=true]"));
    await page.click('[aria-label="Retry puzzle 2 untimed"]');
    await page.waitForSelector("[data-practicing]");
    assert.equal(await page.$eval(".blitz-practice", el => el.offsetHeight), 0);
    assert(await page.$eval(next, el => el.hidden));
    assert(Math.abs((await rect()).y - recapTop) < 1, "Board moved when starting untimed practice");
    await shot('retry');
    await page.click(".retry-clue");
    assert.equal((await page.$$(".blitz-board .an-ring")).length,3);
    await shot("clue");
    await page.click(".retry-clue");
    assert.equal((await page.$$(".blitz-board .an-ring")).length,4);
    assert.match(await page.$eval(".blitz-status p", n => n.textContent), /rook/);
    await page.click(".retry-back");
    assert.equal(await page.$("[data-practicing]"),null);
    await page.click('[aria-label="Retry puzzle 2 untimed"]');
    await page.click(".blitz-retry button:not(.retry-clue,.retry-back)");
    assert.equal(await page.$eval(".blitz-status h2", n => n.textContent), "Solution · Ra8#");
    assert.equal(await page.$eval(".blitz-progress strong", n => n.textContent), "9 / 10");
    assert.deepEqual(errors,[]);
    await context.close();
  }));
  assert.deepEqual(submitted,Array(4).fill("c4d6"));
  const text = report.map(({name,width,samples}) => {
    const top = samples[0][1], end = samples.at(-1)[1];
    const x = samples.map(r=>r[2]);
    return [width,name,"board top "+top+" → "+end+"px","knight file by frame (c=2, d=3) "+x.filter((v,i)=>!i||v!==x[i-1]).join(" → "),
      "pawn faded by "+(samples.find(r=>!r[3])?.[0] ?? "?")+"ms"].join(" | ");
  }).sort().join("\n");
  console.log(text);
  await writeFile(join(output,"frames.json"),JSON.stringify(report));
  await writeFile(join(output,"index.md"),text+"\n");
} finally {
  await browser.close();
  server.close();
}
