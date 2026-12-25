import { reviewFixture } from "./review-fixture.mjs";
// Games -> game review -> analysis lesson, at 375x667, 390x844 and 1280, light and dark.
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
const record = {game,review:{phase:"completed"},moments:[moment],timeline:[]};
const fixture = await reviewFixture([record]);
const server=createServer(async(req,res)=>{
  const url = new URL(req.url,"http://localhost");
  if(await serveDrillWeb(url.pathname,res))return;
  const json = x=>{res.writeHead(200,{"Content-Type":"application/json"});res.end(JSON.stringify(x))};
  const path=url.pathname;
  if(path==="/api/local-session")return json({player:"test",token:"test"});
  if(path.endsWith("/import-progress")||path.endsWith("/import")) return json({playerId:"test",gamesFound:1,gamesReviewed:1,gamesFailed:0,archivesFound:1,backfillPending:false,discoveryStatus:"complete",indexFailure:null,etaSeconds:0});
  if(path.endsWith("/progress")) return json({playerId:"test",totals:counts,lastGames:{limit:10,...counts},previous:counts,weekly:[]});
  if(path.endsWith("/analysis/review/games"))return json(fixture.index);
  if(path.endsWith("/analysis/review/game"))return json(fixture.game(url.searchParams.get("id")));
  if(path.endsWith("/games"))return json({games:[game]});
  if(path.endsWith("/review"))return json(record);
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

  await p.goto(origin+"/games");
  await p.waitForSelector(".rv-entry");
  assert(await inView(".rv-entry"), "most recent game is in view");
  assert.equal(await p.$eval(".rv-trends", n => n.open), false);
  await noSideScroll("Games");
  await p.screenshot({path:`${out}/1-games-${tag}.png`});

  if (phone) await Promise.all([p.waitForNavigation(),p.tap(".rv-entry")]);
  else await p.goto(origin+"/timeline?gameId=review#ply-44");
  await p.waitForSelector(".rv-caption");
  assert.equal(new URL(p.url()).searchParams.get("ply"), "44");
  assert.equal(await p.$eval("main > .page-heading h1", n => n.textContent), "Games");
  assert(await p.$eval("main > .page-heading", n => n.getBoundingClientRect().height <= 1));
  assert.deepEqual(await p.$$eval(".rv-identity small", nodes => nodes.map(n => n.innerText.split(" ")[0])), ["1510","1490"]);
  assert.equal(await p.$('.rv-caption a[href^="/analysis"]'), null, "The review tells the whole story itself");
  await noSideScroll("the review");
  await p.screenshot({path:`${out}/2-review-${tag}.png`});

  // Once the answer is known, the position can be held against Nemesis.
  const from = await p.evaluate(() => { const all = [...document.querySelectorAll(".rv-caption button")];
    all.find(b => b.textContent === "Show better move")?.click();
    return [...document.querySelectorAll(".rv-actions .study-action button")].map(b => b.textContent); });
  assert.deepEqual(from, ["Play Nemesis from here"]);
  await p.goto(origin + "/analysis?view=moment&game=review&ply=44&hash=sample");
  await p.waitForSelector(".rv-caption");
  assert.equal(new URL(p.url()).pathname + new URL(p.url()).search, "/games?game=review&ply=44");
  assert.deepEqual(errs, []);
  console.log(`Games journey passed at ${tag}.`);
  await p.close();
}}finally{await browser.close();server.close()}
