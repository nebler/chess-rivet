// Games -> game review (timeline) -> analysis lesson, at 375x667, 390x844 and 1280, light and dark.
// Run after a web build: node --import tsx test/web/games-journey.mjs [screenshot folder]
// (CHESS_WEB_BUILD_DIR may point at a private build.)
import assert from "node:assert/strict";
import {createServer} from "node:http";
import {mkdir} from "node:fs/promises";
import puppeteer from "puppeteer-core";
import {Chess} from "chess.js";
import {serveDrillWeb} from "../../src/web/serve.ts";
import {parseGame,buildReplay} from "../../src/server/analysis/moment.ts";
const out = process.argv[2] ?? "/tmp/chess-rivet-journey"; await mkdir(out,{recursive:true});
const board = new Chess();
for (const san of "Nc3 Nf6 d4 Nc6 Nf3 d5 Bf4 e6 e3 Bd6 Bg3 Bxg3 hxg3 Ne4 Qd3 Nxc3 Qxc3 O-O O-O-O f6 Qd3 e5 Qxh7+ Kf7 Qh5+ Kg8 Bd3 e4 Qh8+ Kf7 Ne5+ Nxe5 dxe5 exd3 Qh5+ Kg8 exf6 dxc2 Qh7+ Kf7 Qh5+ Kg8 Rd4 Rxf6 Rg4 Bxg4".split(" ")) board.move(san);
const game = {gameId:"review",pgn:board.pgn(),color:"white",result:"loss",opponent:"Example",opponentRating:1510,myRating:1490,playedAt:1700000000,timeClass:"blitz",reviewPhase:"completed",pgnHash:"sample",momentCount:1,opening:"Van Geet Opening",url:""};
const parsed = parseGame(game);
const moves = [38,40,42,44].map(ply=>({ply,moveNumber:ply/2+1,san:parsed.moves[ply].san,before:95,after:ply===44?8:80,drop:ply===44?87:15,confirmed:true}));
const replays = {38:{best:"f6f7",bestLine:["f6f7","f8f7","h5h8"],reply:["g8f7"],mateIn:null},40:{best:"d1d4",bestLine:["d1d4","f7f6"],reply:["g7g6","h5h7"],mateIn:null},42:{best:"f6f7",bestLine:["f6f7","f8f7","h5h8"],reply:["d8f6"],mateIn:null},44:{best:"h5h8",bestLine:["h5h8","g8f7","h8d8"],reply:["c8g4","h5g4"],mateIn:null}};
const fen44 = parsed.fens[44];
const st = (fen,uci)=>{const m=new Chess(fen).move(uci);return {uci:m.lan,san:m.san,from:m.from,to:m.to,fen:m.after}};
const moment = {revisionId:"r",pgnHash:"sample",profileId:"p",tags:[],patternKey:"k",momentId:"m44",gameId:"review",ply:44,moveNumber:23,kind:"blunder",
  fen:fen44,playedUci:parsed.moves[44].uci,playedSan:parsed.moves[44].san,bestUci:"h5h8",bestSan:"Qh8+",beforeWin:95,afterWin:8,drop:87,
  evidence:{bestLine:[st(fen44,"h5h8")],punishLine:[st(parsed.fens[45],"c8g4")],cpBefore:400,cpAfter:-500,mateBefore:null,mateAfter:null,classifierVersion:"s"}};
