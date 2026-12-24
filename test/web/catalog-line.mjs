// A late mistake on a real Lichess fixture, without recording a user attempt. It ends like a position from your own games.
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
const after = uci => new Chess(entry.line[1].fen).move(uci).after.split(" ")[0];
const miss = after("a5b6"), right = after("f1d1");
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
      if (path.endsWith("/line")) {
        const {fen,move} = JSON.parse(req.postData());
        if (move) return json({accepted:false,line:[]});
        const board = new Chess(fen), last = fen.split(" ")[0];
        const reply = last === miss ? ["a7b6","f1d1","d8d1","h1d1"] : last === right ? ["d8d1","h1d1","b6a5"] : [];
        const quiet = board.moves({verbose:true}).find(m => !m.captured && m.piece === "k") ?? board.moves({verbose:true})[0];
        return json({accepted:true,line:(reply.length ? reply : quiet ? [quiet.lan] : []).map(uci => asStep(board.move(uci)))});
      }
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
    const top = () => page.$eval(".board, .personal-board .an-stage", el => el.getBoundingClientRect().top);
    const modeLeft = () => page.$eval(".puzzle-modes", el => el.getBoundingClientRect().left);
    const modeAnchor = await modeLeft();
    const start = await top();
    const shot = async name => {
      await wait(410);
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),name);
      // The closing screen starts with its message.
      if (name !== "finish") assert(Math.abs(await top()-start)<1,"Board moved at "+name);
      await page.screenshot({path:join(output,name+"-"+width+".png"),fullPage:true});
    };
    await shot("start");
    await play("e1","a5");
    await page.waitForSelector('[data-square=b6] img[src$="bP.svg"]');
    await shot("reply");
    // One hint names the piece. The answer is only offered after a try.
    await click(".puzzle-quiet");
    assert.equal(await page.$eval(".puzzle-hints", el => el.textContent), "Move your rook on f1.");
    assert.equal(await page.$(".puzzle-quiet"), null);
    await play("a5","b6");
    const heading = title => page.waitForFunction(title => document.querySelector(".line-prompt h2")?.textContent.startsWith(title), {}, title);
    const buttons = () => page.$$eval(".line-prompt :is(button, a)", nodes => nodes.map(n => n.textContent));
    await heading("You lose your bishop for a pawn");
    assert.deepEqual(await buttons(), ["Try again", "Show answer"]);
    assert.doesNotMatch(await page.$eval("#app", el => el.textContent), /Rxd1/);
    await shot("miss");
    await page.waitForSelector('.an-piece[data-square="b6"], .personal-board');
    await page.waitForFunction(() => /pawn takes your bishop/.test(document.querySelector(".line-prompt h2 + p").textContent));
    await shot("punish");
    await click(".line-prompt .line-actions .button-primary");
    await heading("Find the best move");
    await shot("retry");
    await play("a5","b6");
    await heading("You lose your bishop for a pawn");
    await click(".line-prompt .line-actions .button-primary");
    await heading("Find the best move");
    await play("f1","d1");
    await heading("You win");
    await page.waitForSelector(".line-footer .button-primary");
    assert.deepEqual(await buttons(), ["▶ Show again", "See today’s result"]);
    await shot("solved");
    await click(".line-footer .button-primary");
    await page.waitForSelector(".puzzle-completed");
    await shot("finish");
    assert.equal(await modeLeft(), modeAnchor, "Mode switch stays anchored when board tools disappear");
    assert(await page.$('.result-diagram [data-square=b6] img[src$="wB.svg"]'));
    assert.equal(await page.$('.result-diagram [data-square=a5] img'), null);
    assert.equal(await page.$eval(".puzzle-score", el => el.textContent), "You solved 0 of 1 without help.");
    assert.match(await page.$eval(".puzzle-completed", el => el.textContent), /You played Bxb6/);
    await click(".puzzle-completed button");
    await heading("Find the best move");
    await shot("revisit");
    await click(".line-prompt .line-actions button");
    await heading("The answer · Rxd1");
    await page.waitForSelector(".line-footer .button-primary");
    await shot("answer");
    await click(".line-footer .button-primary");
    await page.waitForSelector(".puzzle-completed");
    await click(".result-solution");
    await heading("The answer · Rxd1");
    await page.waitForSelector(".line-footer .button-primary");
    await click(".line-footer .button-primary");
    await page.waitForSelector(".puzzle-completed");
    // Older reviews had no stored reply. A promotion tried again is only practice
    // and must never be sent as another scored attempt.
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
    await heading("Find the best move");
    await play("a7","a8");
    // The stage asks for the piece itself.
    await page.waitForSelector(".an-promote button");
    await click(".an-promote button:nth-of-type(4)");
    await page.waitForFunction(() => [...document.querySelectorAll(".line-prompt button")].some(b => b.textContent === "Try again"));
    assert.deepEqual(sent,["e1a5","a5b6"]);
    assert.deepEqual(errors,[]);
    console.log(width,"Ba5+ b6 Bxb6+ vs Rxd1 · stationary board, no overflow, two submissions");
    await context.close();
  }));
} finally {
  await browser.close();
  server.close();
}
