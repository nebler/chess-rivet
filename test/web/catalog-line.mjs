// Exercise a late mistake on a real Lichess fixture without recording a user attempt.
import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { Chess } from "chess.js";
import puppeteer from "puppeteer-core";
import { serveDrillWeb } from "../../src/web/serve.ts";
import { asStep, preparePuzzle } from "../../src/puzzles/catalog.ts";
import { catalogAssignment } from "../../src/puzzles/daily.ts";
import { puzzleFeedback } from "../../src/domain/motifs.ts";

const output = process.env.LINE_OUTPUT ?? ".data/catalog-line";
await mkdir(output, { recursive:true });
const [row] = JSON.parse(await readFile(new URL("../puzzles/fixtures/catalog.json", import.meta.url), "utf8"));
const entry = preparePuzzle(row);
const server = createServer(async (req,res) => {
  if (!await serveDrillWeb(new URL(req.url,"http://localhost").pathname,res)) res.writeHead(404).end();
});
await new Promise(resolve => server.listen(0,"127.0.0.1",resolve));
const browser = await puppeteer.launch({headless:true,
  executablePath:process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"});
try {
  await Promise.all([390,1440].map(async width => {
    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    const errors = [], sent = [];
    let complete = false;
    page.setDefaultTimeout(10000);
    page.on("pageerror", e => { errors.push(e.message); console.error(e.message); });
    await page.setViewport({width, height:width===390?844:900, isMobile:width===390, hasTouch:width===390});
    await page.emulateMediaFeatures([{name:"prefers-color-scheme",value:"dark"}]);
    await page.setRequestInterception(true);
    page.on("request", req => {
      const path = new URL(req.url()).pathname;
      const json = body => req.respond({status:200,contentType:"application/json",body:JSON.stringify(body)});
      if (path === "/api/local-session") return json({player:"fixture",token:"fixture"});
      if (path.endsWith("/next")) return json({day:"2026-12-12",total:1,clean:0,streak:0,completed:Number(complete),
        assignment:complete ? null : catalogAssignment("demo",entry,0,false)});
      if (path.endsWith("/attempts")) {
        const {move,attemptId,step} = JSON.parse(req.postData());
        sent.push(move);
        if (!step) return json({status:"continue",attemptId,move:entry.line[0],assignment:catalogAssignment("demo",entry,2,false)});
        const played = new Chess(entry.line[1].fen).move(move);
        complete = true;
        return json({status:"puzzle-complete",attemptId,solved:false,clean:false,line:entry.line,rootFen:entry.fen,
          puzzleId:row.id,candidate:asStep(played),...puzzleFeedback(played,new Chess(played.before).move("Rxd1"))});
      }
      return req.continue();
    });
    const click = s => width===390 ? page.tap(s) : page.click(s);
    const play = async (from,to) => {
      for (const sq of [from,to]) await click('[data-square="'+sq+'"]');
    };
    await page.goto("http://127.0.0.1:"+server.address().port+"/drills");
    await page.waitForSelector(".board.playable");
    await page.evaluate(() => document.fonts.ready);
    const top = () => page.$eval(".board", el => el.getBoundingClientRect().top);
    const modeLeft = () => page.$eval(".puzzle-modes", el => el.getBoundingClientRect().left);
    const modeAnchor = await modeLeft();
    const start = await top();
    const shot = async name => {
      await wait(410);
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),name);
      if (name!=="finish") assert(Math.abs(await top()-start)<1,"Board moved at "+name);
      await page.screenshot({path:join(output,name+"-"+width+".png"),fullPage:true});
    };
    await shot("start");
    await play("e1","a5");
    await page.waitForSelector('[data-square=b6] img[src$="bP.svg"]');
    await shot("reply");
    await play("a5","b6");
    await page.waitForSelector(".puzzle-review");
    await shot("miss");
    assert.match(await page.$eval(".puzzle-candidate", el => el.textContent), /bishop on b6/);
    assert.match(await page.$eval(".puzzle-candidate", el => el.textContent), /safe after the check/);
    await click(".puzzle-steps button:last-child");
    await shot("punish");
    assert.match(await page.$eval(".puzzle-candidate", el => el.textContent), /bishop for a pawn/);
    assert(await page.$('[data-square=b6] img[src$="bP.svg"]'));
    await click(".catalog-retry");
    await shot("retry");
    await play("a5","b6");
    await page.waitForFunction(() => document.querySelector(".puzzle-candidate")?.textContent.includes("different line"));
    await click("[data-square=f1]");
    await page.waitForSelector("[data-square=f1][aria-pressed=true]");
    await page.focus("[data-square=f1]");
    await page.keyboard.press("Escape");
    await page.waitForSelector("[data-square=f1][aria-pressed=true]", {hidden:true});
    assert.equal(await page.$("[aria-pressed=true][data-square]"), null);
    await click(".practice-controls button:last-child");
    await shot("clue");
    await play("f1","d1");
    await shot("correction");
    assert.match(await page.$eval(".puzzle-heading", el => el.textContent), /Found it in practice/);
    assert(await page.$('[data-square=d1] img[src$="wR.svg"]'));
    await click(".line-picker button:first-child");
    await click(".line-picker button:last-child");
    await shot("solution");
    assert.match(await page.$eval(".puzzle-candidate", el => el.textContent), /rook on d1/);
    await click(".puzzle-steps button:last-child");
    await shot("trade");
    await click(".puzzle-steps button:last-child");
    await shot("gain");
    assert.match(await page.$eval(".puzzle-candidate", el => el.textContent), /bishop on a5/);
    assert.match(await page.$eval(".puzzle-candidate", el => el.textContent), /win a rook/);
    await click(".puzzle-steps button:last-child");
    await shot("balance");
    assert.equal((await page.$$(".trade-tally img")).length,4);
    assert.match(await page.$eval(".puzzle-candidate", el => el.textContent), /bishop for a rook/);
    await click(".puzzle-steps button:last-child");
    await shot("replay");
    assert(await page.$('[data-square=e1] img[src$="wB.svg"]'));
    await click(".puzzle-steps .step-primary");
    await shot("check");
    assert.match(await page.$eval(".puzzle-candidate", el => el.textContent), /leaves e1/);
    await click(".puzzle-steps .step-primary");
    await shot("block");
    await click(".puzzle-review .puzzle-next");
    await page.waitForSelector(".puzzle-completed");
    await shot("finish");
    assert.equal(await modeLeft(), modeAnchor, "Mode switch stays anchored when board tools disappear");
    assert(await page.$('.result-diagram [data-square=b6] img[src$="wB.svg"]'));
    assert.equal(await page.$('.result-diagram [data-square=a5] img'), null);
    assert(await page.$$eval(".puzzle-totals dd", nodes => new Set(nodes.map(el => el.offsetTop)).size === 1));
    assert.match(await page.$eval(".puzzle-completed", el => el.textContent), /You played Bxb6/);
    await click(".puzzle-completed button");
    await page.waitForSelector(".practice-controls");
    await shot("revisit");
    assert(await page.$('[data-square=b6] img[src$="bP.svg"]'));
    await click(".practice-controls button:first-child");
    await page.waitForSelector(".puzzle-completed");
    await click(".result-solution");
    await page.waitForSelector(".puzzle-steps .step-primary");
    assert(await page.$('[data-square=d1] img[src$="wR.svg"]'));
    await click(".puzzle-review .puzzle-next");
    await page.waitForSelector(".puzzle-completed");
    // Older reviews had no stored reply. A local promotion retry must never
    // fall through to the normal scored promotion handler.
    const promotion = preparePuzzle({fen:"4k3/P7/8/8/8/8/8/4K3 b - - 0 1", moves:["e8f7","a7a8r"]});
    const saved = {
      queue: { day:"2026-12-12", completed:0, total:1, assignment:catalogAssignment("promo",promotion,0,false) },
      receipt: { status:"puzzle-complete", attemptId:"legacy", solved:false, clean:false,
        candidate:asStep(new Chess(promotion.fen).move("a7a8n")), rootFen:promotion.fen, line:promotion.line },
    };
    await page.evaluate(item => {
      const key = "chess-rivet:daily-reviews:v1";
      const reviews = JSON.parse(sessionStorage.getItem(key));
      item.queue.completed = 1;
      reviews.history.push(item);
      sessionStorage.setItem(key,JSON.stringify(reviews));
    },saved);
    await page.reload();
    await page.waitForSelector(".result-strip button");
    assert(await page.$('.result-strip button:first-child[aria-pressed=true]'));
    await click(".result-strip button:last-child");
    await page.waitForSelector('.result-diagram [data-square=a8] img[src$="wN.svg"]');
    await click(".missed-position");
    await page.waitForSelector(".practice-controls");
    await click(".practice-controls button:first-child");
    await page.waitForSelector('.result-strip button:last-child[aria-pressed=true]');
    await click(".missed-position");
    await page.waitForSelector(".practice-controls");
    await play("a7","a8");
    const promote = '[aria-label="Promote pawn"] button';
    await page.waitForSelector(promote);
    await click(promote + ":last-child");
    await page.waitForFunction(() => document.querySelector(".puzzle-candidate")?.textContent.includes("different line"));
    await play("a7","a8");
    await page.waitForSelector(promote);
    await click(promote + ":nth-child(2)");
    await page.waitForSelector('[data-square=a8] img[src$="wR.svg"]');
    assert.deepEqual(sent,["e1a5","a5b6"]);
    assert.deepEqual(errors,[]);
    console.log(width,"Ba5+ b6 Bxb6+ vs Rxd1 · stationary board, no overflow, two submissions");
    await context.close();
  }));
} finally {
  await browser.close();
  server.close();
}
