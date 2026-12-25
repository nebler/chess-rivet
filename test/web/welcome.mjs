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
      await p.waitForFunction(t=>document.querySelector(".demo-options > *")?.innerText.includes(t),{},text);
      await p.click(".demo-options > *");
    };
    const title = text => p.waitForFunction(t=>document.querySelector(".demo-title").textContent.includes(t),{},text);
    const move = async (from,to) => { for (const square of [from,to]) await p.$eval(`.an-key[data-square="${square}"]`,n=>n.click()); };
    await play("Show why");
    await play("Find the better move");
    await p.waitForSelector(".an-key");
    await move("h5","d5");
    await p.waitForFunction(()=>document.querySelector(".demo-note").textContent.startsWith("That isn’t it"));
    await move("h5","h7");
    await play("Find the better move");
    await move("f6","f7");
    await title("Their own rook");
    await move("h5","f7");
    await p.waitForFunction(()=>document.querySelector(".demo-note").textContent.startsWith("Not checkmate yet"));
    await move("h5","h8");
    await title("Checkmate.");
    assert.equal(await p.$eval(".demo-options a",n=>new URL(n.href).pathname),"/games");
    await p.click(".demo-reset");
    await play("Show why");
    await play("Find the better move");
    await play("Show the move");
    await title("Their own rook");
    await play("Show the move");
    await title("Checkmate.");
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
  // A profile address, and the space a phone adds behind a word, still give the name.
  await first.p.type("[name=player]","https://www.chess.com/member/somebody ");
  assert.equal(await first.p.$eval("[name=player]",n=>n.value),"somebody");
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
