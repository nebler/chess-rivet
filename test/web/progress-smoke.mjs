// After pnpm build:web, run node --import tsx test/web/progress-smoke.mjs.
// Set PROGRESS_OUTPUT to a directory to keep full-page screenshots at 390px and 1280px.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import puppeteer from "puppeteer-core";
import { serveDrillWeb } from "../../src/web/serve.ts";

const output = process.env.PROGRESS_OUTPUT;
if (output) await mkdir(output, { recursive: true });
const chrome = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

const counts = (gamesReviewed, moments, byMotif = {}, legacy = 0) => ({
  gamesReviewed, moments, byMotif,
  byKind: { "missed-threat": moments - legacy, "thrown-win": 0, blunder: 0, ...(legacy ? { mistake: legacy } : {}) },
});
const hanging = (latest, prior, size = 10) => ({ size, latest: { games: latest[0], count: latest[1] }, prior: { games: prior[0], count: prior[1] } });
const chance = (gameId, handled) => ({ ply: 20, moveNumber: 11, san: "Nf3", theme: "hangingPiece", task: "save", handled, gameId, at: 1, opponent: "Marin" });
const started = Date.UTC(2026, 11, 1, 12);
const base = { playerId: "fixture", profileId: "fixture", practiceByTheme: [], weekly: [] };
/** One fixture per game group, so the group select switches between cases. */
const fixtures = {
  // Full data: a practiced top theme with a clear comparison, legacy kinds, every disclosure.
  rapid: games => ({
    ...base, practiceTargets: { fork: "m-fork", pin: "m-pin" }, ownPractice: { waiting: 12, learning: 6, fixed: 2, nextMomentId: "m-pin" },
    totals: counts(1000, 750, { fork: 375, untagged: 200, pin: 100 }, 1),
    lastGames: { limit: games, ...counts(games, games / 2, { fork: games / 4 }, 1) },
    previous: counts(games, games, { fork: games / 2 }),
    ratings: [450, 470, 462, 481],
    evidence: { windows: [hanging([10, 8], [10, 9]), hanging([30, 20], [30, 45], 30)],
      examples: [{ original: chance("g1", false), later: chance("g2", true), opportunities: 5, handled: 3 }] },
    recurrence: [
      { theme: "fork", startedAt: started, gamesPerSide: 20, availableBefore: 40, availableAfter: 20, beforeAffected: 8, afterAffected: 3 },
      { theme: "pin", startedAt: started, gamesPerSide: 3, availableBefore: 10, availableAfter: 3, beforeAffected: 1, afterAffected: 0 },
    ],
    practiceByTheme: [{ theme: "fork", attempts: 80, clean: 60 }, { theme: "pin", attempts: 3, clean: 1 }],
  }),
  // Nothing reviewed and no puzzles yet.
  blitz: games => ({ ...base, ratings: [], evidence: { windows: [hanging([0, 0], [0, 0])], examples: [] }, totals: counts(0, 0), lastGames: { limit: games, ...counts(0, 0) }, previous: counts(0, 0), recurrence: [], practiceTargets: {} }),
  // Top theme never practiced and no puzzle target for it: generic action, no comparison claim.
  bullet: games => ({
    ...base, practiceTargets: {}, recurrence: [], ratings: [500], evidence: { windows: [hanging([10, 12], [2, 1])], examples: [] },
    totals: counts(12, 13, { untagged: 10, pin: 3 }), lastGames: { limit: games, ...counts(12, 13, { pin: 3 }) },
  }),
  // Practiced, but too few later games to compare; not enough reviews for a prior window.
  daily: games => ({
    ...base, practiceTargets: { skewer: "m-skewer" },
    totals: counts(8, 5, { skewer: 4 }), lastGames: { limit: games, ...counts(8, 5, { skewer: 4 }) },
    recurrence: [{ theme: "skewer", startedAt: started, gamesPerSide: 2, availableBefore: 6, availableAfter: 2, beforeAffected: 2, afterAffected: 0 }],
  }),
  // Nemesis practice has no rated before/after rows, and only 40 reviews: a large window cannot be compared.
  rematch: games => ({
    ...base, practiceTargets: { fork: "m-fork" },
    totals: counts(40, 20, { fork: 9 }), lastGames: { limit: games, ...counts(Math.min(40, games), 10, { fork: 5 }) },
    previous: counts(Math.max(0, Math.min(games, 40 - games)), 3),
  }),
};

