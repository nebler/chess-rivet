import assert from "node:assert/strict";
import { createServer } from "node:http";
import puppeteer from "puppeteer-core";
import { serveDrillWeb } from "../../src/web/serve.ts";

// A missed free queen. The engine route is mocked: confirmed, then unavailable.
let mode = "confirm";
const posted = [];
const server = createServer(async (req, res) => {
  const path = new URL(req.url, "http://localhost").pathname;
  if (await serveDrillWeb(path, res)) return;
  const json = (data, status = 200) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(data));
  };
  if (path === "/api/local-session") return json({ player: "test", token: "test" });
  if (path.endsWith("/games"))
    return json({
      games: [
        {
          gameId: "one", provider: "chesscom", pgnHash: "c" + mode, color: "white", opponent: "Test",
          timeClass: "blitz", rated: true, result: "loss",
          pgn: "1. e4 e5 2. Nf3 Qh4 3. a3 Qxe4+ 4. Be2 Qxe2#",
        },
      ],
    });
  if (path.endsWith("/coach/verify")) {
    let s = "";
    for await (const chunk of req) s += chunk;
    const { claims } = JSON.parse(s);
    posted.push(...claims);
    if (mode !== "confirm") return json({ error: "Engine unavailable" }, 503);
    return json({
      checks: claims.map((c) => ({
        holds: true, reason: "gain", better: c.proposed, cost: 900,
        played: { cp: -500, mate: null }, alternative: { cp: 400, mate: null },
      })),
    });
  }
  if (path.endsWith("/coach")) return json([]);
  res.writeHead(404).end();
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const browser = await puppeteer.launch({ channel: "chrome", headless: true });
try {
  for (const [width, m] of [[375, "confirm"], [1280, "confirm"], [375, "down"]]) {
    mode = m;
    posted.length = 0;
    const ctx = await browser.createBrowserContext();
    const p = await ctx.newPage();
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    p.setDefaultTimeout(6000);
    await p.setViewport({ width, height: width === 375 ? 667 : 844, hasTouch: true, isMobile: width < 500 });
    const verdict = p.waitForResponse((r) => r.url().endsWith("/coach/verify"));
    await p.goto("http://127.0.0.1:" + server.address().port + "/drills?mode=coach");
    // The goal counts only what the engine confirmed. Without it the position is only an example.
    const goal = () => p.$eval('.cs-goal[data-goal="convert"] .cs-goal-games', (e) => e.innerText);
    const confirmed = () => p.waitForFunction(() => /1 mistake/.test(document.querySelector(".cs-why")?.textContent ?? ""));
    if (m === "confirm") {
      await confirmed();
      await p.reload();
      await confirmed();
      assert.match(await goal(), /1 mistake/);
    } else {
      await verdict;
      await p.waitForSelector(".cs-lead [data-act=walk]");
      await new Promise((r) => setTimeout(r, 200));
      assert.match(await goal(), /1 position/);
      assert.doesNotMatch(await goal(), /mistake|missed/);
    }
    assert.deepEqual(posted.map((c) => [c.kind, c.played, c.proposed]), [["gain", "a2a3", "f3h4"]],
      "one question to the engine, and a reload reuses the saved verdict");
    await p.waitForSelector('[data-act="walk"]');
    await p.tap('[data-act="walk"]');
    await p.waitForSelector(".cs-panel .cs-check");
    const panel = await p.$eval(".cs-panel", (e) => ({ title: e.querySelector("h3").textContent, check: e.querySelector(".cs-check").textContent }));
    assert.equal(panel.title, "What to notice");
    // Step forward and back: the plain step-0 view shows the item title.
    await p.tap(".cs-panel .button-primary");
    await p.waitForFunction(() => [...document.querySelectorAll(".cs-panel button")].some((b) => b.textContent === "Back"));
    await p.evaluate(() => [...document.querySelectorAll(".cs-panel button")].find((b) => b.textContent === "Back").click());
    await p.waitForSelector(".cs-panel .cs-check");
    panel.title = await p.$eval(".cs-panel h3", (e) => e.textContent);
    if (m === "confirm") {
      assert.equal(panel.title, "A free queen was there");
      assert.equal(panel.check, "Engine check: Nxh4 left you in a much stronger position than a3.");
    } else {
      // Unverified: neutral title, no claim that a miss happened.
      assert.equal(panel.title, "Spot a loose piece");
      assert.match(panel.check, /isn’t available right now, so this isn’t counted as a miss/);
    }
    const box = await p.$eval(".cs-panel .cs-check", (e) => {
      const r = e.getBoundingClientRect();
      return { right: r.right, width: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth };
    });
    assert.ok(box.right <= box.width && box.scroll <= box.width, "evidence fits without horizontal scroll");
    assert.deepEqual(errors, []);
    await ctx.close();
    console.log("ok", width, m);
  }
} finally {
  await browser.close();
  server.close();
}
