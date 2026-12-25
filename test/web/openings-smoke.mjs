// After pnpm build:web, run node --import tsx test/web/openings-smoke.mjs.
// Set OPENINGS_OUTPUT to a directory to keep full-page screenshots at 390px and 1280px.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import puppeteer from "puppeteer-core";
import { serveDrillWeb } from "../../src/web/serve.ts";
import { book, games, report } from "./openings-fixture.mjs";

const output = process.env.OPENINGS_OUTPUT;
if (output) await mkdir(output, { recursive: true });
const chrome = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

/** What the route answers next; a list is worked off one by one. */
let answer = report, asked = [], chances = [];
/** The book of all openings: how long it takes, and whether it is there at all. */
let slow = 0, away = false;
/** Learned lines that come back, and what the page saved about them. */
const DAY = 86_400_000;
const line = (moves, color, name, wait) => ({ moves: moves.split("."), color, name, at: Date.now() + wait * DAY, due: wait <= 0 });
let learned = [], savedLines = [];
const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  const json = (value, status = 200) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value));
  if (url.pathname.startsWith("/api/openings")) {
    if (slow) await new Promise(resolve => setTimeout(resolve, slow));
    const reply = away ? null : book(url);
    return away ? json({}, 500) : reply ? json(reply) : json({}, 404);
  }
  if (url.pathname.endsWith("/openings")) {
    asked.push(url.searchParams.get("selection"));
    const next = Array.isArray(answer) ? answer.length > 1 ? answer.shift() : answer[0] : answer;
    return next === "down" ? json({}, 500) : json(next);
  }
  if (url.pathname.endsWith("/openings/lines")) {
    if (req.method === "POST") {
      let body = ""; for await (const part of req) body += part;
      const result = JSON.parse(body), key = result.moves.join(".");
      savedLines.push(result);
      learned = result.stop ? learned.filter(l => l.moves.join(".") !== key)
        : learned.map(l => l.moves.join(".") === key ? { ...l, due: false, at: Date.now() + (result.clean ? 3 : 1) * DAY } : l);
    }
    return json({ lines: learned });
  }
  if (url.pathname.endsWith("/analysis/review/games")) return json(games);
  if (url.pathname.endsWith("/analysis/review/explore")) {
    let body = ""; for await (const part of req) body += part;
    // 6.Rc1?? loses to 6…Bb4, and 6.Nc3 is the move to compare it with.
    const white = JSON.parse(body).fen.includes("2N2N2") ? 55 : chances.shift() ?? 20;
    return json({ eval: "0.0", white, lines: [] });
  }
  if (url.pathname.startsWith("/api/")) return json({});
  if (await serveDrillWeb(url.pathname, res)) return;
  res.writeHead(404).end();
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`, path = "/progress?view=openings";
const browser = await puppeteer.launch({ executablePath: chrome, headless: true });
try {
  for (const width of [390, 1280]) {
    const phone = width === 390;
    const page = await (await browser.createBrowserContext()).newPage(), errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.setViewport({ width, height: phone ? 844 : 900, isMobile: phone, hasTouch: phone });
    await page.evaluateOnNewDocument(() => sessionStorage.setItem("chess-rivet:owner", JSON.stringify({ player: "fixture", token: "t" })));
    const still = value => page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: value ? "reduce" : "no-preference" }]);
    const text = selector => page.$eval(selector, node => node.innerText.replace(/\s+/g, " ").trim());
    const says = (pattern, timeout = 15000) => page.waitForFunction(p => new RegExp(p).test(document.querySelector(".op-say")?.textContent ?? ""), { timeout }, pattern)
      .catch(async () => assert.fail(`expected ${pattern}, the board says: ${await text(".op-say")}`));
    const shot = async name => {
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${name} overflows at ${width}px`);
      if (output) await page.screenshot({ path: join(output, `${name}-${width}.png`), fullPage: true });
    };
    const move = async (from, to) => {
      const box = await (await page.$(".op-focus .an-stage")).boundingBox();
      for (const square of [from, to]) {
        const x = box.x + (square.charCodeAt(0) - 96.5) * box.width / 8, y = box.y + (8.5 - Number(square[1])) * box.height / 8;
        await (phone ? page.touchscreen.tap(x, y) : page.mouse.click(x, y));
      }
    };
    const calls = asked.length;

    // The first visit: the moves run by themselves up to the place where it goes wrong.
    answer = report;
    await still(false);
    await page.goto(origin + path);
    await says("^This is the Englund Gambit\\.");
    await says("^This is where it goes wrong\\. What would you play instead\\?");
    assert.equal(asked[calls], "blitz");
    assert.equal(await text('.app-nav [aria-current]'), "Openings");
    const focus = await text(".op-focus");
    assert.match(focus, /Work on this now · as White Englund Gambit 3 won, 8 lost Goes wrong in the opening/);
    assert.match(focus, /6\. Bc3 your usual move, 5 of 7 times Your win chance drops by about \d+ points\. 6\. \? your turn/);
    // The better move is an answer. It is nowhere on the page before a try.
    assert.doesNotMatch(await page.$eval(".op-own", n => n.outerHTML), /Nc3|b1c3/);
    assert.deepEqual(await page.$$eval(".op-actions a", links => links.map(a => [a.textContent, a.getAttribute("href")])), [
      ["Play it against Nemesis", "/rematch?opening=d2d4.e7e5&color=white"], ["Learn its moves", "/drills?learn=d2d4.e7e5&color=white"], ["The 11 games", "/progress?view=openings&opening=englund"]]);

    // The others: the verdict is in words, worst first, and what needs nothing is only a name.
    const rest = await text(".op-rest");
    assert.match(rest, /As White Old Benoni Defense 1 won, 5 lost Good opening, lost later London System 14 won, 2 drawn, 5 lost Works well for you Fine Queen’s Pawn Game Too few games Scandinavian Defense 1 won, 3 lost/);
    assert.match(rest, /As Black Pirc Defense 6 won, 1 drawn, 11 lost Goes wrong in the opening/);
    assert.doesNotMatch(await text(".op-page"), /%|0\.\d|engine/i);
    assert.equal(await text(".op-count"), "From 97 rated blitz games, 3 more were too short to count.");
    await shot("openings");

    // From here on without motion.
    await still(true);
    await page.reload();
    await says("^This is where it goes wrong");
    // Another move is checked before anything is said about it.
    chances = [20];
    await move("a2", "a3");
    await says("^a3 is not it\\. Try another move\\.");
    await page.waitForFunction(() => document.querySelector('.op-own [data-square="a2"]')?.dataset.label === "a2 white pawn");
    // Their own move plays what follows it, and then it is their turn again.
    await move("d2", "c3");
    await says("^That is your usual move\\.");
    await page.keyboard.press("ArrowRight");
    await says("^Their bishop goes to b4\\.");
    assert.doesNotMatch(await text(".op-strip"), /Nc3/);
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowLeft");
    await says("^This is where it goes wrong");
    await page.keyboard.press("ArrowLeft");
    await says("^Your bishop moves to d2\\.");
    await page.keyboard.press("ArrowRight");
    await move("b1", "c3");
    await says("^That’s it\\. Your knight goes to c3\\.");
    assert.match(await text(".op-panel"), /checkmate[^]*6\. Nc3 better/);
    assert.match(await text(".op-focus"), /This page asks you again tomorrow\./);
    await shot("openings-found");

    // Another opening opens in place, with its own games.
    await page.$$eval(".op-row", rows => rows.find(a => a.textContent.includes("Pirc")).click());
    await says("^This is where it goes wrong");
    assert.equal(new URL(page.url()).search, "?view=openings&opening=pirc");
    assert.equal(await page.evaluate(() => document.activeElement.tagName), "H2");
    await page.waitForSelector(".op-game");
    assert.equal((await page.$$(".op-game")).length, 12);
    await page.$eval(".op-games > button", b => b.click());
    assert.equal((await page.$$(".op-game")).length, 18);
    assert.equal(await page.$$eval(".op-game", rows => rows.find(a => a.textContent.includes("the position above")).getAttribute("href")), "/games?game=chesscom%3Alive%2Fpirc-1&ply=7");
    assert.equal(await text(".op-strip"), "1. e4 d6 2. d4 Nf6 3. Nc3 g6 4. e5");
    await shot("opening");
    await page.click(".op-play");
    await says("^Your knight goes to g4|^Your knight");
    await page.goBack();
    await page.waitForFunction(() => document.querySelector("h2")?.textContent === "Englund Gambit");

    // Lost later: the opening is not blamed, the way on is the game itself.
    await page.goto(origin + path + "&opening=benoni");
    await page.waitForFunction(() => /Review the last one you lost/.test(document.querySelector(".op-actions")?.textContent ?? ""));
    assert.equal(await page.$eval(".op-panel", n => n.hidden), true);
    assert.equal(await page.$eval(".op-actions a", a => a.getAttribute("href")), "/games?game=chesscom%3Alive%2Fbenoni-0");
    await shot("opening-lost-later");

    // The day after: the same position as a question, without the old move on it.
    await page.evaluate(() => {
      const key = "chess-rivet:openings:fixture", saved = JSON.parse(localStorage.getItem(key));
      saved.englund.at -= 86_400_000;
      localStorage.setItem(key, JSON.stringify(saved));
    });
    await page.goto(origin + path);
    await says("^You worked on this yesterday\\. What do you play here\\?");
    assert.doesNotMatch(await text(".op-panel"), /Bc3/);
    await move("b1", "c3");
    await says("^Still there\\.");
    // Settled: the next weak one takes its place. After new games it tells whether the old move came back.
    const later = structuredClone(report), englund = later.openings[0];
    Object.assign(englund, { games: 13, wins: 5 }); englund.leak.reached = 8;
    answer = later;
    await page.goto(origin + path);
    await page.waitForFunction(() => document.querySelector("h2")?.textContent === "Pirc Defense");
    assert.match(await text(".op-rest"), /Englund Gambit 5 won, 8 lost Goes wrong in the opening You know the better move now/);
    await page.goto(origin + path + "&opening=englund");
    await says("^This is where");
    assert.match(await text(".op-focus header"), /2 new games since you worked on it\. You got here again and played something else\./);

    // Still being read, then there.
    answer = [{ pending: true, checked: 12, total: 97 }, report];
    await page.goto(origin + path);
    await page.waitForFunction(() => /12 of 97 games/.test(document.querySelector(".op-page")?.textContent ?? ""));
    await shot("openings-pending");
    await page.waitForSelector(".op-focus");
    // Not there at all: one sentence and a way to try again.
    answer = ["down", report];
    await page.goto(origin + path);
    await page.waitForSelector('.op-page [data-state="error"] button');
    await page.click('.op-page [data-state="error"] button');
    await page.waitForSelector(".op-focus");
    // Few games, and none.
    answer = { ...report, games: 5, skipped: 0, openings: report.openings.filter(o => o.verdict === "few") };
    await page.goto(origin + path);
    await page.waitForSelector(".op-none");
    assert.match(await text(".op-own"), /Too few games to say.*Scandinavian Defense 1 won, 3 lost/);
    await shot("openings-few");
    answer = { selection: "rapid", games: 0, skipped: 0, openings: [] };
    const before = asked.length;
    await page.select(".op-filter select", "rapid");
    await page.waitForFunction(() => /No rated rapid games yet/.test(document.querySelector(".op-page")?.textContent ?? ""));
    assert.equal(asked[before], "rapid");
    await shot("openings-none");

    // Without games of their own the library is what greets them.
    assert.equal(await text(".lib h2"), "Every opening");
    assert.equal(await page.$$eval(".op-find", all => all.some(a => a.offsetParent)), false);
    const every = await page.$$eval(".lib-name", names => names.length);
    assert(every > 8 && every < 30, `${every} names at once`);
    await page.$$eval(".lib-more", all => all.forEach(b => b.click()));
    const families = book(new URL(origin + "/api/openings")).families;
    assert.deepEqual((await page.$$eval(".lib-index .lib-name span", names => names.map(n => n.textContent))).sort(), families.map(f => f.name).sort());
    assert.match(await text(".lib-index"), /Grob Opening 1\. g4 risky/);
    await shot("library");
    await library({ page, phone, text, shot, still, errors });

    // Lines played from memory come back: due ones first, above everything else.
    answer = report;
    savedLines = [];
    const italian = "e2e4.e7e5.g1f3.b8c6.f1c4.f8c5.c2c3.g8f6", caro = "e2e4.c7c6.d2d4.d7d5.b1c3.d5e4.c3e4.c8f5";
    learned = [line(italian, "white", "Italian Game: Classical Variation, Giuoco Pianissimo", -1), line(caro, "black", "Caro-Kann Defense: Classical Variation", 0),
      line("d2d4.g8f6", "black", "Indian Defense", 0), line("c2c4", "white", "English Opening", 3)];
    await still(true);
    await page.goto(origin + path);
    await page.waitForSelector(".op-again-row");
    await page.waitForSelector(".op-focus");
    assert.equal(await text(".op-page > :first-child h2"), "3 lines come back today");
    assert.equal(await text(".op-again > .op-note"), "Later: English Opening in 3 days.");
    await shot("openings-again");
    await page.$$eval(".op-again-row button", all => all.at(-1).click());
    await page.waitForFunction(() => document.querySelectorAll(".op-again-row").length === 2);
    assert.deepEqual(savedLines, [{ moves: ["d2d4", "g8f6"], color: "black", stop: true }]);
    const heading = words => page.waitForFunction(words => document.querySelector(".line-prompt h2")?.textContent.startsWith(words), { timeout: 15000 }, words);
    const from = async (...moves) => {
      for (const uci of moves) {
        await page.waitForFunction(() => document.querySelector(".line-prompt h2")?.textContent === "What do you play?" && document.querySelector(".personal-board .an-key"), { timeout: 15000 });
        for (const square of [uci.slice(0, 2), uci.slice(2)]) { await page.focus(`.personal-board .an-key[data-square="${square}"]`); await page.keyboard.press("Enter"); }
        await page.waitForFunction(() => document.querySelector(".line-prompt h2")?.textContent !== "What do you play?");
      }
    };
    await Promise.all([page.waitForNavigation(), page.click(".op-again-row a")]);
    assert.equal(new URL(page.url()).search, `?learn=${italian}&color=white&again=1`);
    await from("e2e4", "g1f3", "f1c4", "c2c3");
    await heading("You know all 4 moves");
    await page.waitForFunction(() => document.querySelector(".line-prompt h2 + p").textContent.endsWith("This line comes back in 3 days."));
    assert.deepEqual(savedLines.at(-1), { moves: italian.split("."), color: "white", clean: true });
    assert.deepEqual(await page.$eval(".line-actions a", a => [a.textContent, a.classList.contains("button-primary")]), ["Next line: Caro-Kann Defense: Classical Variation", true]);
    assert.equal(await page.$$eval(".line-actions .button-primary", all => all.length), 1, "one way to go on");
    await shot("openings-again-known");
    // With a hint it was not from memory, so it is back tomorrow.
    await Promise.all([page.waitForNavigation(), page.click(".line-actions a")]);
    await page.waitForFunction(() => document.querySelector(".line-actions button")?.textContent === "Show hint");
    await page.click(".line-actions button");
    await from("c7c6", "d7d5", "d5e4", "c8f5");
    await heading("3 of 4 from memory");
    await page.waitForFunction(() => document.querySelector(".line-prompt h2 + p").textContent.endsWith("This line comes back tomorrow."));
    assert.equal(savedLines.at(-1).clean, false);
    await page.goto(origin + path);
    await page.waitForSelector(".op-again > .op-note");
    assert.match(await text(".op-again"), /^Coming back: .*Caro-Kann Defense: Classical Variation tomorrow/);
    learned = [];

    if (phone) {
      answer = report;
      await page.setViewport({ width: 320, height: 700, isMobile: true, hasTouch: true });
      await page.goto(origin + path);
      await page.waitForSelector(".op-focus");
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "openings overflow at 320px");
    }
    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log("openings smoke passed");
} finally {
  await browser.close();
  server.closeAllConnections();
  server.close();
}