const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  const json = body => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body));
  if (url.pathname === "/api/local-session") return json({ player: "fixture", token: "fixture" });
  if (url.pathname === "/api/players/fixture/games") return json({ games: [] });
  // Progress opens on the player's saved time control. This one trains rapid.
  if (url.pathname === "/api/players/fixture/today/state") return json({ selection: { writer: "fixture", sequence: 1, base: "", value: "rapid" } });
  if (url.pathname === "/api/players/fixture/progress") {
    const fixture = fixtures[url.searchParams.get("selection")];
    return json(fixture(Number(url.searchParams.get("games"))));
  }
  if (!await serveDrillWeb(url.pathname, res)) res.writeHead(404).end();
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;

const browser = await puppeteer.launch({ executablePath: chrome, headless: true });
try {
  for (const width of [390, 1280]) {
    const phone = width === 390;
    // A page of its own: the group picked at one width must not carry over to the other.
    const page = await (await browser.createBrowserContext()).newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.setViewport({ width, height: phone ? 844 : 900, isMobile: phone, hasTouch: phone });
    // innerText follows CSS capitalization and skips collapsed sections.
    const text = selector => page.$eval(selector, node => node.innerText.replace(/\s+/g, " ").trim());
    const height = () => page.evaluate(() => document.documentElement.scrollHeight);
    const shot = async name => {
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${name} overflows at ${width}px`);
      if (output) await page.screenshot({ path: join(output, `${name}-${width}.png`), fullPage: true });
    };
    const group = async value => {
      await page.select(".progress-selection select", value);
      await page.waitForFunction(() => !document.querySelector(".progress-page > [data-state=loading]") && document.querySelector(".progress-hero, .progress-page .ui-state[data-state=empty]"));
    };

    // The last Analysis try of this session, as the board stores it for a position still open for practice:
    // no move. Seeded once, so a later reload can show an explicitly unprotected try.
    await page.evaluateOnNewDocument(() => {
      if (sessionStorage.getItem("smoke-seeded")) return;
      sessionStorage.setItem("smoke-seeded", "1");
      sessionStorage.setItem("chess-rivet:last-analysis:v3", JSON.stringify({
        player: "fixture", game: "g1", hash: "rev", opponent: "AnExtremelyLongOpponentHandle42", ply: 27, number: 14,
        san: null, hinted: true, verdict: "failed",
      }));
    });
    await page.goto(origin + "/progress");
    await page.waitForSelector(".progress-hero");

    // The breadcrumb names the real verdict, says it is the last try and unscored, and links back to that moment,
    // without the move that would answer the practice position anywhere in the page.
    assert.equal(await text(".recent-analysis .recent-analysis-result"), "Last defense didn’t hold · Hint used · Excluded from stats");
    assert.doesNotMatch(await page.$eval(".recent-analysis", n => n.outerHTML), /h1=|Last try:/);
    assert.deepEqual(await page.$eval(".recent-analysis a", a => [a.textContent, a.getAttribute("href"), a.title]),
      ["Lesson · Move 14 vs AnExtremelyLongOppone…", "/analysis?view=moment&game=g1&ply=27&hash=rev", "AnExtremelyLongOpponentHandle42"]);

    // The answer panel: top theme, real-game counts, one action that practices that theme.
    const hero = await text(".progress-hero");
    assert.match(hero, /Your most common mistake/);
    assert.match(hero, /Fork/);
    assert.match(hero, /375 of 750 mistakes saved from 1,000 rated rapid games/);
    // Do they stick: where every saved mistake is, the whole of it in one bar.
    assert.match(hero, /All your mistakes 2 \S.* 6 \S.* 12 \S/);
    assert.deepEqual(await page.$$eval(".progress-stack i", all => all.map(i => [i.dataset.kind, i.style.flexGrow])),
      [["fixed", "2"], ["learning", "6"], ["waiting", "12"]]);
    assert.match(hero, /Fork, before and after you practiced it/);
    assert.match(hero, /8 of 20.*3 of 20.*This mistake showed up in fewer games after practice\. 5 fewer out of 20\..*What counts 20 games each side/);
    // One plain caveat: no cause.
    assert.equal(await text(".progress-hero .practice-caveat"),
      "Counts don’t show what caused a change.");
    assert.doesNotMatch(hero, /small sample/i);
    assert.deepEqual(await page.$$eval(".progress-hero a", links => links.map(a => [a.textContent, a.getAttribute("href")])),
      [["Practice this mistake", "/drills?moment=m-fork"]]);
    // The action sits with the theme, before the counts, in reading and keyboard order.
    assert(await page.$eval(".progress-focus", n => n.contains(document.querySelector(".progress-action"))));

    // What counts: closed by default, opens from the keyboard, names the rule, the sample and no cause.
    assert.equal(await page.$eval('[data-section="method-top"]', d => d.open), false);
    await page.focus('[data-section="method-top"] > summary');
    await page.keyboard.press("Enter");
    const method = await text('[data-section="method-top"]');
    assert.match(method, /Rated rapid games Chess Sense checked, split at your first Fork practice on/);
    assert.match(method, /Each game with this mistake counts once/);
    assert.match(method, /20 games nearest that date on each side, at most 30/);
    assert.match(method, /not its cause/);
    await page.click('[data-section="method-top"] > summary');
    assert.equal(await page.$eval(".progress-hero h2", h => h.id), "progress-hero-title");

    // Am I getting better: the rating as it was, and hanging pieces over the largest window both sides fill.
    const answer = await text(".progress-answer");
    assert.match(answer, /^Are you getting better\? Rapid rating 481 up 31 over 3 games/);
    assert.match(answer, /Last 30 games 0\.7 per game 30 before 1\.5 per game You leave fewer pieces hanging than before\./);
    assert.match(answer, /Since you practiced, you saved it 3 of 5 times\. Missed before · Move 11 → Got it later · Move 11/);
    assert.equal(await page.$eval(".progress-rating svg", n => n.getAttribute("aria-label")), "Rating from 450 to 481, between 450 and 481");
    assert(await page.evaluate(() => document.querySelector(".progress-answer").getBoundingClientRect().top <
      document.querySelector(".progress-hero").getBoundingClientRect().top), "the answer comes first");

    // Every chart and table starts collapsed; the legacy kind never shows its internal name.
    const sections = await page.$$eval(".progress-disclosure", all => all.map(d => [d.dataset.section, d.open]));
    assert.deepEqual(sections, [["practice", false], ["puzzles", false]]);
    assert.doesNotMatch(await page.$eval("#app", n => n.textContent), /legacy/i);
    if (phone) {
      const tall = await height();
      assert(tall < 1700, `phone page is ${tall}px tall with detail collapsed`);
      console.log(`progress at 390px: ${tall}px`);
    }
    await shot("progress");

    // Keyboard: a disclosure opens from the keyboard and keeps focus on its summary.
    await page.focus('[data-section="puzzles"] > summary');
    await page.keyboard.press("Enter");
    assert(await page.$eval('[data-section="puzzles"]', d => d.open));
    assert.equal(await page.evaluate(() => document.activeElement?.closest("details")?.dataset.section), "puzzles");

    // All practiced themes, opening on one the hero does not already show; the hero's theme stays selectable.
    assert.match(await text('[data-section="practice"] > summary'), /Before and after practice 1 more theme/);
    await page.click('[data-section="practice"] > summary');
    assert.equal(await page.$eval(".practice-effect select", n => n.value), "pin");
    assert.deepEqual(await page.$$eval(".practice-effect option", all => all.map(o => o.textContent)), ["Fork (shown above)", "Pin"]);
    await page.select(".practice-effect select", "fork");
    assert.match(await text('.practice-effect [aria-live="polite"]'), /8 of 20.*3 of 20/);
    await page.select(".practice-effect select", "pin");
    const pin = await text('.practice-effect [aria-live="polite"]');
    assert.match(pin, /Before 1 of 3 · After 0 of 3.*Too few games to compare: 3 games on each side so far/);
    assert.doesNotMatch(pin, /percentage|fewer games|more games/);

    if (phone) await shot("progress-open");

    // Zero state: no comparison claims, no empty tables, one way forward.
    await group("blitz");
    assert.match(await text(".progress-page"), /No rated blitz games yet.*Only rated games count here/);
    assert.deepEqual(await page.$$eval(".progress-page a", links => links.map(a => [a.textContent, a.getAttribute("href")])), [["See your games", "/games"]]);
    assert.equal(await page.$(".progress-answer"), null);
    assert.equal(await page.$(".progress-more .progress-disclosure"), null);
    await shot("progress-empty");

    // Unpracticed top theme without a target; uncategorized moments never lead.
    await group("bullet");
    const bullet = await text(".progress-hero");
    assert.match(bullet, /Pin.*3 of 13 mistakes saved from 12 rated bullet games/);
    assert.doesNotMatch(bullet, /Before|After \d|fewer|more games/);
    assert.deepEqual(await page.$$eval(".progress-hero a", links => links.map(a => a.textContent)), ["Open practice"]);
    // Too few games for a comparison: one bar, no direction, and how many games are missing.
    assert.match(await text(".progress-answer"), /Bullet rating 500 Pieces left hanging Last 10 games 1\.2 per game Play 8 more rated bullet games to see if this goes down\./);
    assert.equal(await page.$(".progress-rating svg"), null);
    assert.equal(await page.$('[data-section="practice"]'), null);

    // Too few later games: counts only, no direction.
    await group("daily");
    const daily = await text(".progress-hero");
    assert.match(daily, /Skewer.*Before 2 of 2 · After 0 of 2.*Too few games to compare/);
    assert.match(daily, /rated daily games/);
    assert.doesNotMatch(daily, /percentage|fewer games|more games/);
    assert.equal(await page.$(".progress-hero meter"), null);
    // Its only practiced theme is the one the hero shows: no second copy below.
    assert.equal(await page.$('[data-section="practice"]'), null);

    // Nemesis practice: no rated before/after section at all.
    await group("rematch");
    const rematch = await text(".progress-hero");
    assert.doesNotMatch(rematch, /after practice|reviewed rated|rated (rapid|blitz|bullet|daily)/i);
    assert.match(rematch, /9 of 20 mistakes saved from 40 Nemesis games/);
    assert.deepEqual(await page.$$eval(".progress-hero a", links => links.map(a => a.textContent)), ["Practice this mistake"]);
    assert.equal(await page.$(".progress-answer"), null);
    await shot("progress-rematch");

    if (phone) {
      // The smallest phones: the breadcrumb and filters wrap instead of overflowing.
      await page.setViewport({ width: 320, height: 700, isMobile: true, hasTouch: true });
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "progress overflows at 320px");
      const note = await page.$eval(".recent-analysis", n => n.getBoundingClientRect().right);
      assert(note <= 320, `breadcrumb ends at ${note}px`);
    }

    // A try on a position that is not a practice answer keeps its move.
    await page.evaluate(() => sessionStorage.setItem("chess-rivet:last-analysis:v3", JSON.stringify({
      player: "fixture", game: "g1", hash: "rev", opponent: "Marin", ply: 27, number: 14,
      san: "h1=N", hinted: false, verdict: "failed",
    })));
    await page.reload();
    await page.waitForSelector(".progress-hero");
    assert.equal(await text(".recent-analysis .recent-analysis-result"), "Last try: h1=N didn’t hold · Excluded from stats");

    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log("progress smoke passed");
} finally {
  await browser.close();
  server.close();
}
