import assert from "node:assert/strict";
import puppeteer from "puppeteer-core";
import { serveDrillWeb } from "../../src/web/serve.ts";
import { createServer } from "node:http";
const key = "right-key";
const server = createServer(async (req,res) => {
  if (req.url.startsWith("/api/players/")) {
    const known = req.headers.authorization === "Bearer " + key;
    return res.writeHead(known ? 200 : 401, {"content-type":"application/json"}).end(JSON.stringify(known ? {games:[]} : {error:"Unauthorized"}));
  }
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
  // Signed in once, the next day starts in the app. "Change account" and a key that stopped working both end that.
  const device = await browser.createBrowserContext();
  const visit = async () => {
    const p = await device.newPage();
    await p.goto(origin+"/games");
    await p.waitForFunction(()=>!document.querySelector("#login").hidden||!document.querySelector("#switch-account").hidden);
    return {p, signedIn: await p.$eval("#login",n=>n.hidden)};
  };
  const first = await visit();
  assert.equal(first.signedIn,false);
  await first.p.type("[name=player]","somebody");
  await first.p.type("[name=token]",key);
  await first.p.click("#login [type=submit]");
  await first.p.waitForSelector("#switch-account",{visible:true});
  await first.p.close();
  const second = await visit();
  assert.equal(second.signedIn,true,"Still signed in on a new tab");
  await second.p.evaluate(()=>{ for (const s of [sessionStorage,localStorage]) s.setItem("chess-rivet:owner",JSON.stringify({player:"somebody",token:"old-key"})); });
  await second.p.reload();
  await second.p.waitForFunction(()=>!localStorage.getItem("chess-rivet:owner"));
  await second.p.close();
  const third = await visit();
  assert.equal(third.signedIn,false,"A key that no longer works is not tried again");
  await third.p.evaluate(k=>localStorage.setItem("chess-rivet:owner",JSON.stringify({player:"somebody",token:k})),key);
  await third.p.reload();
  await third.p.waitForSelector("#switch-account",{visible:true});
  await Promise.all([third.p.waitForNavigation(),third.p.click("#switch-account")]);
  await third.p.waitForSelector("#login",{visible:true});
  await third.p.close();
  assert.equal((await visit()).signedIn,false,"Change account signs out for good");
  console.log("Staying signed in passed");
} finally { await browser.close(); server.close() }
