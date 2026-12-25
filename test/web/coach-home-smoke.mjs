// Coach home for a ~500 blitz London player, at 375×667, 390×844 and 1280×800. Mock server, no account data.
// The next lesson comes from a confirmed miss on one of the player's goals, says why, and never calls an
// example a weakness. A due recall still leads. Guided studies for the lead are one tap away.
// SHOTS=<dir> saves a full-page screenshot per viewport.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import puppeteer from "puppeteer-core";
import { serveDrillWeb } from "../../src/web/serve.ts";
import { homeGames } from "./coach-home-fixture.ts";

let games = Object.values(homeGames);
let rows = [];
const server = createServer(async (req, res) => {
  const path = new URL(req.url, "http://localhost").pathname;
  if (await serveDrillWeb(path, res)) return;
  const json = (data) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(data));
  };
  if (path === "/api/local-session") return json({ player: "test", token: "test" });
  if (path.endsWith("/games")) return json({ games });
  if (path.endsWith("/coach/verify")) {
    let body = "";
    for await (const chunk of req) body += chunk;
    const { claims } = JSON.parse(body);
    return json({ checks: claims.map(() => ({ holds: true, reason: "sound" })) });
  }
  if (path.endsWith("/coach")) {
    // The home is read-only here: nothing is saved.
    if (req.method === "POST") return json(rows);
    return json(rows);
  }
  res.writeHead(404).end();
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + server.address().port + "/drills?mode=coach";
const browser = await puppeteer.launch({ channel: "chrome", headless: true });
const shots = process.env.SHOTS;
const sizes = [
  [375, 667],
  [390, 844],
  [1280, 800],
];
try {
  for (const [width, height] of sizes) {
    const ctx = await browser.createBrowserContext();
    const p = await ctx.newPage();
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    p.setDefaultTimeout(8000);
    await p.setViewport({ width, height, hasTouch: width < 500, isMobile: width < 500 });
    await p.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
    games = Object.values(homeGames);
    rows = [];
    await p.goto(base);
    await p.waitForSelector(".cs-lead [data-act=test]");
    // Engine checks settle in the background; wait for the confirmed count.
    await p.waitForFunction(() => /mistake/.test(document.querySelector(".cs-why")?.textContent ?? "") &&
      /2 mistakes/.test(document.querySelector('.cs-goal[data-goal="convert"]')?.textContent ?? ""));
    // The goals are the one way in: nothing is listed a second time below them.
    assert.equal(await p.$eval(".cs", (e) => e.lastElementChild.lastElementChild.className), "cs-tracks");
    const lead = await p.$eval(".cs-lead", (e) => e.innerText);
    // Confirmed evidence leads, and pieces lost for free come before the drawn win.
    assert.match(lead, /in your games.* · Keep your pieces/);
    assert.match(lead, /1 mistake like this in your games/);
    // The test never shows the answer on the home.
    assert.doesNotMatch(lead, /Qe8|Kf6/);
    // Why this lesson, from evidence only.
    const why = await p.$eval(".cs-why", (e) => e.innerText);
    assert.match(why, /1 mistake/);
    // Goals: each one shows what the games contain, examples are never counted as misses.
    const goals = await p.$$eval(".cs-goal", (list) =>
      list.map((g) => ({ id: g.dataset.goal, text: g.innerText || g.textContent })),
    );
    // The lead's goal first, then by mistakes: 2 tactics, 1 stalemate, 1 unconfirmed endgame miss. London is for later, folded away.
    assert.deepEqual(
      goals.map((g) => g.id),
      ["convert", "finish", "endgame", "wing"],
    );
    assert.match(goals[0].text, /2 mistakes/);
    assert.match(goals[1].text, /1 mistake/);
    assert.match(goals[2].text, /1 missed chance/);
    assert.doesNotMatch(goals[2].text, /mistake/);
    const london = goals.find((g) => g.id === "wing");
    assert.ok(london, "London goal kept");
    assert.equal(await p.$eval(".cs-later", node => node.open), false);
    assert.ok(await p.$('.cs-later .cs-goal[data-goal="wing"]'));
    assert.doesNotMatch(london.text, /miss/i, "an example is not a miss: " + london.text);
    assert.match(london.text, /1 position/);
    // A goal that does not lead offers its own position from the games.
    assert.ok(await p.$('.cs-goal[data-goal="finish"] [data-act="goal-games"]'));
    // Guided study for each goal, one tap away.
    assert.ok(await p.$('.cs-goal[data-goal="wing"] [data-guide]'), "London study reachable");
    assert.ok(await p.$('.cs-goal[data-goal="finish"] [data-guide]'), "Finishing study reachable");
    // Layout: no horizontal scroll, lead action above the fold, touch targets large enough.
    const g = await p.evaluate(() => {
      const primary = document.querySelector(".cs-lead .button-primary").getBoundingClientRect();
      const targets = [...document.querySelectorAll(".cs-tracks button, .cs-tracks a, .cs-lead button")]
        .filter((b) => b.offsetParent)
        .map((b) => b.getBoundingClientRect())
        .filter((r) => r.height < 40 || r.width < 44).length;
      return {
        wide: document.documentElement.scrollWidth > innerWidth,
        primary: primary.bottom,
        targets,
        height: innerHeight,
      };
    });
    assert.equal(g.wide, false, width + ": horizontal scroll");
    assert.ok(g.primary <= g.height, width + ": primary action below the fold at " + g.primary);
    assert.equal(g.targets, 0, width + ": small touch targets");
    if (shots) await p.screenshot({ path: shots + "/home-" + width + "x" + height + ".png", fullPage: true });
    await p.click(".cs-later > summary");
    await p.click('.cs-later [data-guide="rook-lift"]');
    await p.waitForSelector(".cs-guide-head");
    assert.match(await p.$eval(".cs-guide-head", n => n.innerText), /When to stop pushing/i);
    assert.deepEqual(errors, []);
    await ctx.close();
  }

  // A due recall still comes first, before any new lesson from the games.
  {
    const ctx = await browser.createBrowserContext();
    const p = await ctx.newPage();
    p.setDefaultTimeout(8000);
    await p.setViewport({ width: 390, height: 844, hasTouch: true, isMobile: true });
    const at = Date.now() - 3 * 86400000;
    const id = "spot:stalemate-check:abcdef:0";
    rows = [
      {
        id,
        mode: "test",
        plan: false,
        move: true,
        finish: null,
        hint: false,
        revealed: false,
        seconds: 9,
        at,
        startedAt: at - 9000,
        steps: [{ side: "own", kind: "move", first: "right", hint: false, revealed: false, tries: 1 }],
      },
    ];
    await p.goto(base);
    await p.waitForSelector('.cs-lead [data-act="recall"]');
    assert.match(await p.$eval(".cs-lead", (e) => e.innerText), /Memory check/i);
    // The goal card never reopens the answered position early: it would spoil the delayed recall.
    const finish = await p.$eval('.cs-goal[data-goal="finish"]', (e) => e.innerText);
    assert.match(finish, /all answered/);
    assert.equal(await p.$('.cs-goal[data-goal="finish"] [data-act="goal-games"]'), null);
    if (shots) await p.screenshot({ path: shots + "/home-recall-390x844.png", fullPage: true });
    await ctx.close();
  }
  console.log("coach home smoke ok");
} finally {
  await browser.close();
  server.close();
}
