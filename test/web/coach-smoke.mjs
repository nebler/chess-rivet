import assert from "node:assert/strict";
import { createServer } from "node:http";
import puppeteer from "puppeteer-core";
import { Chess } from "chess.js";
import { serveDrillWeb } from "../../src/web/serve.ts";
import { course } from "../../src/web/coach/course.ts";
import { goals } from "../../src/web/coach/goals.ts";
const rows = new Map();
let down = false;
const until = async (test) => {
  for (let i = 0; i < 100 && !test(); i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(test(), "timed out: " + test);
};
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
          gameId: "one",
          provider: "chesscom",
          pgnHash: "a",
          color: "black",
          opponent: "Test",
          timeClass: "blitz",
          rated: true,
          result: "win",
          pgn: "1. f3 e5 2. g4 Nc6 3. a3 Qh4#",
        },
        {
          gameId: "another",
          provider: "chesscom",
          pgnHash: "b",
          color: "black",
          opponent: "Other",
          timeClass: "rapid",
          rated: true,
          result: "win",
          pgn: "1. f4 e6 2. g4 Qh4#",
        },
      ],
    });
  if (path.endsWith("/coach")) {
    if (req.method === "POST") {
      if (down) return res.writeHead(503).end();
      let s = "";
      for await (const chunk of req) s += chunk;
      const r = JSON.parse(s);
      if (!rows.has(r.id)) rows.set(r.id + "-first", r);
      rows.set(r.id, r);
    }
    return json([...rows.values()]);
  }
  res.writeHead(404).end();
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const browser = await puppeteer.launch({ channel: "chrome", headless: true });
try {
  for (const width of [375, 390, 1280]) {
    const ctx = await browser.createBrowserContext();
    const p = await ctx.newPage(),
      errors = [];
    rows.clear();
    p.on("pageerror", (e) => errors.push(e.message));
    p.setDefaultTimeout(4000);
    await p.setViewport({
      width,
      height: width === 375 ? 667 : 844,
      hasTouch: true,
      isMobile: width < 500,
    });
    await p.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
    await p.goto("http://127.0.0.1:" + server.address().port + "/drills?mode=coach");
    // The games are read: the lead is a position, not the loading state.
    const ready = () => p.waitForSelector(".cs-lead:not(:has(.is-busy))");
    await ready();
    const tap = async (sel) => {
      await p.waitForSelector(sel);
      // Advanced guides are folded away under "More guides".
      if (await p.$eval(sel, node => !!node.closest(".cs-later:not([open])"))) await p.tap(".cs-later > summary");
      await p.tap(sel);
    };
    const next = () => tap(".cs-panel .button-primary");
    const play = async (m) => {
      for (const square of [m.from, m.to]) await tap('.an-key[data-square="' + square + '"]');
    };
    /** A set position in its goal track. */
    const position = (id) => {
      const goal = goals.find((g) => g.topic === course.find((l) => l.id === id).topic);
      const place = course.filter((l) => l.topic === goal.topic).findIndex((l) => l.id === id) + 1;
      return '.cs-goal[data-goal="' + goal.id + '"] .cs-pip:nth-of-type(' + place + ")";
    };
    const rook = () => tap('[data-guide="rook-lift"]');
    const more = () => tap(".cs-panel .cs-tools:not([open]) > summary");
    // Lesson screens on phones: a board of at least 300px that never moves between steps, and
    // the step's next action visible without scrolling.
    let anchor = null;
    const geometry = async (label, { action = true, same = true } = {}) => {
      if (width > 500) return;
      const g = await p.evaluate(() => {
        const board = document.querySelector(".cs-play .an-stage").getBoundingClientRect();
        const bar = document.querySelector(".cs-panel .cs-actions, .cs-panel .cs-choices");
        const bounds = bar?.getBoundingClientRect();
        const buttons = Array.from(bar?.querySelectorAll("button") ?? []).map((b) =>
          b.getBoundingClientRect(),
        );
        const covered = [...document.querySelector(".cs-panel").children].some(
          (e) =>
            e.tagName === "P" &&
            e.compareDocumentPosition(bar) & Node.DOCUMENT_POSITION_FOLLOWING &&
            e.getBoundingClientRect().bottom > bounds.top + 1,
        );
        return {
          board: [Math.round(board.left), Math.round(board.top), Math.round(board.width)],
          action: buttons.length && Math.max(...buttons.map((b) => b.bottom)),
          covered,
          inView:
            board.top >= -1 &&
            board.bottom <= innerHeight + 1 &&
            board.left >= -1 &&
            board.right <= innerWidth + 1,
          height: innerHeight,
          wide: document.documentElement.scrollWidth > innerWidth,
        };
      });
      assert.ok(g.board[2] >= 300, label + ": board " + g.board[2] + "px");
      assert.equal(g.wide, false, label + ": horizontal scroll");
      assert.ok(g.inView, label + ": board outside screen");
      assert.ok(!g.covered, label + ": controls cover teaching text");
      if (action) assert.ok(g.action && g.action <= g.height + 1, label + ": next action below the fold");
      if (same && anchor) assert.deepEqual(g.board, anchor, label + ": board moved");
      anchor = g.board;
    };
    // The home leads with one board and one action; studies sit under the theme columns.
    await p.waitForSelector(".cs-lead .an-stage");
    assert.ok((await p.$eval(".cs-lead .an-stage", (b) => b.getBoundingClientRect().width)) >= 160);
    assert.equal((await p.$$(".cs-lead .button-primary")).length, 1);
    const text = () => p.$eval(".cs-panel", (el) => el.innerText);
    const assertPiece = async (piece, square, blackBottom = false) => {
      const found = await p.$$eval(
        ".cs-play .an-piece",
        (nodes, piece, square, blackBottom) => {
          const board = document.querySelector(".cs-play .an-stage").getBoundingClientRect();
          return nodes.some((n) => {
            const rect = n.getBoundingClientRect();
            const file = Math.floor(((rect.left + rect.width / 2 - board.left) * 8) / board.width);
            const rank = Math.floor(((rect.top + rect.height / 2 - board.top) * 8) / board.height);
            return (
              n.src.endsWith("/" + piece + ".svg") &&
              (blackBottom ? 7 - file : file) === "abcdefgh".indexOf(square[0]) &&
              (blackBottom ? 7 - rank : rank) === 8 - Number(square[1])
            );
          });
        },
        piece,
        square,
        blackBottom,
      );
      assert.ok(found, piece + " should be on " + square);
    };
    const shoot = async (name) => {
      if (process.env.COACH_SHOTS && width < 500)
        await p.screenshot({ path: process.env.COACH_SHOTS + "/" + width + "-" + name + ".png" });
    };
    const choiceByLabel = async (label) => {
      const n = await p.$$eval(
        ".cs-panel .cs-choices button",
        (buttons, text) => buttons.findIndex((b) => b.textContent === text),
        label,
      );
      assert.ok(n >= 0, label);
      return ".cs-panel .cs-choices button:nth-child(" + (n + 1) + ")";
    };
    const hintButton = ".cs-panel .cs-actions button:first-child";
    const revealButton = ".cs-panel .cs-actions button:last-child";
    // The London lesson is a run of decisions: no question shows its answer first, a wrong
    // answer stays open, and the explanation continues to the next position instead of
    // replaying the frame it replaced.
    await rook();
    anchor = null;
    await geometry("guide intro");
    await next();
    await geometry("example question");
    assert.match(await text(), /Play as White: recapture/);
    assert.equal(await p.$(".cs-panel .button-primary"), null);
    await play({ from: "f2", to: "g3" });
    assert.match(await text(), /clears the f-file/);
    assert.equal(await p.$(".cs-panel .button-primary"), null);
    await shoot("1-wrong");
    await geometry("example wrong");
    await tap(hintButton);
    assert.match(await text(), /rook at the bottom/);
    await shoot("2-hint");
    await play({ from: "h2", to: "g3" });
    assert.match(await text(), /Found on try 2[\s\S]*sees all the way/);
    await geometry("example proof");
    await shoot("3-proof");
    await next();
    assert.match(await text(), /attack h6 a second time/);
    await play({ from: "g4", to: "g5" });
    assert.match(await p.$eval(".cs-panel h3", (h) => h.innerText), /^Correct/);
    await geometry("example proof 2");
    await next();
    assert.match(await text(), /answered with …g6/);
    await geometry("example frame");
    await next();
    // The game decision: two captures, one keeps both pieces working.
    assert.match(await text(), /Two white pieces can take on h6/);
    await geometry("guide capture question");
    await play({ from: "g5", to: "h6" });
    assert.match(await text(), /blocks the rook on h1/);
    // The note offers Black's reply but doesn't name it until the reader plays it.
    assert.doesNotMatch(await text(), /b4/);
    await geometry("branch offer");
    await shoot("1a-branch-offer");
    await p.focus(".cs-panel .cs-branch");
    await p.keyboard.press("Enter");
    const branchFocus = async () => {
      assert.ok(await p.$(".cs-play .an-key:focus"));
      assert.match(await p.$eval(".cs-play .an-key", e => e.parentElement.getAttribute("aria-label")), /Play as Black.*Arrow keys/);
    };
    await branchFocus();
    assert.match(await p.$eval(".cs-meta", (e) => e.textContent), /Play as Black/);
    await assertPiece("wP", "h6");
    await geometry("branch ask");
    await shoot("1b-branch-ask");
    const branchMove = async (from, to) => {
      if (width !== 375) return play({ from, to });
      for (const square of [from, to]) {
        const current = await p.$eval(".an-key:focus", b => b.dataset.square);
        const dx = square.charCodeAt(0) - current.charCodeAt(0);
        const dy = Number(square[1]) - Number(current[1]);
        for (let i = 0; i < Math.abs(dx); i++) await p.keyboard.press(dx > 0 ? "ArrowRight" : "ArrowLeft");
        for (let i = 0; i < Math.abs(dy); i++) await p.keyboard.press(dy > 0 ? "ArrowUp" : "ArrowDown");
        assert.equal(await p.$eval(".an-key:focus", b => b.dataset.square), square);
        await p.keyboard.press("Enter");
      }
    };
    await branchMove("a6", "a5");
    assert.match(await text(), /a5 is legal. Try the idea/);
    await branchFocus();
    await branchMove("b5", "b4");
    assert.match(await text(), /Found it[\s\S]*hits c3/);
    await assertPiece("bP", "b4");
    assert.ok((await p.$$(".cs-play .an-ring")).length >= 1);
    await geometry("branch found");
    await shoot("1c-branch-found");
    // Back to the same unanswered question: the miss stays the first response, no hint used.
    if (width === 375) {
      await p.keyboard.press("Enter");
      assert.ok(await p.$(".cs-branch:focus"));
    } else await next();
    assert.match(await text(), /Two white pieces can take on h6/);
    assert.match(await text(), /blocks the rook on h1/);
    assert.match(await p.$eval(".cs-meta", (e) => e.textContent), /Play as White/);
    assert.equal(await p.$eval(hintButton, (b) => b.textContent), "Hint");
    await assertPiece("wP", "g5");
    assert.match(await p.$eval(".cs-play .an-key", e => e.parentElement.getAttribute("aria-label")), /Play as White.*Arrow keys/);
    await geometry("branch return");
    await play({ from: "h1", to: "h6" });
    assert.match(await text(), /Found on try 2/);
    await geometry("capture proof");
    // An optional defence, labelled as not forced, played as White and returned from.
    await tap(".cs-panel .cs-tools:not([open]) > summary");
    await tap(".cs-panel .cs-tools button");
    assert.match(await text(), /not forced/);
    await play({ from: "e3", to: "d4" });
    assert.match(await text(), /Found it[\s\S]*guide follows …Kg7 instead/);
    await geometry("optional defence");
    await shoot("1d-optional-defence");
    await tap(".cs-whatif .cs-actions button:first-child");
    await play({ from: "c3", to: "d4" });
    assert.match(await text(), /Found it[\s\S]*guide follows …Kg7 instead/);
    await next();
    assert.match(await text(), /Found on try 2/);
    await next();
    assert.match(await text(), /stops the king from taking/);
    await tap('.an-pick[data-square="g5"]');
    assert.match(await text(), /A king can never/);
    await geometry("guard proof");
    await next();
    assert.match(await text(), /How can your queen protect it/);
    await play({ from: "e2", to: "h5" });
    assert.match(await text(), /which black pawn sees h5/);
    await geometry("queen wrong");
    await tap(".cs-panel .cs-branch");
    await tap(".cs-panel .button-primary");
    assert.match(await text(), /gxh5 wins White’s queen/);
    await assertPiece("bP", "h5");
    await next();
    await play({ from: "e2", to: "h2" });
    assert.match(await text(), /Found on try 2/);
    await geometry("queen proof");
    await next();
    assert.match(await p.$eval(".cs-meta", (e) => e.textContent), /Play as Black/);
    assert.match(await text(), /Play as Black/);
    await geometry("guide black question");
    await shoot("4-black-question");
    await play({ from: "g7", to: "g8" });
    assert.match(await text(), /Rh8\+ Kg7 Qh6/);
    await geometry("black wrong");
    await play({ from: "f8", to: "h8" });
    assert.match(await text(), /Found on try 2[\s\S]*take on a guarded square/);
    await geometry("black proof");
    await next();
    await geometry("guide plan");
    await shoot("5-plan");
    const early = await choiceByLabel("Trade rooks on h8 now");
    await tap(early);
    assert.match(await text(), /hands the h-file/);
    assert.equal(await p.$eval(early, (b) => b.disabled), true);
    await shoot("6-plan-wrong");
    await geometry("guide plan wrong");
    await tap(await choiceByLabel("Trade rooks on d8 first"));
    assert.match(await text(), /Found on try 2[\s\S]*becomes Black’s last rook/);
    await geometry("guide plan right");
    await next();
    assert.match(await text(), /Black must take back/);
    await geometry("trade frame");
    await next();
    assert.match(await text(), /threatens mate in one/);
    await play({ from: "c3", to: "c4" });
    assert.match(await text(), /mate in one/);
    assert.doesNotMatch(await text(), /Qd1/);
    await geometry("mate wrong");
    await tap(".cs-panel .cs-branch");
    await play({ from: "d8", to: "d1" });
    assert.match(await text(), /Checkmate[\s\S]*Qd1 is mate/);
    await shoot("7a-mate-branch");
    await geometry("mate branch");
    await next();
    assert.match(await text(), /mate in one/);
    await assertPiece("wP", "c3");
    await play({ from: "f1", to: "e2" });
    assert.match(await text(), /Be2 works too/);
    await assertPiece("wB", "e2");
    await assertPiece("wP", "b2");
    assert.match(await text(), /See b3 instead/);
    await shoot("7-alternative");
    await geometry("alternative proof");
    await next();
    // The lesson continues with b3 even though Be2 was accepted.
    assert.match(await p.$eval(".cs-meta", (el) => el.innerText), /b3/);
    await geometry("b3 frame");
    await next();
    assert.match(await text(), /take back with check/);
    await play({ from: "h2", to: "h6" });
    assert.match(await text(), /Qxh6\+ is safe too/);
    await assertPiece("wQ", "h6");
    await assertPiece("wP", "g5");
    await geometry("recapture proof");
    await next();
    assert.match(await text(), /What the exchange bought/);
    await geometry("guide summary");
    await more();
    await tap('.cs-panel [aria-label^="Emphasize"]');
    assert.ok(await p.$(".an-muted"));
    await tap(".cs-guide-head .cs-back");
    // Second visit, through the recorded game: an explicit reveal plays the lesson move on the board.
    await rook();
    await tap(".cs-panel .cs-actions button:first-child");
    assert.equal(await p.$eval(".cs-routes", (r) => r.hidden), true);
    for (let i = 0; i < 4; i++) await next();
    assert.match(await text(), /giving check/);
    await next();
    await geometry("guide route");
    assert.match(await text(), /Two white pieces can take on h6/);
    await tap(revealButton);
    assert.match(await text(), /Here’s the connection[\s\S]*stays behind to guard/);
    await geometry("guide reveal");
    await shoot("8-reveal");
    await next();
    await geometry("guide prompt");
    await tap(hintButton);
    assert.match(await text(), /diagonal step/);
    await tap('.an-pick[data-square="e5"]');
    assert.match(await text(), /guards d6 and f6/);
    await tap('.an-pick[data-square="g5"]');
    assert.match(await text(), /Found on try 2[\s\S]*A king can never/);
    await geometry("guard retry proof");
    await tap(".cs-guide-head .cs-back");
    for (const option of ["last", "first"]) {
      await rook();
      await more();
      await tap(".cs-panel .cs-tools button:last-child");
      assert.equal((await p.$$(".cs-guide .an-ring")).length, 2);
      await tap(".cs-panel > button:last-child");
      assert.match(await p.$eval(".cs-meta", (el) => el.innerText), /Guide/);
      await tap(".cs-panel .cs-actions button");
      await tap(".cs-panel .cs-choices button:" + option + "-child");
      await next();
      await next();
      assert.match(await p.$eval(".cs-panel", (el) => el.innerText), /king takes the rook/);
      await tap(".cs-guide-head .cs-back");
      assert.match(await p.$eval(".cs-lessons", (el) => el.innerText), /0 of 1 first choices/);
    }
    await tap(".cs-recap summary");
    assert.match(await p.$eval(".cs-recap", (el) => el.innerText), /trace its path/);
    await p.evaluate(() => {
      const k = "sense:coach:v1:test:contrast";
      const r = JSON.parse(localStorage.getItem(k));
      r[0][1].at -= 86400001;
      localStorage.setItem(k, JSON.stringify(r));
    });
    await p.reload();
    await tap(".cs-lessons > .button-primary");
    await tap(".cs-panel .cs-choices button:first-child");
    await tap(".cs-guide-head .cs-back");
    assert.match(await p.$eval(".cs-lessons", (el) => el.textContent), /Memory check · Correct/);
    assert.match(await p.$eval(".cs-lessons", (el) => el.innerText), /0 of 1 first choices/);
    assert.equal(await p.$(".cs-recap"), null);
    await tap('[data-guide="pause"]');
    await next();
    await next();
    await next();
    await tap('.an-pick[data-square="e4"]');
    assert.match(await p.$eval(".cs-panel", (el) => el.innerText), /one step/);
    // A wrong tap keeps the question open: no explanation, the board still takes answers.
    assert.equal(await p.$(".cs-panel .button-primary"), null);
    assert.ok(await p.$('.an-pick[data-square="c6"]'));
    await tap('.an-pick[data-square="c6"]');
    assert.match(await p.$eval(".cs-panel h3", (el) => el.innerText), /Found on try 2/);
    await next();
    assert.equal((await p.$$(".cs-guide .an-knight-arrow")).length, 2);
    await more();
    await tap(".cs-guide .cs-tools > div > button:nth-last-child(2)");
    await play({ from: "c6", to: "e5" });
    assert.match(await p.$eval(".cs-guide .cs-panel", (el) => el.innerText), /Nxe5/);
    await tap(".cs-guide .cs-panel button");
    await tap(".cs-guide .cs-panel button:last-child");
    await tap(".cs-guide-head .cs-back");
    // Move prediction: a wrong king move is taken back, any of the three catching moves counts.
    await tap('[data-guide="race"]');
    await next();
    anchor = null;
    await geometry("guide move question");
    assert.match(await p.$eval(".cs-panel", (el) => el.innerText), /Play a first king step/);
    await play({ from: "g5", to: "g6" });
    assert.match(await p.$eval(".cs-panel", (el) => el.innerText), /one step short/);
    assert.equal(await p.$(".cs-panel .button-primary"), null);
    // The same what-if works in another guide: steer the king while the pawn races.
    await tap(".cs-panel .cs-branch");
    assert.match(await p.$eval(".cs-meta", (e) => e.textContent), /Play as Black/);
    assert.match(await text(), /5 steps.*3 pushes/);
    await play({ from: "g6", to: "f5" });
    assert.match(await text(), /4 steps.*2 pushes/);
    await play({ from: "f5", to: "e6" });
    assert.match(await text(), /3 steps.*1 push/);
    await play({ from: "e6", to: "d7" });
    assert.match(await text(), /two steps from b8/);
    await assertPiece("wQ", "b8", true);
    await assertPiece("bK", "d7", true);
    await geometry("race branch end");
    await shoot("9-race-branch");
    await next();
    assert.match(await text(), /one step short/);
    await assertPiece("bK", "g5", true);
    await play({ from: "g5", to: "f4" });
    const raced = await p.$eval(".cs-panel", (el) => el.innerText);
    assert.match(raced, /Found on try 2/);
    assert.match(raced, /Kf4 works too/);
    await next();
    assert.match(await p.$eval(".cs-meta", (el) => el.innerText), /Kf5/);
    await tap(".cs-guide-head .cs-back");
    // Choice with a reason: the wrong option explains itself and stays crossed out.
    await tap('[data-guide="push"]');
    await next();
    anchor = null;
    await geometry("guide choice question");
    assert.ok(
      await p.$$eval(".cs-panel .cs-choices button", (buttons) =>
        buttons.every((b) => {
          const r = b.getBoundingClientRect();
          return b.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
        }),
      ),
      "each plan is reachable without an overlay",
    );
    const wrongChoice = await choiceByLabel("The check wins the f6 pawn");
    await tap(wrongChoice);
    assert.match(await p.$eval(".cs-panel", (el) => el.innerText), /doesn’t touch f6/);
    assert.equal(await p.$eval(wrongChoice, (b) => b.disabled), true);
    await tap(await choiceByLabel("The king can’t step to h7"));
    assert.match(await p.$eval(".cs-panel", (el) => el.innerText), /Found on try 2[\s\S]*must go to f7/);
    await tap(".cs-guide-head .cs-back");
    await tap('[data-guide="entry"]');
    await next();
    for (let i = 0; i < 11; i++) await next();
    assert.match(await p.$eval(".cs-panel", (el) => el.innerText), /promotes with check/);
    await next();
    for (let i = 0; i < 9; i++) await next();
    assert.match(await p.$eval(".cs-panel", (el) => el.innerText), /created a runner/);
    await next();
    await tap(".cs-routes button:last-child");
    for (let i = 1; i <= 19; i++) {
      await next();
      if (i === 4 || i === 13) {
        await tap('.an-pick[data-square="' + (i === 4 ? "c5" : "h3") + '"]');
        await next();
      }
    }
    assert.match(await p.$eval(".cs-guide .cs-panel", (el) => el.innerText), /Now you have a queen/);
    await tap(".cs-guide-head .cs-back");
    await tap('[data-guide="back-rank"]');
    await more();
    await tap(".cs-panel .cs-tools button:last-child");
    await tap(".cs-panel .cs-choices button:first-child");
    await next();
    await next();
    await next();
    assert.match(await p.$eval(".cs-panel", (el) => el.innerText), /Checkmate · Rxe1#/);
    await tap(".cs-guide-head .cs-back");
    // Guided studies save only that the set position was taught. Nothing is scored.
    assert.ok(rows.size > 0);
    assert.ok([...rows.values()].every((r) => r.mode === "study" && !r.plan && !r.move && !r.steps));
    const studied = new Set([...rows.values()].map((r) => r.id));
    // "Next" follows the goals: pieces and mates before pawn breaks.
    const order = goals.flatMap((g) => course.filter((l) => l.topic === g.topic));
    await tap('.cs-goal[data-goal="' + goals[0].id + '"] .cs-track-open');
    for (const l of order) {
      console.log(width, l.id);
      await p.waitForSelector(".cs-choices");
      anchor = null;
      await geometry("lesson plan " + l.id);
      const ix = await p.$$eval(
        ".cs-choices button",
        (nodes, plan) => nodes.findIndex((n) => n.textContent === plan),
        l.plans[0][0],
      );
      await tap(".cs-choices button:nth-child(" + (ix + 1) + ")");
      await geometry("lesson feedback " + l.id);
      await next();
      const b = new Chess(l.fen);
      for (const [i, [san]] of l.line.entries()) {
        const m = b.move(san);
        if (!i || i === 2) await play(m);
        assert.ok((await p.$eval(".cs-panel h2", (h) => h.textContent)).startsWith(san));
        await geometry("lesson " + l.id + " " + san);
        await next();
      }
      await until(() => rows.get(l.id)?.mode === "test");
      assert.equal(await p.$eval(".cs-panel .cs-note", (e) => e.textContent), "", "a saved answer needs no words");
      assert.ok(rows.get(l.id).move && rows.get(l.id).plan && rows.get(l.id).finish !== false);
      // A position walked through in its guided study is saved as seen, not as an unseen test.
      assert.equal(rows.get(l.id).seen === true, studied.has(l.id), l.id + " seen");
      assert.equal(rows.get(l.id).mode, "test");
      assert.deepEqual(
        rows.get(l.id).steps.slice(0, 2).map((s) => [s.kind, s.first, s.hint]),
        [["choice", "right", false], ["move", "right", false]],
      );
      await geometry("lesson done " + l.id);
      if (["rook-lift", "pause", "push"].includes(l.id)) {
        await more();
        await tap(".cs-panel .cs-tools > div > button:first-child");
        await tap(".cs-panel .cs-row:last-child button:last-child");
        await tap(".cs-panel .cs-row:first-child button:last-child");
        assert.match(await p.$eval(".cs-meta", (e) => e.textContent), /Possible continuation/);
        await tap(".cs-panel .cs-row:last-child button:first-child");
      }
      await next();
    }
    await p.waitForSelector(".cs-stats");
    await p.evaluate(() => localStorage.clear());
    await p.reload();
    await p.waitForFunction(() => document.querySelectorAll(".cs-pip:not(.is-new)").length === 10);
    await ready();
    await tap(position("rook-lift"));
    await tap(".cs-choices button");
    await next();
    await play(new Chess(course[0].fen).move("gxh6"));
    assert.match(await p.$eval(".cs-panel", (e) => e.innerText), /blocks the rook/);
    await tap(".cs-panel .control");
    assert.match(await p.$eval(".cs-panel h2", (h) => h.textContent), /b4/);
    await next();
    await tap(".cs-panel .control");
    assert.ok(await p.$(".cs-position .an-ring"));
    await tap(".cs-panel .control");
    assert.ok(await p.$(".cs-position .an-arrow"));
    assert.match(await p.$eval(".cs-panel", (e) => e.innerText), /h1 → h6/);
    await tap(".cs-panel .control:last-child");
    await next();
    await next();
    await tap(".cs-panel .control:last-child");
    await next();
    await until(() => rows.get("rook-lift").mode === "practice" && rows.get("rook-lift").finish !== null);
    assert.equal(rows.get("rook-lift").hint, true);
    assert.equal(rows.get("rook-lift").move, false);
    await tap(".cs-top .cs-back");
    const unseen = course.length - studied.size;
    assert.match(await p.$eval(".cs-stats", (el) => el.innerText), new RegExp(unseen + " / " + unseen));
    assert.match(
      await p.$eval(".cs-record", (el) => el.innerText),
      new RegExp(studied.size + " tried after a guide, not scored"),
    );
    const start = async (id) => {
      await tap(position(id));
      await tap(".cs-choices button");
      await next();
    };
    await start("pause");
    await play({ from: "g4", to: "g5" });
    await tap(".cs-panel .control");
    assert.match(await p.$eval(".cs-panel h2", (e) => e.textContent), /exf4/);
    await next();
    await play({ from: "d4", to: "e5" });
    await next();
    await next();
    await play({ from: "f4", to: "g3" });
    assert.match(await p.$eval(".cs-panel h2", (e) => e.textContent), /Bg3/);
    await tap(".cs-top .cs-back");
    await start("race");
    await play({ from: "g5", to: "f5" });
    await next();
    await next();
    await play({ from: "f5", to: "e6" });
    assert.match(await p.$eval(".cs-panel h2", (e) => e.textContent), /Ke6/);
    await tap(".cs-top .cs-back");
    await tap('.cs-lead [data-act="walk"]');
    anchor = null;
    await geometry("spot walk");
    assert.match(await p.$eval(".cs-panel", (el) => el.innerText), /Qh4#/);
    await next();
    await geometry("spot line");
    assert.match(await p.$eval(".cs-meta", (el) => el.innerText), /Possible line/);
    await tap(".cs-personal-board .cs-panel > .control");
    assert.match(await p.$eval(".cs-meta", (el) => el.innerText), /Recorded game · Nc6/);
    await next();
    assert.match(await p.$eval(".cs-meta", (el) => el.innerText), /Possible line/);
    await next();
    assert.match(await p.$eval(".cs-meta", (el) => el.innerText), /Other/);
    await geometry("spot test", { same: false });
    assert.doesNotMatch(await p.$eval(".cs-panel", (el) => el.innerText), /Qh4#/);
    await p.focus(".cs-panel .cs-actions button:first-child");
    await p.keyboard.press("Enter");
    assert.equal(await p.evaluate(() => document.activeElement?.classList.contains("an-pick")), true);
    // A wrong first tap is saved as missed and the test stays open for a retry.
    await tap('.an-pick[data-square="g5"]');
    assert.match(await p.$eval(".cs-panel", (el) => el.innerText), /Try another square/);
    assert.match(await p.$eval(".cs-panel .cs-tag", (el) => el.innerText), /saved as missed/);
    assert.equal(await p.$(".cs-panel .button-primary"), null);
    for (let t = 0; !rows.has("spot:mate-in-one:b:3") && t < 80; t++)
      await new Promise((r) => setTimeout(r, 50));
    assert.equal(rows.get("spot:mate-in-one:b:3").move, false);
    await tap(".cs-panel .cs-actions button:first-child");
    assert.match(await p.$eval(".cs-panel p", (e) => e.innerText), /Look for a check/);
    await tap('.an-pick[data-square="h4"]');
    assert.match(await p.$eval(".cs-panel", (el) => el.innerText), /Found on try 2/);
    await next();
    assert.match(await p.$eval(".cs-meta", (el) => el.innerText), /Played/);
    await next();
    assert.match(await p.$eval(".cs-personal-count", (el) => el.innerText), /0.1 first tries without help/);
    assert.equal(rows.get("spot:mate-in-one:a:3").revealed, true);
    // The retry is practice. Only the first, missed response was stored.
    assert.deepEqual(
      [rows.get("spot:mate-in-one:b:3").move, rows.get("spot:mate-in-one:b:3").revealed],
      [false, false],
    );
    // A tapped square is neither a plan nor a move. The step records what it was.
    assert.deepEqual(
      [rows.get("spot:mate-in-one:b:3").plan, rows.get("spot:mate-in-one:b:3").steps],
      [false, [{ side: "own", kind: "square", first: "wrong", hint: true, revealed: false, tries: 2 }]],
    );
    assert.equal(rows.get("spot:mate-in-one:a:3").mode, "study");
    // With every set position solved, the lead comes back to the player's own game. Testing the
    // walked-through position is saved as seen and kept out of the first-test score.
    for (const l of course)
      rows.set(l.id, { id: l.id, mode: "test", plan: true, move: true, finish: null, hint: false, revealed: false, seconds: 5, at: Date.now() });
    await p.evaluate(() => localStorage.clear());
    await p.reload();
    await p.waitForFunction(() => /From your games, again/.test(document.querySelector(".cs-lead .cs-kicker")?.textContent ?? ""));
    await tap('.cs-lead [data-act="test"]');
    assert.match(await p.$eval(".cs-panel .cs-tag", (el) => el.innerText), /First test after a walkthrough/);
    await tap('.an-pick[data-square="h4"]');
    for (let t = 0; rows.get("spot:mate-in-one:a:3").mode === "study" && t < 80; t++)
      await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(
      [rows.get("spot:mate-in-one:a:3").mode, rows.get("spot:mate-in-one:a:3").seen],
      ["test", true],
    );
    await tap(".cs-guide-head .cs-back");
    assert.match(
      await p.$eval(".cs-personal-count", (el) => el.innerText),
      /0\/1 first tries without help · 1 after a walkthrough, not scored/,
    );
    // An answer that can't be saved is said where it was given and on the way out, and it is sent on the next visit.
    down = true;
    await tap(position("back-rank"));
    await p.waitForSelector(".cs-panel .cs-choices button");
    for (let i = 0; i < 30 && !(await p.$(".cs-panel .cs-note")); i++)
      await p.evaluate(() => ([...document.querySelectorAll(".cs-panel button")].find((b) => b.textContent === "Show answer") ??
        document.querySelector(".cs-panel .button-primary, .cs-panel .cs-choices button")).click());
    await p.waitForFunction(() => /kept on this device and sent on your next visit/.test(document.querySelector(".cs-panel .cs-note")?.innerText ?? ""));
    await tap(".cs-top .cs-back");
    assert.match(await p.$eval(".cs > .cs-note", (e) => e.innerText), /kept on this device/);
    assert.equal(await p.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    down = false;
    assert.notEqual(rows.get("back-rank").mode, "practice");
    await p.reload();
    await until(() => rows.get("back-rank").mode === "practice");
    assert.equal(await p.$eval(".cs-note", (e) => e.offsetHeight), 0, "nothing to say once it is saved");
    assert.deepEqual(errors, []);
    await ctx.close();
  }
} finally {
  await browser.close();
  server.close();
}
