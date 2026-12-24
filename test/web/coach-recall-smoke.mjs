// Delayed recall in the browser, against a mocked bank and a mocked clock.
// A day after a test, the Coach home leads with one recall on a fresh position from another game.
// The answer is saved as a recall (never a first test), survives a reload, and once every other game
// is used, the idea comes back as a repeat of the same position.
// Uses the build in CHESS_WEB_BUILD_DIR (or the default build folder).
import assert from "node:assert/strict";
import { createServer } from "node:http";
import puppeteer from "puppeteer-core";
import { serveDrillWeb } from "../../src/web/serve.ts";

const H = 3_600_000;
const DAY = 24 * H;
const t0 = Date.now() - 1000;
const cue = "spot:mate-in-one:a:3";
const fresh = "spot:mate-in-one:b:3";
const seed = {
  id: cue, mode: "test", plan: false, move: false, finish: null, hint: false, revealed: false,
  seconds: 6, at: t0, startedAt: t0 - 6000,
  steps: [{ side: "own", kind: "square", first: "right", hint: false, revealed: false, tries: 1 }],
};
const rows = new Map();
const posted = [];
let noGames = false;
const server = createServer(async (req, res) => {
  const path = new URL(req.url, "http://localhost").pathname;
  if (await serveDrillWeb(path, res)) return;
  const json = (data) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(data));
  };
  if (path === "/api/local-session") return json({ player: "recall", token: "test" });
  if (path.endsWith("/games") && noGames) return json({ games: [] });
  if (path.endsWith("/games"))
    return json({
      games: [
        { gameId: "one", provider: "chesscom", pgnHash: "a", color: "black", opponent: "Test", timeClass: "blitz",
          rated: true, result: "win", pgn: "1. f3 e5 2. g4 Nc6 3. a3 Qh4#" },
        { gameId: "another", provider: "chesscom", pgnHash: "b", color: "black", opponent: "Other", timeClass: "rapid",
          rated: true, result: "win", pgn: "1. f4 e6 2. g4 Qh4#" },
      ],
    });
  if (path.endsWith("/coach")) {
    if (req.method === "POST") {
      let s = "";
      for await (const chunk of req) s += chunk;
      const r = JSON.parse(s);
      posted.push(r);
      rows.set(r.id + ":" + r.at, r);
    }
    return json([...rows.values()]);
  }
  res.writeHead(404).end();
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const origin = "http://127.0.0.1:" + server.address().port;
const browser = await puppeteer.launch({ channel: "chrome", headless: true });

/** The answers saved earlier have arrived. */
const earlier = (p) => p.waitForResponse((r) => r.url().endsWith("/coach") && r.request().method() === "GET").then((r) => r.text());

