// Central counterplay lesson from a generated game position, on a phone. Mock server, no account data.
// Black's strike, a wrong White reply with Black's capture played out, a valid alternative, replay.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import puppeteer from "puppeteer-core";
import { serveDrillWeb } from "../../src/web/serve.ts";

const rows = new Map();
const server = createServer(async (req, res) => {
  const path = new URL(req.url, "http://localhost").pathname;
  if (await serveDrillWeb(path, res)) return;
  const json = (data) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(data));
  };
  if (path === "/api/local-session") return json({ player: "test", token: "test" });
  if (path.endsWith("/games"))
    return json({
      games: [
        {
          gameId: "london",
          provider: "chesscom",
          // Hex, like a real PGN hash: the coach refuses to save results under any other id.
          pgnHash: "c0ffee",
          color: "white",
          opponent: "Test",
          timeClass: "blitz",
          rated: true,
          result: "win",
          pgn: "1. d4 d5 2. Bf4 Nc6 3. e3 f6 4. Ne2 a6 5. h3 a5 6. g4 e5 7. Bg3 *",
        },
      ],
    });
  if (path.endsWith("/coach/verify")) {
    let body = "";
    for await (const chunk of req) body += chunk;
    const { claims } = JSON.parse(body);
    return json({ checks: claims.map(c => c.played === "f4g3"
      ? {holds:false,reason:"harmful",better:"d4e5",engineReply:"e5d4"}
      : {holds:true,reason:"sound"}) });
  }
  if (path.endsWith("/coach")) {
    if (req.method === "POST") {
      let s = "";
      for await (const chunk of req) s += chunk;
      const r = JSON.parse(s);
      // One row per attempt. A later save of the same attempt adds its next decisions.
      rows.set(r.id + "@" + r.at, r);
    }
    return json([...rows.values()]);
  }
  res.writeHead(404).end();
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const browser = await puppeteer.launch({ channel: "chrome", headless: true });
const shots = process.env.SHOTS;
try {
  const ctx = await browser.createBrowserContext();
  const p = await ctx.newPage();
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  p.setDefaultTimeout(5000);
  await p.setViewport({ width: 375, height: 667, hasTouch: true, isMobile: true });
  await p.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
  await p.goto("http://127.0.0.1:" + server.address().port + "/drills?mode=coach");
  await p.waitForSelector(".cs-lead [data-act=test]");
  assert.match(await p.$eval(".cs-lead h2", (e) => e.textContent), /Watch the center/);
  const tap = async (sel) => {
    await p.waitForSelector(sel);
    await p.tap(sel);
  };
  const play = async (from, to) => {
    for (const square of [from, to]) await tap('.an-key[data-square="' + square + '"]');
  };
  const text = () => p.$eval(".cs-panel", (e) => e.innerText);
  const buttonText = (label) =>
    p.evaluateHandle(
      (label) => [...document.querySelectorAll(".cs-panel button")].find((b) => b.textContent.startsWith(label)),
      label,
    );
  const press = async (label) => {
    const b = await buttonText(label);
    assert.ok(b.asElement(), "no button " + label + " in: " + (await text()));
    await b.asElement().tap();
  };
  const marks = () =>
    p.evaluate(() => ({
      arrows: document.querySelectorAll(".cs-play .an-arrow").length,
      knights: document.querySelectorAll(".cs-play .an-knight-arrow").length,
      threats: document.querySelectorAll(".cs-play .an-arrow.t-threat").length,
    }));
  let shot = 0;
  const geometry = async (label) => {
    const g = await p.evaluate(() => {
      const board = document.querySelector(".cs-play .an-stage").getBoundingClientRect();
      const buttons = [...document.querySelectorAll(".cs-panel .cs-actions button")].map((b) => b.getBoundingClientRect());
      return {
        width: board.width,
        inView: board.top >= -1 && board.bottom <= innerHeight + 1,
        action: buttons.length ? Math.max(...buttons.map((b) => b.bottom)) : 0,
        height: innerHeight,
        wide: document.documentElement.scrollWidth > innerWidth,
      };
    });
    assert.ok(g.width >= 300, label + ": board " + g.width);
    assert.equal(g.wide, false, label + ": horizontal scroll");
    assert.ok(g.action <= g.height + 1, label + ": actions end at " + g.action);
    assert.ok(g.inView, label + ": board out of view");
    if (shots) await p.screenshot({ path: shots + "/" + String(++shot).padStart(2, "0") + "-" + label + ".png" });
    return g;
  };

  // 1. Play as Black: a wrong push, a hint, then the strike.
  await tap(".cs-lead [data-act=test]");
  await p.waitForSelector(".cs-play .an-stage");
  assert.match(await text(), /Play as Black\. Push a center pawn/);
  assert.match(await p.$eval(".cs-meta", (e) => e.textContent), /Black · your game · White at bottom/);
  await geometry("black-question");
  await play("a5", "a4");
  await p.waitForFunction(() => document.querySelector(".cs-panel").innerText.includes("Try a pawn on the c, d or e file"));
  assert.match(await text(), /First try saved as missed/);
  await press("Hint");
  assert.match(await text(), /c, d and e files/);
  await play("e7", "e5");
  await p.waitForFunction(() => document.querySelector(".cs-panel h3").textContent.includes("e5"));
  const found = await text();
  assert.match(found, /Found on try 2 · e5/);
  assert.match(found, /hits White’s bishop on f4 \(guarded, but worth more than a pawn\)/);
  assert.match(found, /Black played it in your game/);
  await p.waitForFunction(() => document.querySelector(".cs-panel").innerText.includes("g4 passed the engine check"));
  const m1 = await marks();
  assert.ok(m1.threats >= 1, "the pawn's attack is drawn: " + JSON.stringify(m1));
  assert.ok(m1.knights >= 1, "the knight guard link is drawn: " + JSON.stringify(m1));
  await geometry("black-found");

  // 2. Play as White: a reply that leaves the bishop, Black's capture played out, then an alternative.
  await press("Continue as White");
  await p.waitForFunction(() => document.querySelector(".cs-panel").innerText.includes("Play as White"));
  // The second side's decision is part of the first test, not practice.
  assert.match(await text(), /In your game Black played e5 · decision 2/);
  await play("a2", "a3");
  await p.waitForFunction(() => document.querySelector(".cs-panel").innerText.includes("where the pawn can still take it"));
  assert.ok((await marks()).threats >= 1);
  assert.ok(await p.$(".cs-play .an-arrow.t-played"), "the previous move remains neutral after a miss");
  await geometry("white-miss");
  await press("Play Black");
  await p.waitForFunction(() => document.querySelector(".cs-panel").innerText.includes("What can you win now?"));
  await play("e5", "f4");
  await p.waitForFunction(() => document.querySelector(".cs-panel").innerText.includes("in this exchange"));
  assert.match(await text(), /Black gains 2 points/);
  await geometry("white-branch");
  await press("Back to the question");
  await p.waitForFunction(() => document.querySelector(".cs-panel").innerText.includes("Play as White"));
  // dxe5 is not the game move, and it is accepted as a sound alternative.
  await play("d4", "e5");
  await p.waitForFunction(() => document.querySelector(".cs-panel h3").textContent.includes("dxe5"));
  const alt = await text();
  assert.match(alt, /Found on try 2 · dxe5/);
  assert.match(alt, /can take back from (c6 and f6|f6 and c6).*f4 guards e5/);
  assert.match(alt, /In the game you played Bg3/);
  assert.doesNotMatch(alt, /\bbest\b|mistake|blunder/i);
  assert.ok((await marks()).knights >= 1, "the knight can take back on e5");
  await p.waitForFunction(() => document.querySelector(".cs-panel").innerText.includes("Stockfish found"));
  await geometry("white-alternative");

  await press("Continue as Black");
  await play("c6", "e5");
  assert.match(await text(), /renews the attack/);
  await play("f6", "e5");
  assert.match(await text(), /attacks White’s bishop on f4 again/);
  await geometry("renewed-attack");
  await tap(".cs-guide-head button");
  // A tested position leaves the home lead. Its shelf row reports the first test, not the retry.
  await tap(".cs-personal > details > summary");
  await tap(".cs-personal details details summary");
  await p.waitForSelector(".cs-personal details details button");
  assert.match(await p.$eval(".cs-personal", (e) => e.innerText), /First test · missed · then 0\/2 without help/);
  assert.match(await p.$eval(".cs-record", (e) => e.innerText), /0\/1 first tries without help · 0\/2 later decisions/);
  await tap(".cs-personal details details button");
  assert.match(await text(), /Practice · first test saved/);
  await play("e7", "e5");
  await press("Continue as White");
  // Mock a deeper tactical warning on a move that passed the local exchange count.
  await play("f4", "g3");
  await p.waitForFunction(() => document.querySelector(".cs-panel").innerText.includes("can answer exd4"));
  assert.match(await text(), /Stockfish prefers dxe5/);
  assert.match(await text(), /looks safe, but it isn’t best/);
  assert.ok((await marks()).threats >= 1);
  await geometry("deeper-warning");

  // 3. Optional replay: game moves are labelled as played.
  await press("Replay game line");
  await p.waitForFunction(() => document.querySelector(".cs-meta").textContent.includes("Played"));
  for (let i = 1; i < 3; i++) await press("Next move");
  assert.match(await p.$eval(".cs-meta", (e) => e.textContent), /Played · Bg3 · 3 \/ 3/);
  assert.match(await text(), /Before your next move/);
  await geometry("replay-end");
  const saved = [...rows.values()];
  assert.deepEqual(saved.map((r) => r.mode), ["test", "practice"]);
  assert.equal(saved[0].move, false, "the first try was a miss and stays a miss");
  // Black's push, White's reply and Black's renewed attack, each with its own first response.
  // White is at the bottom, so Black's decisions are the other side's.
  assert.deepEqual(
    saved[0].steps.map((s) => [s.side, s.kind, s.first, s.hint, s.tries]),
    [
      ["other", "move", "wrong", false, 2],
      ["own", "move", "wrong", false, 2],
      ["other", "move", "wrong", false, 2],
    ],
  );
  // The retry of the whole position is practice: its own row, the first test untouched.
  assert.equal(saved[1].steps[0].first, "right");
  assert.deepEqual(errors, []);
  console.log("central smoke ok", m1);
} finally {
  await browser.close();
  server.close();
}
