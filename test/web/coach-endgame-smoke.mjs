// Endgame plan lessons from generated game positions, on a phone. Mock server, no account data.
// Rook on their second rank: a tempting wrong answer with the passed pawn's reply played out, the
// right answer, then a second game where the rank is worth it and the move is played and checked.
import { coachResult, extendsResult } from "../../src/domain/coach.ts";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import puppeteer from "puppeteer-core";
import { serveDrillWeb } from "../../src/web/serve.ts";

const fen = (f, moves) => '[SetUp "1"]\n[FEN "' + f + '"]\n\n' + moves + " *";
const rows = new Map();
const verified = [];
let phase = "rook";
const improve = [
  {
    gameId: "improve",
    provider: "chesscom",
    pgnHash: "abcde2",
    color: "white",
    opponent: "Test",
    timeClass: "blitz",
    rated: true,
    result: "draw",
    pgn: fen("8/8/4k3/1p6/1P6/8/8/6K1 w - - 0 1", "1. Kf2 Kd5"),
  },
];
const server = createServer(async (req, res) => {
  const path = new URL(req.url, "http://localhost").pathname;
  if (await serveDrillWeb(path, res)) return;
  const json = (data) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(data));
  };
  if (path === "/api/local-session") return json({ player: "test", token: "test" });
  if (path.endsWith("/games") && phase === "improve") return json({ games: improve });
  if (path.endsWith("/games"))
    return json({
      games: [
        {
          gameId: "hold",
          provider: "chesscom",
          pgnHash: "abcde3",
          color: "white",
          opponent: "Test",
          timeClass: "blitz",
          rated: true,
          result: "draw",
          pgn: fen("8/8/6k1/8/p7/8/5PPP/1R4K1 w - - 0 1", "1. Rb7 a3"),
        },
        {
          gameId: "go",
          provider: "chesscom",
          pgnHash: "abcde4",
          color: "white",
          opponent: "Other",
          timeClass: "rapid",
          rated: true,
          result: "win",
          pgn: fen("6k1/p7/8/8/8/8/P4PPP/1R4K1 w - - 0 1", "1. Rb7 a5"),
        },
      ],
    });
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
      const prior = rows.get(r.id);
      if (!prior || extendsResult(prior, r)) rows.set(r.id, r);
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
  p.setDefaultTimeout(6000);
  await p.setViewport({ width: 375, height: 667, hasTouch: true, isMobile: true });
  await p.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
  await p.goto("http://127.0.0.1:" + server.address().port + "/drills?mode=coach");
  await p.waitForSelector(".cs-lead [data-act=test]");
  const lead = await p.$eval(".cs-lead", (e) => e.innerText);
  assert.match(lead, /Rook on their second rank/);
  const tap = async (sel) => {
    await p.waitForSelector(sel);
    await p.tap(sel);
  };
  const play = async (from, to) => {
    for (const square of [from, to]) await tap('.an-key[data-square="' + square + '"]');
  };
  const text = () => p.$eval(".cs-panel", (e) => e.innerText);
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
        height: innerHeight,
        narrow: buttons.filter((b) => b.width < 44 || b.height < 32).length,
      };
    });
    assert.ok(g.width >= 300, label + ": board " + g.width);
    assert.equal(g.wide, false, label + ": horizontal scroll");
    assert.ok(g.inView, label + ": board out of view");
    assert.equal(g.narrow, 0, label + ": small buttons");
    if (shots) await p.screenshot({ path: shots + "/" + String(++shot).padStart(2, "0") + "-" + label + ".png", fullPage: true });
  };

  // 1. The rook covers the path of their passed pawn. The tempting "yes" is wrong.
  await tap(".cs-lead [data-act=test]");
  await until("Is it worth it here?");
  assert.match(await text(), /Your rook can go to b7, on their second rank/);
  await geometry("hold-question");
  await press("Yes: a loose pawn");
  await until("There is no target on that rank");
  assert.match(await text(), /First try saved as missed/);
  await press("Play Black");
  await until("Move your passed pawn");
  await geometry("hold-branch");
  await play("a4", "a3");
  await until("nothing of theirs covers its path");
  await press("Back to the question");
  await until("Is it worth it here?");
  await press("No: it’s needed");
  await until("covers a1");
  assert.match(await text(), /Found on try 2/);
  assert.match(await text(), /the pawn can step forward without being won/);
  assert.doesNotMatch(await text(), /\bbest\b|blunder/i);
  await geometry("hold-answer");

  // 2. Another game: a loose pawn and their king on the back rank make the rank worth it.
  await press("Try another game");
  await until("Is it worth it here?");
  await press("Yes: it shuts");
  await until("to none after Rb7");
  assert.match(await text(), /Correct/);
  await press("Continue as White");
  await until("where it has a job");
  await geometry("go-move");
  await play("b1", "b7");
  await until("hits the loose pawn");
  await until("Stockfish found no clear");
  const go = await text();
  assert.match(go, /Rb7 hits the loose pawn on a7 and keeps the king on g8 off the next rank/);
  assert.match(go, /You played it in the game/);
  await geometry("go-checked");
  // Once before the find is praised in their history, once when it is played on the board.
  assert.deepEqual(verified, ["b1b7", "b1b7"]);

  const saved = [...rows.values()];
  assert.equal(saved.length, 2);
  // These first questions are plan choices: saved as plans, never as moves.
  assert.deepEqual(saved.map((r) => r.move), [false, false]);
  assert.deepEqual(saved.map((r) => r.plan).sort(), [false, true]);
  assert.deepEqual(saved.map((r) => [r.mode, r.steps[0].kind, r.steps[0].first]).sort(), [
    ["test", "choice", "right"],
    ["test", "choice", "wrong"],
  ]);

  // 3. "Do I just keep reacting?" Nothing is attacked and the pawns are blocked: walk the king.
  phase = "improve";
  rows.clear();
  await p.goto("http://127.0.0.1:" + server.address().port + "/drills?mode=coach");
  await p.waitForSelector(".cs-lead [data-act=test]");
  assert.match(await p.$eval(".cs-lead", (e) => e.innerText), /Threat, push or improve\?/);
  await tap(".cs-lead [data-act=test]");
  await until("what does this position ask for?");
  await geometry("improve-question");
  await press("Show why");
  await until("That free move goes to the king");
  await geometry("reveal-answer");
  await press("Continue as White");
  await until("Walk your king toward the pawns");
  rows.clear();
  await p.evaluate(() => localStorage.clear());
  await p.reload();
  await p.waitForSelector(".cs-lead [data-act=test]");
  await tap(".cs-lead [data-act=test]");
  await until("what does this position ask for?");
  await press("Push a pawn anyway");
  await until("Every one of your pawns is blocked");
  await press("No immediate loss");
  await until("That free move goes to the king");
  await press("Continue as White");
  await until("Walk your king toward the pawns");
  await play("g1", "g2");
  await until("doesn’t bring the king closer");
  await geometry("improve-miss");
  await play("g1", "f2");
  await until("their pawn on b5");
  await until("Stockfish found no clear");
  assert.match(await text(), /Found on try 2 · Kf2/);
  assert.match(await text(), /You played it in the game/);
  await geometry("improve-checked");
  assert.deepEqual([...rows.values()].map((r) => r.move), [false]);
  assert.deepEqual(errors, []);
  console.log("endgame smoke ok");
} finally {
  await browser.close();
  server.close();
}