const counts = { gamesReviewed: 1, moments: 1, byKind: {}, byMotif: {} };
const server=createServer(async(req,res)=>{
  const url = new URL(req.url,"http://localhost");
  if(await serveDrillWeb(url.pathname,res))return;
  const json = x=>{res.writeHead(200,{"Content-Type":"application/json"});res.end(JSON.stringify(x))};
  const path=url.pathname;
  if(path==="/api/local-session")return json({player:"test",token:"test"});
  if(path.endsWith("/import-progress")||path.endsWith("/import")) return json({playerId:"test",gamesFound:1,gamesReviewed:1,gamesFailed:0,archivesFound:1,backfillPending:false,discoveryStatus:"complete",indexFailure:null,etaSeconds:0});
  if(path.endsWith("/progress")) return json({playerId:"test",totals:counts,lastGames:{limit:10,...counts},previous:counts,weekly:[]});
  if(path.endsWith("/games"))return json({games:[game]});
  if(path.endsWith("/review"))return json({game,review:{phase:"completed"},moments:[moment],timeline:[]});
  if(path.endsWith("/moment/scan"))return json({state:"done",moves,owner:"white",decisivePly:44});
  if(path.endsWith("/moment/at"))return json(buildReplay(parsed,Number(url.searchParams.get("ply")),{streak:{},source:"review",moves,replays}));
  res.writeHead(404).end("{}");
});
await new Promise(r=>server.listen(0,"127.0.0.1",r));
const origin="http://127.0.0.1:"+server.address().port;
const browser=await puppeteer.launch({channel:"chrome",headless:true});
const vps=[[375,667],[390,844],[1280,900]];
try{for(const [w,h] of vps) for (const scheme of ["light","dark"]) {
  const p=await browser.newPage(); const errs=[]; p.on("pageerror",e=>errs.push(e.message));
  await p.emulateTimezone("Asia/Tokyo");
  await p.setViewport({width:w,height:h,isMobile:w<861,hasTouch:w<861});
  await p.emulateMediaFeatures([{name:"prefers-color-scheme",value:scheme},{name:"prefers-reduced-motion",value:"reduce"}]);
  const tag=`${w}-${scheme}`, phone=w<861;
  const inView = (sel) => p.$eval(sel, n => { const r = n.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight && r.width > 0; });
  const noSideScroll = async (label) => assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `no sideways scroll on ${label} at ${tag}`);

  // Games: the latest loss leads straight to its analysis lesson, with the full review beside it.
  await p.goto(origin+"/games"); await p.waitForSelector(".latest-review .an-stage");
  await p.evaluate(() => document.fonts.ready);
  const analyze = ".latest-review .actions .latest-analyze";
  assert.equal(await p.$eval(analyze, a => a.textContent), "Lesson · Move 23");
  assert.equal(await p.$eval(analyze, a => a.getAttribute("href")), "/analysis?view=moment&game=review&ply=44&hash=sample");
  assert(await p.$eval(analyze, a => a.classList.contains("button-primary")), "analysis is the main action");
  assert.deepEqual(await p.$$eval(".latest-review .actions a", as => as.map(a => a.textContent)), ["Lesson · Move 23", "See mistakes"],
    "two actions, no competing Coach link when the game has its own lesson");
  if (phone) assert(await inView(analyze), `Analyze reachable without scrolling at ${tag}`);
  await noSideScroll("Games");
  await p.screenshot({path:`${out}/1-games-${tag}.png`});

  // Game review: one gutter for back link, header and turning point; your side and both ratings named.
  assert.match(await p.$eval(".latest-review .statement", n => n.textContent), /rook for their bishop/);
  if (phone) await Promise.all([p.waitForNavigation(),p.tap(".latest-review .actions .review-link:not(.latest-analyze)")]);
  else await p.goto(origin+"/timeline?gameId=review#ply-44"); await p.waitForSelector(".report-moment .an-stage");
  await p.evaluate(() => document.fonts.ready);
  assert.equal(await p.$eval("main > .page-heading h1", n => n.textContent), "Mistakes", "the page keeps its heading for screen readers");
  assert(await p.$eval("main > .page-heading", n => n.getBoundingClientRect().height <= 1), "the generic heading takes no room");
  const lefts = await p.evaluate(() => [".report-back", ".report-header h2", ".report-meta", ".report-moment"]
    .map(sel => Math.round(document.querySelector(sel).getBoundingClientRect().left)));
  assert(lefts.every(x => x === lefts[0]) && lefts[0] >= 16, `review header aligned to the page gutter at ${tag}: ${lefts}`);
  assert.equal(await p.$eval(".report-meta", n => n.textContent), "Nov 14, 2023 · You played White · 1,490 vs 1,510");
  const outcome = await p.$eval(".report-header", h => [h.querySelector("h2"), h.querySelector(".game-outcome")].map(n => n.getBoundingClientRect().toJSON()));
  const middle = outcome[1].top + outcome[1].height / 2;
  assert(middle > outcome[0].top && middle < outcome[0].bottom && outcome[1].left > outcome[0].left, `result sits beside the opponent at ${tag}`);
  await noSideScroll("the review");
  await p.screenshot({path:`${out}/2-timeline-${tag}.png`});
  await p.evaluate(() => scrollTo(0, 0));
  await p.screenshot({path:`${out}/2-timeline-top-${tag}.png`});

  // Analysis, entered from Games by keyboard: the lesson for that move, with the board and next step on screen.
  if (phone) {
    assert(await inView(".report-back"));
    await Promise.all([p.waitForNavigation(),p.tap(".moment-analyze")]);
  } else {
  await p.goto(origin+"/games"); await p.waitForSelector(analyze);
  await p.focus(analyze);
  await Promise.all([p.waitForNavigation(), p.keyboard.press("Enter")]);
  }
  await p.waitForSelector(".an-lesson"); await p.evaluate(() => document.fonts.ready);
  assert.match(await p.$eval(".an-head", n => n.innerText), /g4/);
  assert.match(await p.$eval(".an-step-meta", n => n.innerText), /Move 23 · Blunder · White to move/);
  assert.match(await p.$eval(".an-losses", s => s.selectedOptions[0].text), /^vs Example · Nov 14/);
  if (phone) {
    // Picker, Options and the move jump share one row; the picker keeps most of it.
    const row = await p.evaluate(() => [".an-losses", ".an-options", ".an-jump summary"].map(sel => document.querySelector(sel).getBoundingClientRect())
      .map(r => ({ top: Math.round(r.top), width: Math.round(r.width), right: Math.round(r.right) })));
    assert(row.every(r => Math.abs(r.top - row[0].top) <= 2), `analysis controls on one row at ${tag}: ${JSON.stringify(row)}`);
    assert(row[0].width >= 180, `loss picker readable at ${tag}: ${JSON.stringify(row)}`);
    assert(row.every(r => r.right <= w - 15), `controls inside the gutter at ${tag}`);
    assert.equal(await p.$eval(".an-options", b => b.getAttribute("aria-label") ?? b.textContent), "Options");
    assert.equal(await p.$eval(".an-jump summary", n => getComputedStyle(n).whiteSpace), "nowrap");
    assert(await p.$eval(".an-jump summary", n => n.offsetHeight <= 48), "Move jump stays one line");
    assert(await inView(".an-stage"), `board on screen at ${tag}`);
    assert(await inView(".an-beats .button-primary"), `next step on screen at ${tag}`);
  }
  await noSideScroll("analysis");
  await p.screenshot({path:`${out}/3-analysis-${tag}.png`});
  if (phone) {
    assert(await inView(".an-try-direct"));
    await p.tap(".an-try-direct");
    await p.waitForSelector(".an-beats.is-trying");
    await p.tap(".an-beats button:first-child");
    await p.tap('[data-square="g4"]');
    await p.waitForFunction(()=>document.querySelector(".an-pressure")?.innerText.includes("c8"));
    await p.tap(".an-beats .button-primary");
    await p.tap(".an-compare-direct");
    await p.waitForSelector(".an-pair:not([hidden])");
    await p.tap(".an-jump summary");
    await p.tap(".an-jump-list button");
    await p.waitForFunction(()=>document.querySelector(".an-jump summary")?.innerText==="Move 20");
    await p.goBack();
    await p.waitForFunction(()=>document.querySelector(".an-jump summary")?.innerText==="Move 23");
    assert.match(await p.$eval(".an-step-count", n=>n.innerText),/Step 2/);
  }
  assert.deepEqual(errs, []);
  console.log(`Games journey passed at ${tag}.`);
  await p.close();
}}finally{await browser.close();server.close()}
