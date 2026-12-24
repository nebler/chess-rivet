// Run after the web build. Each browser context owns a separate, synthetic game.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { Chess } from "chess.js";
import puppeteer from "puppeteer-core";
import { serveDrillWeb } from "../../src/web/serve.ts";

const output = process.env.LINE_OUTPUT ?? ".data/tactic-lines";
await mkdir(output, { recursive: true });
const white = "4k3/5ppp/q7/8/8/8/4BPPP/4R1K1 w - - 0 1";
const black = "5bk1/5ppp/8/8/8/8/3K1PPP/4Q3 b - - 0 1";
const chain = "6k1/5ppp/8/8/4n3/8/6PP/3Q3K w - - 0 1";
const examples = [
  ["double", white, ["e2b5","e8d8","b5a6"]],
  ["skewer", black, ["f8b4","d2c2","b4e1"]],
  ["miss", white, ["e1f1","a6e2"]],
  ["chain", chain, ["h2h3","e4f2","h1g1","f2d1"]],
];
function line(fen, moves) {
  const pos = new Chess(fen);
  return moves.map(uci => {
    const {from, to, after, san} = pos.move(uci);
    return {from, to, uci, san, fen: after};
  });
}
const server = createServer(async (req, res) => {
  const { pathname } = new URL(req.url, "http://localhost");
  if (await serveDrillWeb(pathname, res)) return;
  res.writeHead(404).end();
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const url = "http://127.0.0.1:" + server.address().port + "/drills";
const browser = await puppeteer.launch({headless: true,
  executablePath: process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"});
try {
  await Promise.all([390,1440].map(async width => {
    for (const [name,fen,sequence] of examples) {
      const context = await browser.createBrowserContext();
      const page = await context.newPage();
      const errors = [], sent = [];
      const flipped = fen === black;
      const best = line(fen, flipped ? examples[1][2] : fen === chain ? ["d1d8"] : examples[0][2]);
      const candidate = line(fen,sequence);
      const playedSan = flipped ? "Be7" : "Rf1";
      const passed = name !== "miss" && name !== "chain";
      const assignment = {source:"own", id:name, fen, kind:"missed-tactic", needsSquare:false,
        context:{momentId:name, opponent:"Marin", moveNumber:21, playedSan},
        hints:{threat:"Try a check.",square:best[0].from,answer:best[0].san}};
      page.setDefaultTimeout(5000);
      page.on("pageerror", e => errors.push(e.message));
      await page.setViewport({width, height:width===390 ? 844 : 900, isMobile:width===390, hasTouch:width===390});
      await page.emulateMediaFeatures([{name:"prefers-color-scheme",value:"dark"}]);
      await page.setRequestInterception(true);
      page.on("request", req => {
        const path = new URL(req.url()).pathname;
        const json = body => req.respond({status:200,contentType:"application/json",body:JSON.stringify(body)});
        if (path === "/api/local-session") return json({player:"fixture",token:"fixture"});
        if (path.endsWith("/next")) return json({day:"2026-12-12",total:3,completed:1,assignment});
        if (path.endsWith("/line")) {
          const { fen } = JSON.parse(req.postData());
          if (name === "chain") return json({ accepted: false, line: candidate });
          return json({ line: line(fen, [flipped ? "c2b2" : "d8d7"]) });
        }
        if (path.endsWith("/attempts") || path.endsWith("/preview")) {
          const {move,attemptId} = JSON.parse(req.postData());
          if (path.endsWith("/attempts")) sent.push(move);
          return json({status:"graded",movePassed:passed,clean:passed,attemptId,bestLine:best,
            candidateLine:candidate,punishLine:flipped ? [] : name === "chain" ? candidate : line(fen, examples[2][2]),explanation:[]});
        }
        return req.continue();
      });
      const click = selector => width === 390 ? page.tap(selector) : page.click(selector);
      const play = async move => {
        for (const sq of [move.from,move.to]) await click('[data-square="'+sq+'"]');
      };
      await page.goto(url);
      await page.waitForSelector(".board.playable");
      await page.evaluate(() => document.fonts.ready);
      const top = () => page.$eval(".board", n => n.getBoundingClientRect().top);
      const initial = await top();
      if (width === 390 && name === "double") {
        await click(".site-menu-toggle");
        await page.waitForSelector("#site-menu:popover-open #switch-account", {visible: true});
        assert.deepEqual(await page.$$eval("#site-menu .app-nav a", links => links.map(a => a.textContent)),
          ["Today", "Games", "Practice", "Guides", "Nemesis", "Progress"]);
        await page.screenshot({path:join(output,"menu-390.png"),fullPage:true});
        await page.keyboard.press("Escape");
        await page.waitForSelector("#site-menu", {hidden:true});
        const draw = ".board-tools button:first-child";
        const clear = ".board-tools button:nth-child(2)";
        const drawLeft = () => page.$eval(draw, el => el.getBoundingClientRect().left);
        const left = await drawLeft();
        await page.waitForSelector(clear, {hidden:true});
        await click(draw);
        await click('[data-square="b3"]');
        await page.waitForSelector(".bd-user-ring");
        await page.waitForSelector(clear, {visible:true});
        assert.equal(await drawLeft(), left);
        await click(clear);
        await page.waitForSelector(".bd-user-ring", {hidden:true});
        await page.waitForSelector(clear, {hidden:true});
        assert.equal(await top(), initial);
      }
      await play(candidate[0]);
      if (name === "chain") {
        // The refutation takes three moves. Trying again is possible once the first has landed, and stops the rest.
        const pieces = () => page.$$eval(".personal-board .an-stage-pieces .an-piece:not(.is-taken)", nodes => nodes.length);
        const retry = ".line-prompt > .line-actions .button-primary";
        await page.waitForSelector(retry);
        assert.equal(await page.$eval(".line-prompt h2", n => n.textContent), "h3 allows Nf2+");
        assert.match(await page.$eval(".line-prompt h2 + p", n => n.textContent), /Then Kg1 Nxd1\. You lose a queen\./);
        assert.equal(await pieces(), 9, "the rest of the line is still to come");
        await click(retry);
        await wait(1600);
        assert.equal(await pieces(), 9, "the old line doesn't play on");
        assert(await page.$(".personal-board .an-stage.is-playable"));
        await play(candidate[0]);
        await page.waitForSelector(retry);
        await page.waitForFunction(() => document.querySelectorAll(".personal-board .an-stage-pieces .an-piece:not(.is-taken)").length === 8);
        assert.deepEqual(sent, ["h2h3"], "one graded attempt");
        assert.deepEqual(errors, []);
        await context.close();
        continue;
      }
      if (passed) {
        await page.waitForSelector(".personal-board .an-stage.is-playable");
        assert.deepEqual(sent, []);
        const prompt = await page.$eval(".line-prompt", n => n.textContent);
        assert(prompt.includes(candidate[1].san));
        assert(!prompt.includes(candidate[2].san));
        await play(candidate[2]);
        await page.waitForSelector(".line-path");
        assert.equal(await page.$eval(".line-balance b", n => n.textContent), "+9");
      } else {
        await page.waitForFunction(() => document.querySelector(".line-prompt h2")?.textContent.includes("allows Qxe2"));
        assert(await page.$(".an-arrows path.t-threat"));
      }
      await click(".line-footer > button");
      await page.waitForSelector(".puzzle-review");
      for (let i=0;i<candidate.length;i++) {
        if (i===1) await click(".puzzle-steps button:last-child");
        if (i===2) {
          await page.waitForSelector(".board.playable");
          await play(candidate[i]);
        }
        await wait(430);
        const heading = await page.$eval(".puzzle-heading", n => n.textContent);
        const caption = await page.$eval(".puzzle-candidate", n => n.textContent);
        if (!i && name === "double") {
          assert.match(heading, /Double check/);
          assert.equal((await page.$$(".bd-arrow")).length, 2);
          assert.equal(await page.$('[data-square="a6"] .bd-covered'), null);
          assert.doesNotMatch(caption, /queen|a6/);
        }
        if (!i && name === "skewer") {
          assert.match(heading, /skewer/i);
          assert.equal(await page.$(".bd-guard"), null);
          assert.doesNotMatch(caption, /queen|e1/);
        }
        if (name === "skewer" && i===1) assert.equal(await page.$(".bd-guard"), null);
        if (name === "skewer" && i===2) assert.match(caption, /diagonal.*queen/);
        if (i===0) assert.equal(await page.$(".line-picker"), null);
        if (name === "miss") {
          if (!i) {
            assert.equal(await page.$(".puzzle-review .puzzle-next"), null);
            assert.equal((await page.$$(".puzzle-steps :is(a,button)")).length, 2);
            assert.match(await page.$eval(".puzzle-steps .puzzle-retry", a => a.href), /moment=miss$/);
          }
          if (i) assert(await page.$(".line-picker"));
          assert.equal((await page.$$(".bd-break")).length, i ? 0 : 1);
          assert.equal((await page.$$(".bd-arrow")).length, 1);
          assert.equal(await page.$('[data-square="e1"] img'), null);
          assert.match(caption, i ? /bishop.*take back/ : /rook.*bishop.*undefended/);
        }
        console.log(width,name,i+1,heading,caption);
        assert(Math.abs(await top()-initial)<1, "Board moved in " + name);
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        await page.screenshot({path:join(output,name+"-"+(i+1)+"-"+width+".png"),fullPage:true});
        if (i===1 && passed) {
          const controlTop = () => page.$eval(".puzzle-steps", el => el.getBoundingClientRect().top);
          const controls = await controlTop();
          await click(".follow-hint");
          await page.waitForSelector(name === "skewer" ? ".bd-through" : ".bd-hint");
          if (name === "skewer") {
            assert(await page.$(".bd-guard"));
            assert.equal(await page.$(".bd-arrow"), null);
            assert(await page.$('[data-square="b4"] .bd-hint'));
            assert(await page.$(".bd-through"));
            assert(await page.$(".bd-guide"));
            assert.equal(heading, "Black to move");
            assert.equal(await page.$('[data-square="e1"] .bd-hint'), null);
          }
          await wait(300);
          assert(Math.abs(controls - await controlTop()) < 1, "Hint shifted controls");
          await page.screenshot({path:join(output,name+"-hint-"+width+".png"),fullPage:true});
          await click(".follow-hint");
          await page.waitForSelector('[data-square="'+candidate[2].to+'"] .bd-hint');
          assert(await page.$(".bd-guard"));
          await wait(300);
          await page.screenshot({path:join(output,name+"-target-"+width+".png"),fullPage:true});
          assert(await page.$(".follow-reveal"));
          assert(Math.abs(controls - await controlTop()) < 1, "Showing the target shifted controls");
          await click(".follow-hide");
          await page.waitForSelector(".bd-hint",{hidden:true});
        }
      }
      if (passed) {
        assert.equal(await page.$(".puzzle-steps"), null);
        assert.equal((await page.$$(".tactic-steps button")).length, 3);
        assert(await page.$('[data-square="' + candidate[2].to + '"] .bd-covered'));
        assert.match(await page.$eval(".tactic-steps button", el => el.textContent), /Replay/);
        assert.equal(await page.$eval(".tactic-steps [aria-pressed=true] b", el => el.textContent), candidate[2].san);
        assert(await page.$eval(".puzzle-primary", n => n.getBoundingClientRect().bottom <= innerHeight));
        if (width === 1440) {
          await page.focus(".tactic-steps button:last-child");
          await page.keyboard.press("ArrowLeft");
          await page.waitForSelector(".tactic-steps button:nth-child(2)[aria-pressed=true]");
          assert.equal(await page.$(".board.playable"), null);
          await page.keyboard.press("ArrowRight");
          await page.waitForSelector(".tactic-steps button:last-child[aria-pressed=true]");
        }
        const replayTop = () => page.$eval(".tactic-steps", el => el.getBoundingClientRect().top);
        const captureTop = await replayTop();
        await click(".tactic-steps button:first-child");
        await page.waitForFunction(title => document.querySelector(".puzzle-heading").textContent === title,
          {}, flipped ? "A skewer" : "Double check and a fork");
        if (flipped) assert(await page.$(".bd-guard"));
        if (!flipped) {
          await page.waitForSelector('[data-square="a6"] .bd-covered');
          assert.equal((await page.$$(".bd-arrow")).length, 3);
          assert.equal(await page.$(".bd-guard"), null);
          await wait(540);
          await page.screenshot({path:join(output,"replay-"+width+".png"),fullPage:true});
        }
        assert.equal(await page.$(".puzzle-review .puzzle-primary"), null);
        assert(Math.abs(await replayTop() - captureTop) < 1, "The replay controls shifted on the check");
        await click(".tactic-forward");
        await page.waitForSelector(".tactic-steps button:nth-child(2)[aria-pressed=true]");
        assert.equal(await page.$(".board.playable"), null);
        assert.match(await page.$eval(".puzzle-candidate", n => n.textContent), /king moved.*queen/);
        assert(await page.$('[data-square="' + candidate[2].to + '"] .bd-covered'));
        await wait(430);
        assert(Math.abs(await replayTop() - captureTop) < 1, "The replay controls shifted on the reply");
        await page.screenshot({path:join(output,name+"-reply-"+width+".png"),fullPage:true});
        await click(".tactic-forward");
        await page.waitForSelector(".tactic-steps button:last-child[aria-pressed=true]");
        assert(Math.abs(await top()-initial)<1);
      }
      assert.deepEqual(sent,[sequence[0]]);
      assert.deepEqual(errors,[]);
      await context.close();
    }
  }));
} finally {
  await browser.close();
  server.close();
}