/** Any opening: played on the board, chosen by name, or opened from its address. */
async function library({ page, phone, text, shot, still }) {
  const says = (selector, pattern) => page.waitForFunction((s, p) => new RegExp(p).test(document.querySelector(s)?.textContent ?? ""), { timeout: 15000 }, selector, pattern)
    .catch(async () => assert.fail(`expected ${pattern} in ${selector}, there is: ${await text(selector).catch(() => "nothing")}`));
  const settled = () => page.waitForFunction(() => document.querySelector(".lib-move") && !document.querySelector(".lib-wait, .lib[data-playing]"), { timeout: 15000 });
  const click = (selector, start) => page.$$eval(selector, (all, t) => all.find(n => n.textContent.startsWith(t)).click(), start);
  const search = () => new URL(page.url()).search;
  const arrows = tone => page.$$eval(`.lib .an-arrow.t-${tone}`, all => all.length);
  const move = async (from, to) => {
    await page.$eval(".lib .an-stage", n => n.scrollIntoView({ block: "center" }));
    const box = await (await page.$(".lib .an-stage")).boundingBox(), black = await page.$eval('.lib-side [aria-pressed="true"]', n => n.textContent === "Black");
    for (const square of [from, to]) {
      const file = square.charCodeAt(0) - 97, rank = Number(square[1]) - 1;
      const x = box.x + ((black ? 7 - file : file) + .5) * box.width / 8, y = box.y + ((black ? rank : 7 - rank) + .5) * box.height / 8;
      await (phone ? page.touchscreen.tap(x, y) : page.mouse.click(x, y));
    }
  };

  // Pointing at a name shows its position while it is pointed at, and what was unfolded stays unfolded.
  if (!phone) {
    await page.goto(origin + path);
    await page.waitForSelector(".lib-name");
    await page.click(".lib-more");
    const names = (await page.$$(".lib-name")).length;
    await page.hover(".lib-index .lib-names .lib-name");
    await page.waitForFunction(() => document.querySelectorAll(".lib .an-wash").length === 2);
    await page.mouse.move(2, 2);
    await page.waitForFunction(() => !document.querySelector(".lib .an-wash"));
    assert.equal((await page.$$(".lib-name")).length, names);
  }

  // Somebody opened with 1.b3 against you: play it on the board, and it has a name and an answer.
  await page.goto(origin + path);
  await page.waitForSelector(".lib-name");
  await click(".lib-side button", "Black");
  await move("b2", "b3");
  await says(".lib h2", "^Nimzo-Larsen Attack$");
  await settled();
  assert.equal(search(), "?view=openings&moves=b2b3&color=black");
  assert.match(await text(".lib .op-say"), /^Their pawn moves to b3\. Your turn: green is good\.$/);
  assert.match(await text(".lib-about"), /^A sound opening\. The game is about even\.$/);
  // The engine's move, and the usual one that is worth as much.
  assert.deepEqual([await arrows("good"), await arrows("played")], [2, 0]);
  assert.match(await text(".lib-panel"), /^Your move What a model expects of players.* good .* half .*a mistake.* 1 in 4/);
  assert.doesNotMatch(await text(".lib-page"), /%|0\.\d|engine|people play/i);
  // The next move from the list. On their turn the board shows what to expect instead.
  await page.click(".lib-move");
  await says(".lib .op-say", "Their turn: grey is what to expect\\.$");
  assert.deepEqual([await arrows("good"), await arrows("played")], [0, 2]);
  // Another level is another guess, and it is remembered.
  // The usual answer is as good as the best one, so the best one needs no line of its own.
  assert.equal((await page.$$(".lib-move")).length, 2);
  await page.select(".lib-level", "1900");
  assert.equal((await page.$$(".lib-move")).length, 1);
  // Back and forward along the moves; the address goes with the board.
  await page.evaluate(() => document.activeElement.blur());
  await page.keyboard.press("ArrowLeft");
  await says(".lib .op-say", "^Their pawn moves to b3\\.");
  assert.equal(search(), "?view=openings&moves=b2b3&color=black");
  await page.keyboard.press("ArrowRight");
  await says(".lib .op-say", "^Your");

  // With the keys alone: a list move stays in the list, a board move stays on the board.
  await settled();
  await page.focus(".lib-move");
  await page.keyboard.press("Enter");
  await settled();
  assert.equal(await page.evaluate(() => document.activeElement.className), "lib-move");

  // Chosen by name. It plays in from the first move, and going back leads back to the list.
  await click(".op-back", "←");
  await page.waitForSelector(".lib-index .lib-name");
  await still(false);
  await click(".lib-name", "Caro-Kann");
  await says(".lib h2", "^Caro-Kann Defense$");
  assert.equal(await page.evaluate(() => document.activeElement.tagName), "H2");
  assert.equal(search(), "?view=openings&family=caro-kann-defense");
  await settled();
  await still(true);
  assert.equal(await text(".lib .op-strip"), "1. e4 c6");
  assert.equal(await page.$eval('.lib-side [aria-pressed="true"]', n => n.textContent), "Black");
  assert.equal(await page.title(), "Caro-Kann Defense · Chess Sense");
  assert.deepEqual(await page.$$eval(".lib .op-actions a", links => links.map(a => a.getAttribute("href"))), ["/drills?learn=e2e4.c7c6&color=black", "/rematch?opening=e2e4.c7c6&color=black", "/drills?opening=caro-kann-defense"]);
  await says(".lib-list", "Advance Variation");
  await shot("library-opening");
  await click(".lib-list .lib-name", "Advance Variation");
  await says(".lib-line", "^Advance Variation$");
  await settled();
  assert.equal(await text(".lib .op-strip"), "1. e4 c6 2. d4 d5 3. e5");
  await says(".lib-list", "Tal Variation");
  await page.goBack();
  await page.waitForFunction(() => document.querySelector(".lib-line").hidden && document.querySelector(".lib h2").textContent === "Caro-Kann Defense");
  await page.goBack();
  await page.waitForSelector(".lib-index .lib-name");

  // Good play for a few moves, seen on the board. It can be stopped.
  await page.goto(origin + path + "&family=italian-game");
  await settled();
  await click(".lib-demo", "▶");
  await page.waitForSelector(".lib[data-playing]");
  await settled();
  assert.equal((await page.$$(".lib .op-strip .mk-step")).length, 8);
  await click(".lib-demo", "▶");
  await click(".lib-panel .ui-button", "Stop");
  await settled();

  // The two ends of the scale, and what an opening gives away in plain words.
  const { families } = book(new URL(origin + "/api/openings")), lines = families.flatMap(f => book(new URL(`${origin}/api/openings/${f.id}`)).lines);
  const longest = lines.reduce((a, b) => b.name.length > a.name.length ? b : a), deepest = lines.reduce((a, b) => b.moves.length > a.moves.length ? b : a);
  for (const [line, name] of [[longest, "longest"], [deepest, "deepest"]]) {
    await page.goto(`${origin}${path}&moves=${line.moves.join(".")}&color=white`);
    await settled();
    assert((await text(".lib header")).includes(line.name.split(": ")[1]), line.name);
    assert.equal((await page.$$(".lib .op-strip .mk-step")).length, line.moves.length);
    await shot("library-" + name);
  }
  await page.goto(origin + path + "&family=sicilian-defense");
  await says(".lib-list", "Najdorf Variation");
  const more = await page.$eval(".lib-list .lib-more", b => b.textContent);
  assert.match(more, /^\d+ more lines$/);
  await page.click(".lib-list .lib-more");
  await shot("library-sicilian");
  await page.goto(origin + path + "&family=damiano-defense");
  await says(".lib-about", "^It doesn’t hold up against good answers\\. They are clearly better\\.$");
  await page.goto(origin + path + "&family=bongcloud-attack");
  await settled();
  assert.equal(await page.$(".lib-list"), null);

  // The player's own record in it leads to their own page, and that one back to all its lines.
  answer = report;
  await page.goto(origin + path + "&family=pirc-defense");
  await page.waitForSelector(".lib-record");
  assert.match(await text(".lib-record"), /^Your games as Black 6 won, 1 drawn, 11 lost Goes wrong in the opening$/);
  await page.click(".lib-record");
  await page.waitForFunction(() => /All its lines/.test(document.querySelector(".op-actions")?.textContent ?? ""));
  assert.equal(await page.$(".lib"), null);
  // The place they still have to solve keeps its answer here too.
  await page.goto(origin + path + "&moves=e2e4.d7d6.d2d4.g8f6.b1c3.g7g6.e4e5&color=black");
  await says(".lib-panel", "the position you are working on");
  assert.deepEqual([await arrows("good"), (await page.$$('.lib-to em')).length, (await page.$$(".lib-demo")).length], [0, 0, 0]);
  // With games of their own the report comes first, and one tap leads down to the rest.
  await page.goto(origin + path);
  await page.waitForSelector(".op-own .op-focus");
  assert.deepEqual(await page.$$eval("h2", all => all.map(n => n.textContent)), ["Pirc Defense", "Every opening"]);
  await page.$$eval(".op-find", all => all.find(a => a.offsetParent).click());
  await page.waitForFunction(() => document.querySelector(".lib").getBoundingClientRect().top < 60);
  assert.equal(await page.evaluate(() => document.activeElement.textContent), "Every opening");

  // Slow answers: the name is there at once and the board goes on, whatever is still being worked out.
  slow = 1200;
  await move("e2", "e4");
  await says(".lib h2", "^King's Pawn Game$");
  await says(".lib-panel", "Working out what comes next");
  await move("c7", "c6");
  await says(".lib h2", "^Caro-Kann Defense$");
  await settled();
  assert.equal(await page.$eval(".lib .op-strip", n => n.textContent), "1. e4c6");
  slow = 0;
  // No answer: said once, with a way to ask again. The moves can still be played.
  away = true;
  await move("d2", "d4");
  await says(".lib-panel", "The openings couldn’t be loaded\\.");
  away = false;
  await click(".lib-panel button", "Try again");
  await settled();
  away = true;
  await page.goto(origin + path);
  await page.waitForSelector('.lib [data-state="error"] button');
  away = false;
  await page.click('.lib [data-state="error"] button');
  await page.waitForSelector(".lib-index .lib-name");
  await page.goto(origin + path + "&family=no-such-opening");
  await says(".op-page", "There is no opening with this address\\.");
  await page.goto(origin + path + "&moves=e2e4.e2e4");
  await says(".lib h2", "^King's Pawn Game$");
}
