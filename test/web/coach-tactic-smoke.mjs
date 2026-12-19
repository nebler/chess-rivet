// Generated tactic lessons played on a phone. Mock server and made-up games, no account data.
// 1. A missed forking check: the game move is explained, the check is found, Black's reply is a
//    labelled possible line, and the follow-up capture is engine-checked.
// 2. A piece moved into attack: name the attacker, take it as Black, then find a safe move. The
//    game move is a playable line where the reader takes as Black.
import { coachResult, extendsResult } from "../../src/domain/coach.ts";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import puppeteer from "puppeteer-core";
import { serveDrillWeb } from "../../src/web/serve.ts";

const fromFen = (f, moves) => '[SetUp "1"]\n[FEN "' + f + '"]\n\n' + moves + " *";
const games = {
  fork: {
    gameId: "fork",
    provider: "chesscom",
    pgnHash: "abcde0",
    color: "white",
    opponent: "Test",
    timeClass: "blitz",
    rated: true,
    result: "loss",
    pgn: fromFen("r3k2r/ppp2ppp/8/3N4/8/8/PPP2PPP/R3K2R w KQkq - 0 15", "15. Kd2 a6"),
  },
  loose: {
    gameId: "loose",
    provider: "chesscom",
    pgnHash: "abcde1",
    color: "white",
    opponent: "Test",
    timeClass: "blitz",
    rated: true,
    result: "loss",
    pgn: "1. e4 e5 2. Nf3 Nc6 3. Ba6 bxa6 *",
  },
};
let phase = "fork";
const rows = new Map();
let offline = false;
const verified = [];
const server = createServer(async (req, res) => {
  const path = new URL(req.url, "http://localhost").pathname;
  if (await serveDrillWeb(path, res)) return;
  const json = (data) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(data));
  };
  if (path === "/api/local-session") return json({ player: "test", token: "test" });
  if (path.endsWith("/games")) return json({ games: [games[phase]] });
  if (path.endsWith("/coach/verify")) {
    let body = "";
    for await (const chunk of req) body += chunk;
    const { claims } = JSON.parse(body);
    verified.push(...claims.map((c) => c.played));
    return json({ checks: claims.map(() => ({ holds: true, reason: "sound" })) });
  }
  if (path.endsWith("/coach")) {
    if (req.method === "POST") {
      let s = "";
      for await (const chunk of req) s += chunk;
      const r = coachResult(JSON.parse(s));
      assert.ok(r, "Coach POST passes the production validator");
      if (offline) return res.writeHead(503).end();
      const key = r.id + ":" + r.mode;
      const prior = rows.get(key);
      if (!prior || extendsResult(prior, r)) rows.set(key, r);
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
  p.setDefaultTimeout(8000);
  await p.setViewport({ width: 375, height: 667, hasTouch: true, isMobile: true });
  await p.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
  const base = "http://127.0.0.1:" + server.address().port + "/drills?mode=coach";
  const tap = async (sel) => {
    await p.waitForSelector(sel);
    await p.tap(sel);
  };
  const square = (sq) => tap('.an-key[data-square="' + sq + '"]');
  const play = async (from, to) => {
    await square(from);
    await square(to);
  };
  const text = () => p.$eval(".cs-panel", (e) => e.innerText);
  const meta = () => p.$eval(".cs-meta", (e) => e.textContent);
  const until = (needle) =>
    p.waitForFunction((n) => document.querySelector(".cs-panel")?.innerText.includes(n), {}, needle);
  const press = async (label) => {
    const b = await p.evaluateHandle(
      (label) => [...document.querySelectorAll(".cs-panel button")].find((b) => b.textContent.startsWith(label)),
      label,
    );
    assert.ok(b.asElement(), "no button " + label + " in: " + (await text()));
    await b.asElement().tap();
  };
  const marks = () =>
    p.evaluate(() => ({
      arrows: document.querySelectorAll(".cs-play .an-arrow, .cs-play .an-knight-arrow").length,
      threats: document.querySelectorAll(".cs-play .t-threat").length,
    }));
  let shot = 0;
  const geometry = async (label) => {
    const g = await p.evaluate(() => {
      const board = document.querySelector(".cs-play .an-stage").getBoundingClientRect();
      const buttons = [...document.querySelectorAll(".cs-panel button")]
        .filter((b) => !b.hidden && b.offsetParent)
        .map((b) => b.getBoundingClientRect());
      return {
        width: board.width,
        inView: board.top >= -1 && board.bottom <= innerHeight + 1,
        wide: document.documentElement.scrollWidth > innerWidth,
        narrow: buttons.filter((b) => b.width < 44 || b.height < 32).length,
      };
    });
    assert.ok(g.width >= 300, label + ": board " + g.width);
    assert.equal(g.wide, false, label + ": horizontal scroll");
    assert.ok(g.inView, label + ": board out of view");
    assert.equal(g.narrow, 0, label + ": small buttons");
    if (shots) await p.screenshot({ path: shots + "/" + String(++shot).padStart(2, "0") + "-" + label + ".png", fullPage: true });
  };

  // 1. Forking check, missed in the game.
  await p.goto(base);
  await p.waitForSelector(".cs-lead [data-act=test]");
  assert.match(await p.$eval(".cs-lead", (e) => e.innerText), /Find a double attack/);
  await tap(".cs-lead [data-act=test]");
  await until("Look at your checks first");
  assert.match(await meta(), /Play as White · your game/);
  await geometry("fork-question");
  await play("e1", "d2");
  await until("It was your move in the game");
  assert.match(await text(), /keeps your material but wins nothing/);
  assert.match(await text(), /First try saved as missed/);
  assert.doesNotMatch(await text(), /Nxc7/);
  await play("d5", "c7");
  await until("checks the king on e8 and attacks the rook on a8");
  assert.match(await text(), /Found on try 2 · Nxc7\+/);
  assert.ok((await marks()).arrows >= 2, "the check and the attack are drawn");
  await geometry("fork-found");
  await press("See Black’s reply");
  await until("Now win the material");
  const reply = await text();
  assert.match(reply, /Suppose Black answers K/);
  assert.match(reply, /not from your game/);
  assert.match(await meta(), /possible line/);
  await geometry("fork-reply");
  await play("c7", "a8");
  await until("takes the rook");
  await until("Stockfish found no clear");
  assert.match(await text(), /Possible line · not from your game/);
  assert.doesNotMatch(await text(), /\bbest\b|blunder/i);
  await geometry("fork-collect");
  // The history check verifies the game move; the practice answer is checked on its own.
  assert.ok(verified.includes("c7a8"), "the follow-up capture is engine-checked: " + verified);
  assert.deepEqual([...rows.values()].map((r) => r.move), [false]);

  // Recognizing the fork is only half of the recall. Credit requires collecting the rook too.
  const baseline = [...rows.values()][0];
  baseline.at -= 2 * 86400000;
  baseline.startedAt -= 2 * 86400000;
  await p.evaluate(() => localStorage.clear());
  await p.reload();
  await tap(".cs-lead [data-act=recall]");
  await until("Look at your checks first");
  const post = () => p.waitForResponse((response) =>
    response.url().endsWith("/coach") && response.request().method() === "POST" && response.ok());
  const partial = post();
  await play("d5", "c7");
  await partial;
  assert.equal(rows.get(baseline.id + ":recall").pending, true);
  await press("See Black’s reply");
  await until("Now win the material");
  const complete = post();
  await play("c7", "a8");
  await complete;
  const recalled = rows.get(baseline.id + ":recall");
  assert.equal(recalled.pending, undefined);
  assert.deepEqual(recalled.steps.map((s) => s.first), ["right", "right"]);
  assert.equal(baseline.steps[0].first, "wrong");

  // 2. A bishop moved into a pawn's attack.
  phase = "loose";
  rows.clear();
  await p.evaluate(() => localStorage.clear());
  await p.goto(base);
  await p.waitForSelector(".cs-lead [data-act=test]");
  assert.match(await p.$eval(".cs-lead", (e) => e.innerText), /Check the landing square/);
  await tap(".cs-lead [data-act=test]");
  await until("could take on a6");
  await geometry("loose-question");
  offline = true;
  await square("c6");
  await until("Not that square");
  await square("b7");
  await until("The pawn on b7 reaches a6");
  assert.match(await text(), /Found on try 2/);
  assert.ok((await marks()).threats >= 1, "the attack on a6 is drawn as a threat");
  await press("Continue as Black");
  await until("Play as Black. What does Ba6 allow?");
  assert.match(await meta(), /Black · your game · White at bottom/);
  await geometry("loose-take");
  await play("b7", "a6");
  await until("Black played it in the game");
  assert.match(await text(), /Nothing of White’s can take back on a6/);
  await press("Retry your move");
  await until("Back to your move");
  await play("f1", "a6");
  await until("It was your move in the game");
  assert.match(await text(), /leaves White’s bishop on a6 to be won/);
  await press("Play Black");
  await until("What can you win now?");
  await geometry("loose-branch");
  await play("b7", "a6");
  await until("comes out 3 points ahead");
  await press("Back to the question");
  await until("Back to your move");
  await play("f1", "c4");
  await until("keeps every piece safe");
  await until("Stockfish found no clear");
  assert.match(await text(), /Found on try 2 · Bc4/);
  await geometry("loose-safe");
  assert.ok(verified.includes("f1c4"), "the safe move is engine-checked: " + verified);
  assert.equal(rows.size, 0);
  offline = false;
  const restored = p.waitForResponse((response) =>
    response.url().endsWith("/coach") && response.request().method() === "POST" && response.ok());
  await p.reload();
  await restored;
  // Simulate a fresh browser with only server-side progress.
  await p.evaluate(() => localStorage.clear());
  await p.reload();
  await p.waitForFunction(() => document.querySelector(".cs-personal-count")?.textContent.includes("1/1 later decisions"), {timeout: 5000});
  assert.match(await p.$eval(".cs-personal-count", (e) => e.innerText), /0\/1 first tries without help/);
  assert.deepEqual([...rows.values()][0].steps.map((s) => [s.kind, s.side, s.first]), [
    ["square", "own", "wrong"], ["move", "other", "right"]
  ]);
  assert.deepEqual(errors, []);
  console.log("tactic smoke ok");
} finally {
  await browser.close();
  server.close();
}
