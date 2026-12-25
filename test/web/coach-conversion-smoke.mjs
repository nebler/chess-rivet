// Win with king and queen, reached from a stalemate lesson in the player's own game. Mock server, no
// account data, only device-local practice progress. Runs on a phone and on a desktop. Every expected answer
// is computed by the same table the page uses, and every wrong try is a real trap of the position.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { Chess } from "chess.js";
import puppeteer from "puppeteer-core";
import { serveDrillWeb } from "../../src/web/serve.ts";
import { answers, defend, grade, mateIn, stops } from "../../src/web/coach/conversion.ts";

const GAME = "7k/5Q2/4K3/8/8/8/8/8 w - - 0 1";
const games = [
  {
    gameId: "stale",
    provider: "chesscom",
    pgnHash: "aa0001",
    color: "white",
    opponent: "Test",
    timeClass: "blitz",
    rated: true,
    result: "draw",
    pgn: '[SetUp "1"]\n[FEN "' + GAME + '"]\n\n1. Kf6 1/2-1/2',
  },
];
const posts = [];
const server = createServer(async (req, res) => {
  const path = new URL(req.url, "http://localhost").pathname;
  if (await serveDrillWeb(path, res)) return;
  const json = (data) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(data));
  };
  if (path === "/api/local-session") return json({ player: "test", token: "test" });
  if (path.endsWith("/games")) return json({ games });
  if (path.endsWith("/coach/verify")) return json({ checks: [] });
  if (path.endsWith("/coach")) {
    if (req.method === "POST") {
      let s = "";
      for await (const chunk of req) s += chunk;
      posts.push(JSON.parse(s).id);
    }
    return json([]);
  }
  if (path.endsWith("/coach/check")) return json(null);
  res.writeHead(404).end();
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const browser = await puppeteer.launch({ channel: "chrome", headless: true });
const shots = process.env.SHOTS;

