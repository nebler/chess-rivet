import assert from "node:assert/strict";
import puppeteer from "puppeteer-core";
import { serveDrillWeb } from "../../src/web/serve.ts";
import { createServer } from "node:http";
const server = createServer(async (req,res) => {
  if (!await serveDrillWeb(req.url, res)) res.writeHead(404).end();
});
await new Promise(r=>server.listen(0,"127.0.0.1",r));
const origin = "http://127.0.0.1:" + server.address().port;
const browser = await puppeteer.launch({channel:"chrome",headless:true});
try {
  for(const width of [390,1280,320]){
    const p = await browser.newPage(), errors=[];
    p.on("pageerror", e=>errors.push(e.message));
    await p.setViewport({width, height:width===320?667:844});
    await p.emulateMediaFeatures([{name:"prefers-color-scheme",value:width===390?"dark":"light"},{name:"prefers-reduced-motion",value:width===320?"reduce":"no-preference"}]);
    await p.goto(origin);
    await p.waitForSelector(".demo-options button");
    await p.evaluate(()=>document.fonts.ready);
    assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await p.screenshot({path:"/tmp/rv-welcome-"+width+".png",fullPage:true});
    const play = async text=>{
      await p.waitForFunction(t=>document.querySelector(".demo-options button")?.innerText.includes(t),{},text);
      await p.click(".demo-options button");
    };
    await play("Queen");
    await play("only reply");
    await play("Try the pawn");
    await play("only reply");
    await play("Play queen");
    await p.waitForFunction(()=>document.querySelector(".demo-title").textContent==="Checkmate.");
    await play("Try again");
    await Promise.all([p.waitForNavigation(),p.click(".welcome-link")]);
    await p.waitForSelector("#login",{visible:true});
    assert.equal(p.url(),origin+"/games");
    assert.deepEqual(errors,[]);
    await p.close();
    console.log("Landing and lesson passed at",width);
  }
} finally { await browser.close(); server.close() }