/** A page whose clock runs `offset` ms ahead of the real one. */
async function open(ctx, width, offset) {
  const p = await ctx.newPage();
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  p.setDefaultTimeout(5000);
  await p.evaluateOnNewDocument((offset) => {
    const RealDate = Date;
    const now = () => RealDate.now() + offset;
    class Shifted extends RealDate {
      constructor(...args) {
        super(...(args.length ? args : [now()]));
      }
      static now() {
        return now();
      }
    }
    globalThis.Date = Shifted;
  }, offset);
  await p.setViewport({ width, height: width < 500 ? 667 : 844, hasTouch: true, isMobile: width < 500 });
  await p.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
  const loaded = earlier(p);
  await p.goto(origin + "/drills?mode=coach");
  await loaded;
  // The game scan settles the lead.
  await p.waitForFunction(() => !document.querySelector(".cs-lead .is-busy"));
  return { p, errors };
}
async function until(test) {
  for (let i = 0; i < 100 && !test(); i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(test(), "timed out waiting for a save");
}
const lead = (p) =>
  p.$eval(".cs-lead", (l) => ({
    kicker: l.querySelector(".cs-kicker").textContent,
    act: l.querySelector(".cs-lead-actions .button-primary")?.dataset.act,
    primaries: l.querySelectorAll(".button-primary").length,
    note: l.querySelector(".cs-recall-note")?.innerText ?? "",
    wide: document.documentElement.scrollWidth > innerWidth,
  }));

try {
  for (const width of [375, 1280]) {
    rows.clear();
    posted.length = 0;
    rows.set(cue + ":" + seed.at, seed);

    // 20 hours later: too soon, nothing comes back.
    const early = await browser.createBrowserContext();
    const a = await open(early, width, 20 * H);
    const before = await lead(a.p);
    assert.notEqual(before.act, "recall", "no recall before a day has passed");
    assert.match(before.note, /Next memory check · Close every escape in \d+ hours?, on a position from another game/);
    assert.deepEqual(a.errors, []);
    await early.close();

    // 26 hours later: one main action, a recall on a fresh position from the other game.
    const ctx = await browser.createBrowserContext();
    const { p, errors } = await open(ctx, width, 26 * H);
    const due = await lead(p);
    assert.equal(due.act, "recall");
    assert.equal(due.primaries, 1, "one main action");
    assert.match(due.kicker, /Memory check · new position from another game/);
    assert.match(await p.$eval(".cs-lead", (l) => l.innerText), /Your first score stays the same/);
    assert.equal(due.wide, false, width + ": horizontal scroll on home");
    await p.tap('.cs-lead [data-act="recall"]');
    await p.waitForSelector(".cs-panel .cs-tag");
    assert.match(await p.$eval(".cs-panel .cs-tag", (t) => t.textContent), /Memory check · new position from another game/);
    await p.tap('.an-key[data-square="h4"]');
    await until(() => posted.some((r) => r.mode === "recall"));
    const saved = posted.filter((r) => r.mode === "recall");
    assert.equal(saved.length >= 1, true);
    assert.deepEqual(
      { id: saved[0].id, of: saved[0].of, seen: saved[0].seen, first: saved[0].steps[0].first },
      { id: fresh, of: cue, seen: undefined, first: "right" },
    );
    // Never saved as a test or as practice.
    assert.equal(posted.some((r) => r.id === fresh && r.mode !== "recall"), false);
    const width1 = await p.evaluate(() => document.documentElement.scrollWidth > innerWidth);
    assert.equal(width1, false, width + ": horizontal scroll in recall");

    // Home again, then a reload: the recall is reported, not offered again, and the first test is untouched.
    await p.tap(".cs-guide-head button");
    await p.waitForSelector(".cs-lead");
    for (const pass of ["home", "reload"]) {
      if (pass === "reload") {
        const loaded = earlier(p);
        await p.reload();
        await loaded;
        await p.waitForFunction(() => !document.querySelector(".cs-lead .is-busy"));
      }
      await p.waitForFunction(() => /first memory check/.test(document.querySelector(".cs-recall-note")?.innerText ?? ""));
      const after = await lead(p);
      assert.notEqual(after.act, "recall", pass + ": recall not offered again the same day");
      assert.equal(after.primaries, 1, pass + ": one main action");
      assert.match(after.note, /On your first memory check, you remembered 1 of 1 idea/);
      assert.match(after.note, /1 idea tried on a new position from another game/);
      assert.match(after.note, /Next memory check · Close every escape in 7 days, the same position/);
      assert.match(
        await p.$eval(".cs-personal-count", (c) => c.textContent),
        /1\/1 first tries without help/,
        pass + ": the unseen first test is unchanged",
      );
    }
    assert.deepEqual(errors, []);
    await ctx.close();

    // A week and more later, every other game is used: the idea comes back as the same position.
    const later = await browser.createBrowserContext();
    const c = await open(later, width, 26 * H + 8 * DAY);
    const repeat = await lead(c.p);
    assert.equal(repeat.act, "recall");
    assert.match(repeat.kicker, /Memory check · same position as before/);
    await c.p.tap('.cs-lead [data-act="recall"]');
    await c.p.waitForSelector(".cs-panel .cs-tag");
    assert.match(await c.p.$eval(".cs-panel .cs-tag", (t) => t.textContent), /same position as before/);
    // Showing the answer first saves the recall, but it is not graded.
    await c.p.tap(".cs-panel .cs-actions button:last-child");
    await until(() => posted.filter((r) => r.mode === "recall").length >= 2);
    const shown = posted.filter((r) => r.mode === "recall").at(-1);
    assert.equal(shown.steps[0].first, "none");
    await c.p.tap(".cs-guide-head button");
    await c.p.waitForFunction(() => /shown before answering, not graded/.test(document.querySelector(".cs-recall-note")?.innerText ?? ""));
    assert.doesNotMatch((await lead(c.p)).note, /0 of 0/);
    assert.deepEqual(c.errors, []);
    await later.close();
    console.log("coach recall ok at " + width + "px");
  }
  // Hint exposure survives leaving, and a stale tab cannot launch the same fresh assessment.
  rows.clear();
  posted.length = 0;
  rows.set(cue + ":" + seed.at, seed);
  const tabs = await browser.createBrowserContext();
  const stale = await open(tabs, 375, 26 * H);
  const hintPage = (await open(tabs, 375, 26 * H)).p;
  await hintPage.tap('.cs-lead [data-act="recall"]');
  await hintPage.waitForSelector(".cs-panel .cs-actions button");
  await hintPage.tap(".cs-panel .cs-actions button");
  await until(() => posted.some((r) => r.mode === "study" && r.hint));
  await hintPage.tap(".cs-guide-head button");
  await hintPage.waitForSelector(".cs-lead");
  assert.notEqual((await lead(hintPage)).act, "recall");
  await stale.p.bringToFront();
  await stale.p.tap('.cs-lead [data-act="recall"]');
  await stale.p.waitForFunction(() => !document.querySelector('.cs-lead [data-act="recall"]'));
  assert.equal(await stale.p.$(".cs-play"), null);
  await tabs.close();

  // A set position (the pawn race) comes back as the same position. Leaving after the plan feedback
  // still counts as contact, so the recall is not offered again at once, and nothing is graded.
  noGames = true;
  rows.clear();
  posted.length = 0;
  const race = { ...seed, id: "race", plan: true, move: true, steps: [{ ...seed.steps[0], kind: "choice" }] };
  rows.set("race:" + race.at, race);
  const setCtx = await browser.createBrowserContext();
  const s = await open(setCtx, 375, 26 * H);
  const set = await lead(s.p);
  assert.equal(set.act, "recall");
  assert.equal(set.primaries, 1);
  assert.match(set.kicker, /Memory check · same position as before/);
  await s.p.tap('.cs-lead [data-act="recall"]');
  await s.p.waitForSelector(".cs-panel .cs-choices button");
  assert.match(await s.p.$eval(".cs-top strong", (t) => t.textContent), /^Memory check · \d+ \/ \d+/);
  const wrong = await s.p.$$eval(".cs-panel .cs-choices button", (b) => b.findIndex((x) => x.textContent !== "Enter the pawn’s square"));
  await s.p.tap(".cs-panel .cs-choices button:nth-child(" + (wrong + 1) + ")");
  await until(() => posted.some((r) => r.id === "race" && r.mode === "recall" && r.pending));
  assert.equal(posted.at(-1).steps[0].first, "wrong");
  await s.p.tap(".cs-top button");
  await s.p.waitForSelector(".cs-lead");
  assert.notEqual((await lead(s.p)).act, "recall", "an interrupted recall is not offered again at once");
  // A day after that contact, the recall comes back and is played to the end with the plan found
  // and the moves shown: it is saved as a recall of the same position and is not graded as remembered.
  const s2 = await open(setCtx, 375, 52 * H);
  assert.equal((await lead(s2.p)).act, "recall");
  await s2.p.tap('.cs-lead [data-act="recall"]');
  await s2.p.waitForSelector(".cs-panel .cs-choices button");
  const right = await s2.p.$$eval(".cs-panel .cs-choices button", (b) => b.findIndex((x) => x.textContent === "Enter the pawn’s square"));
  await s2.p.tap(".cs-panel .cs-choices button:nth-child(" + (right + 1) + ")");
  for (let i = 0; i < 60; i++) {
    const tag = await s2.p.$eval(".cs-panel .cs-tag", (t) => t.textContent).catch(() => "");
    if (/^Memory check/.test(tag)) break;
    const clicked = await s2.p.evaluate(() => {
      const buttons = [...document.querySelectorAll(".cs-panel button")];
      const b = buttons.find((x) => x.textContent === "Show answer") ?? document.querySelector(".cs-panel .button-primary");
      b?.click();
      return !!b;
    });
    assert.ok(clicked, "a way forward through the set position");
    await new Promise((r) => setTimeout(r, 60));
  }
  assert.match(await s2.p.$eval(".cs-panel .cs-tag", (t) => t.textContent), /^Memory check · needed help/);
  await until(() => posted.some((r) => r.mode === "recall" && !r.pending));
  const done = posted.find((r) => r.mode === "recall" && !r.pending);
  assert.deepEqual({ id: done.id, of: done.of, plan: done.plan, move: done.move }, { id: "race", of: "race", plan: true, move: false });
  assert.equal(posted.some((r) => r.id === "race" && (r.mode === "test" || r.mode === "practice")), false);
  assert.deepEqual(s.errors, []);
  assert.deepEqual(s2.errors, []);
  await setCtx.close();
  console.log("set position recall ok");
} finally {
  await browser.close();
  server.close();
}