async function run(label, viewport) {
  const ctx = await browser.createBrowserContext();
  const p = await ctx.newPage();
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  p.setDefaultTimeout(8000);
  await p.setViewport(viewport);
  await p.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
  await p.goto("http://127.0.0.1:" + server.address().port + "/drills?mode=coach");
  const touch = !!viewport.hasTouch;
  const tap = async (sel) => {
    await p.waitForSelector(sel);
    if (touch) await p.tap(sel);
    else await p.click(sel);
  };
  const play = async (san, fen) => {
    const m = new Chess(fen).move(san);
    for (const square of [m.from, m.to]) await tap('.an-key[data-square="' + square + '"]');
  };
  const text = () => p.$eval(".cs-panel", (e) => e.innerText);
  const until = (needle) =>
    p.waitForFunction((n) => document.querySelector(".cs-panel")?.innerText.includes(n), {}, needle).catch(async (e) => {
      throw new Error(label + ": waiting for " + needle + " in: " + (await text()) + "\n" + e.message);
    });
  const press = async (prefix) => {
    const b = await p.evaluateHandle(
      (prefix) => [...document.querySelectorAll(".cs-panel button")].find((b) => b.textContent.startsWith(prefix) && !b.disabled),
      prefix,
    );
    assert.ok(b.asElement(), label + ": no button " + prefix + " in: " + (await text()));
    if (touch) await b.asElement().tap();
    else await b.asElement().click();
  };
  let shot = 0;
  const geometry = async (name) => {
    const g = await p.evaluate(() => {
      const board = document.querySelector(".cs-play .an-stage").getBoundingClientRect();
      const buttons = [...document.querySelectorAll(".cs button")]
        .filter((b) => !b.hidden && b.offsetParent)
        .map((b) => b.getBoundingClientRect());
      return {
        width: board.width,
        inView: board.top >= -1 && board.bottom <= innerHeight + 1,
        wide: document.documentElement.scrollWidth > innerWidth,
        small: buttons.filter((b) => b.width < 32 || b.height < 32).length,
      };
    });
    assert.ok(g.width >= 300, label + " " + name + ": board " + g.width);
    assert.equal(g.wide, false, label + " " + name + ": horizontal scroll");
    assert.ok(g.inView, label + " " + name + ": board out of view");
    assert.equal(g.small, 0, label + " " + name + ": small buttons");
    if (shots)
      await p.screenshot({ path: shots + "/" + label + "-" + String(++shot).padStart(2, "0") + "-" + name + ".png", fullPage: true });
  };
  const shaded = () => p.$$eval(".cs-kq .an-mate-shade", (x) => x.length);
  const traps = () => p.$$eval(".cs-kq .an-ring.t-threat", (x) => x.length);

  // 1. The stalemate lesson from the game. The stalemating king move is refused with the reason.
  await tap(".cs-lead [data-act=test]");
  await until("Keep your extra material");
  await play("Kf6", GAME);
  await until("stalemate, a draw");
  await play("Qe7", GAME);
  await until("the fastest");
  assert.match(await text(), /Found on try 2/);
  await geometry("stalemate-answer");
  await tap(".cs-panel [data-act=conversion]");

  // 2. The two endings: same covered squares, only the check differs.
  await until("Stalemate: no square, no check");
  assert.equal(await traps(), 3, "g8, g7 and h7 covered");
  await geometry("stalemate-rings");
  await press("Compare with mate");
  await until("Checkmate: no square, and in check");
  await geometry("mate-rings");
  await press("Start: shrink the box");

  // 3. Shrink the box: a king move is not the lesson; the knight's jump is.
  const [shrink, spare, king, mate] = stops;
  await until(shrink.question);
  assert.equal(await shaded(), 35);
  await geometry("shrink-question");
  await play("Kd2", shrink.fen);
  await until("one of the fastest wins");
  assert.doesNotMatch(await text(), /first try missed/);
  await press("Hint");
  assert.equal((await p.$$(".cs-kq .an-knight-arrow")).length, 1, "idea draws the knight distance");
  await press("Show move");
  await until("b1 → d3");
  assert.equal((await p.$$(".cs-kq .an-arrow.t-good")).length, 1, "second hint points to the move");
  await press("Hide hint");
  assert.equal(await shaded(), 35);
  await play("Qd3", shrink.fen);
  await until("Found with a hint · Qd3");
  assert.match(await text(), /shrinks the box from 35 to 16 squares/);
  await geometry("shrink-answer");
  let pos = defend(new Chess(shrink.fen).move("Qd3").after).after;
  await press("See Black’s reply");
  await until("2/2");
  const tight = answers(pos, "shrink")[0].move.san;
  await play(tight, pos);
  await until("Correct · " + tight);
  await press("Next: leave it a move");

  // 4. Leave it a move: the same knight's jump in the corner is stalemate.
  await until(spare.question);
  await play("Qf7", spare.fen);
  await until("That is stalemate");
  // The reason for a wrong try is on screen, not under the pinned actions.
  const covered = await p.evaluate(() => {
    const note = [...document.querySelectorAll(".cs-panel p")].find((x) => x.textContent.includes("That is stalemate"));
    const bar = document.querySelector(".cs-panel .cs-actions").getBoundingClientRect();
    const r = note.getBoundingClientRect();
    return r.bottom > bar.top + 1 && r.top < bar.bottom || r.bottom > innerHeight;
  });
  assert.equal(covered, false, label + ": wrong-try note hidden");
  await geometry("spare-trap");
  assert.equal(await traps(), 3, "the attempted stalemate covers all exits");
  await press("Try again");
  await play("Kb2", spare.fen);
  await until("Found on try 2 · Kb2");
  assert.ok((await traps()) >= 1, "the stalemate square stays marked");
  assert.match(await text(), /queen on f7 would have taken every square/);
  await geometry("spare-answer");
  await press("Next: bring your king");

  // 5. Bring the king: three steps, the defence answering each.
  await until(king.question);
  await play("Qf6", king.fen);
  await until("cannot mate alone");
  await press("Try again");
  pos = king.fen;
  for (let round = 0; round < king.rounds; round++) {
    const step = answers(pos, "king")[0].move.san;
    await play(step, pos);
    await until("· " + step);
    if (round + 1 < king.rounds) {
      pos = defend(new Chess(pos).move(step).after).after;
      await press("See Black’s reply");
      await until((round + 2) + "/" + king.rounds);
    }
  }
  await geometry("king-answer");
  await press("Next: deliver mate");

  // 6. Mate, with a stalemate and a hanging queen on the board.
  await until(mate.question);
  await play("Qh7", mate.fen);
  await until("take your queen");
  assert.equal((await p.$$(".cs-kq .an-arrow.t-threat")).length, 1);
  await press("See Kxh7");
  await until("Only the kings remain");
  await press("Try again");
  await press("Hint");
  await until("guards g7");
  await press("Show move");
  await until("e7 → g7");
  await play("Qg7", mate.fen);
  await until("is checkmate");
  await geometry("mate-answer");
  await press("Play a whole ending");

  // 7. Practice from the player's own game. A stalemate try is taken back; then the fastest mate.
  await until("from your game");
  pos = GAME;
  const best = mateIn(GAME);
  await play("Kf6", pos);
  await until("Stalemate · Draw");
  await geometry("practice-slip");
  await press("Try again");
  await press("Hint");
  await until("Show move");
  await press("Show move");
  await press("Hide box");
  assert.equal(await shaded(), 0);
  assert.equal((await p.$$(".cs-kq .an-arrow.t-good")).length, 1, "box toggle preserves the hint");
  for (let i = 0; i < best; i++) {
    const g = grade(pos).find((x) => x.grade === "best" || x.grade === "mate");
    await play(g.move.san, pos);
    if (g.grade === "mate") break;
    pos = defend(g.move.after).after;
    await p.waitForFunction(
      (n) => document.querySelector(".cs-panel")?.innerText.includes("played") && document.querySelector(".cs-meta")?.textContent.includes("move " + n),
      {},
      i + 2,
    );
  }
  await until("Checkmate in " + best);
  const summary = await text();
  assert.match(summary, new RegExp("With best play it takes " + best));
  assert.match(summary, /1 stalemate/);
  assert.match(summary, /Hints: 1/);
  await geometry("practice-mate");
  await tap(".cs-guide-head .cs-back");
  await p.waitForFunction(() => document.body.innerText.includes("Last mate on this device"));
  assert.equal(await p.$(".cs-queen-recall"), null);
  await p.evaluate(() => {
    const key = Object.keys(localStorage).find(k => k.endsWith(":queen-practice"));
    const row = JSON.parse(localStorage.getItem(key));
    localStorage.setItem(key, JSON.stringify({...row, at:Date.now()-86_400_100}));
  });
  await p.reload();
  await p.waitForSelector(".cs-lead [data-act]");
  await tap(".cs-queen-recall");
  await until("Mate the king");
  assert.doesNotMatch(await text(), /from your game/);

  // The path saves nothing: the only POST is the stalemate test from the game.
  assert.ok(posts.every((id) => id.startsWith("spot:")), "only the game test is saved: " + posts);
  assert.deepEqual(errors, []);
  await ctx.close();
}

try {
  await run("phone", { width: 375, height: 667, hasTouch: true, isMobile: true });
  posts.length = 0;
  await run("desktop", { width: 1280, height: 860 });
  games.length = 0;
  posts.length = 0;
  const page = await browser.newPage();
  await page.setViewport({ width: 375, height: 667, hasTouch: true, isMobile: true });
  await page.goto("http://127.0.0.1:" + server.address().port + "/drills?mode=coach");
  const entry = '.cs-goal[data-goal="finish"] [data-act="conversion"]';
  page.setDefaultTimeout(6000);
  await page.waitForSelector(".cs-lead-actions a[href='/games']");
  await page.evaluate(() => document.fonts.ready);
  await page.waitForSelector(entry, {visible:true});
  await page.tap(entry);
  await page.waitForSelector(".cs-kq");
  await page.tap(".cs-guide-head .cs-back");
  await page.waitForSelector(entry);
  assert.deepEqual(posts, []);
  await page.close();
  console.log("coach conversion smoke passed");
} finally {
  await browser.close();
  server.close();
}
