// Exercise the real scan → replay contract with a recorded line and deterministic engine choices.
import assert from "node:assert/strict";
import {createServer} from "node:http";
import puppeteer from "puppeteer-core";
import {Chess} from "chess.js";
import {serveDrillWeb} from "../../src/web/serve.ts";
import {parseGame,buildReplay} from "../../src/server/analysis/moment.ts";

const board = new Chess();
for (const san of "Nc3 Nf6 d4 Nc6 Nf3 d5 Bf4 e6 e3 Bd6 Bg3 Bxg3 hxg3 Ne4 Qd3 Nxc3 Qxc3 O-O O-O-O f6 Qd3 e5 Qxh7+ Kf7 Qh5+ Kg8 Bd3 e4 Qh8+ Kf7 Ne5+ Nxe5 dxe5 exd3 Qh5+ Kg8 exf6 dxc2 Qh7+ Kf7 Qh5+ Kg8 Rd4 Rxf6 Rg4 Bxg4".split(" ")) board.move(san);
const game = {gameId:"review",pgn:board.pgn(),color:"white",result:"loss",opponent:"Example",playedAt:1700000000,timeClass:"blitz",reviewPhase:"completed",pgnHash:"sample"};
const parsed = parseGame(game);
const moves = [38,40,42,44].map(ply=>({ply,moveNumber:ply/2+1,san:parsed.moves[ply].san,before:95,after:ply===44?8:80,drop:ply===44?87:15,confirmed:true}));
const replays = {
  38:{best:"f6f7",bestLine:["f6f7","f8f7","h5h8"],reply:["g8f7"],mateIn:null},
  40:{best:"d1d4",bestLine:["d1d4","f7f6"],reply:["g7g6","h5h7"],mateIn:null},
  42:{best:"f6f7",bestLine:["f6f7","f8f7","h5h8"],reply:["d8f6"],mateIn:null},
  44:{best:"h5h8",bestLine:["h5h8","g8f7","h8d8"],reply:["c8g4","h5g4"],mateIn:null},
};
const server=createServer(async(req,res)=>{
  const url = new URL(req.url,"http://localhost");
  if(await serveDrillWeb(url.pathname,res))return;
  const json = x=>{res.writeHead(200,{"Content-Type":"application/json"});res.end(JSON.stringify(x))};
  const path=url.pathname;
  if(path==="/api/local-session")return json({player:"test",token:"test"});
  if(path.endsWith("/games"))return json({games:[game]});
  if(path.endsWith("/review"))return json({game,moments:[]});
  if(path.endsWith("/moment/scan"))return json({state:"done",moves,owner:"white",decisivePly:44});
  if(path.endsWith("/moment/at"))return json(buildReplay(parsed,Number(url.searchParams.get("ply")),{streak:{},source:"review",moves,replays}));
  res.writeHead(404).end();
});
await new Promise(r=>server.listen(0,"127.0.0.1",r));
const origin="http://127.0.0.1:"+server.address().port;
const browser=await puppeteer.launch({channel:"chrome",headless:true});
try {
  for(const width of [390,375,1280]){
    const p=await browser.newPage(),errors=[];
    p.on("pageerror",err=>errors.push(err.message));
    p.setDefaultTimeout(5000);
    await p.setViewport({width,height:width===375?667:844,hasTouch:width<861,isMobile:width<861});
    await p.emulateMediaFeatures([{name:"prefers-reduced-motion",value:"reduce"},{name:"prefers-color-scheme",value:width===390?"dark":"light"}]);
    const next=()=>p.click(".an-beats .button-primary");
    const go=async ply=>{
      await p.goto(origin+"/analysis"+(ply===44?"":"?ply="+ply));
      await p.waitForSelector(".an-lesson");
      await p.evaluate(()=>document.fonts.ready);
    };
    const compare=async()=>{
      await next();
      await p.click(width < 861 ? ".an-compare-direct" : ".an-lesson-tools button:nth-child(2)");
      await p.waitForSelector(".an-pair:not([hidden])");
    };
    await go(44);
    assert(await p.$eval(".an-head", h => h.offsetHeight > 15 && h.innerText.includes("g4") && !h.innerText.includes("bishop")));
    if (width < 861) {
      assert.equal(await p.$eval(".an-tabs", el => el.offsetHeight), 0);
      const boardTop = () => p.$eval(".an-stage",e=>e.getBoundingClientRect().top);
      const top = await boardTop();
      await p.tap(".an-options");
      assert.equal(await boardTop(),top);
      await p.waitForSelector(".an-chrome .board-tools button", {visible:true});
      await p.keyboard.press("Escape");
      assert.equal(await p.$eval(".an-trend", el => el.open), false);
    }
    await p.screenshot({path:'/tmp/rv-open-'+width+'.png'});
    if(width<861){
      assert(await p.$eval(".an-pressure",e=>e.offsetHeight>0));
      assert(await p.$eval(".an-stage",e=>e.offsetWidth>=280));
      await p.tap('[data-square="g4"]');
      await p.screenshot({path:'/tmp/rv-pressure-'+width+'.png'});
      assert(await p.$eval(".an-beats",e=>e.getBoundingClientRect().bottom+scrollY<=innerHeight));
      await p.click('[data-square="g4"]');
    }
    await p.click('[data-square="h1"]');
    assert.match(await p.$eval(".an-pressure",x=>x.innerText),/Still on h1/);
    await p.click('[data-square="h1"]');
    await compare();
    await p.screenshot({path:'/tmp/rv-compare-'+width+'.png',fullPage:true});
    assert.match(await p.$eval(".an-head",x=>x.innerText),/Qh8/);
    assert.match(await p.$eval(".an-film-cap",x=>x.innerText),/f8/);
    const bottom=await p.$eval(".an-beats",e=>e.getBoundingClientRect().bottom + scrollY);
    assert(bottom <= p.viewport().height, "Main action off screen at "+width);
    await next();
    assert.match(await p.$eval(".an-film-cap",x=>x.innerText),/path to their queen/);
    await p.click(".an-finish-hint");
    await p.click(".an-show-finish");
    assert.equal(await p.$eval(".an-notation",x=>x.innerText),"Qxd8");
    await go(44);
    const count = () => p.$eval(".an-step-count",e=>e.innerText);
    assert.equal(await count(),"Step 1 of 4");
    await next(); await next();
    assert.equal(await count(),"Step 3 of 4");
    await next();
    assert.equal(await count(),"Step 4 of 4");
    assert.equal(await p.$eval(".an-notation",x=>x.innerText),"Qxg4");
    if(width<861){
      await p.click(".an-jump summary");
      await p.click(".an-jump-list button");
      await p.waitForFunction(()=>document.querySelector(".an-jump summary")?.innerText==="Move 20");
    } else await go(38);
    assert.match(await p.$eval(".an-repeats",x=>x.innerText),/22/);
    await compare();
    await next();
    await p.click(".an-option:first-child");
    assert.equal(await p.$eval(".an-notation",x=>x.innerText),"Kf7");
    await p.click(".an-option:last-child");
    assert.equal(await p.$eval(".an-notation",x=>x.innerText),"Rxf7");
    await p.click('.an-key[data-square="h5"]');
    await p.click('.an-key[data-square="h7"]');
    await p.waitForFunction(()=>document.querySelector(".an-film-cap").innerText.includes("Try again"));
    await p.click('.an-key[data-square="h5"]');
    await p.click('.an-key[data-square="h8"]');
    assert.match(await p.$eval(".an-film-cap",x=>x.innerText),/h1/);
    assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    assert.deepEqual(errors,[]);
    await p.close();
  }
} finally {await browser.close();server.close()}
