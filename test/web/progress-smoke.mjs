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
function weekly(perWeek) {
  const monday = new Date();
  monday.setUTCDate(monday.getUTCDate() - (monday.getUTCDay() + 6) % 7 - 77);
  return Array.from({ length: 12 }, (_, i) => {
    const weekStart = monday.toISOString().slice(0, 10);
    monday.setUTCDate(monday.getUTCDate() + 7);
    return { weekStart, ...counts(perWeek, i % 3, { fork: i % 2 }) };
  });
}
const started = Date.UTC(2026, 11, 1, 12);
const base = { playerId: "fixture", profileId: "fixture", practiceByTheme: [], weekly: [] };
/** One fixture per game group, so the group select switches between cases. */
const fixtures = {
  // Full data: a practiced top theme with a clear comparison, legacy kinds, every disclosure.
  rapid: games => ({
    ...base, practiceTargets: { fork: "m-fork", pin: "m-pin" },
    totals: counts(1000, 750, { fork: 375, untagged: 200, pin: 100 }, 1),
    lastGames: { limit: games, ...counts(games, games / 2, { fork: games / 4 }, 1) },
    previous: counts(games, games, { fork: games / 2 }),
    weekly: weekly(6),
    recurrence: [
      { theme: "fork", startedAt: started, gamesPerSide: 20, availableBefore: 40, availableAfter: 20, beforeAffected: 8, afterAffected: 3 },
      { theme: "pin", startedAt: started, gamesPerSide: 3, availableBefore: 10, availableAfter: 3, beforeAffected: 1, afterAffected: 0 },
    ],
    practiceByTheme: [{ theme: "fork", attempts: 80, clean: 60 }, { theme: "pin", attempts: 3, clean: 1 }],
  }),
  // Nothing reviewed and no puzzles yet.
  blitz: games => ({ ...base, totals: counts(0, 0), lastGames: { limit: games, ...counts(0, 0) }, previous: counts(0, 0), recurrence: [], practiceTargets: {} }),
  // Top theme never practiced and no puzzle target for it: generic action, no comparison claim.
  bullet: games => ({
    ...base, practiceTargets: {}, recurrence: [],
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
    weekly: weekly(2),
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
      await page.waitForFunction(() => !document.querySelector(".progress-page > [role=status]") && document.querySelector(".progress-hero"));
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
    assert.match(hero, /375 of 750 lessons in 1,000 rated rapid games/);
    assert.match(hero, /In real games after practice/);
    assert.match(hero, /8 of 20.*3 of 20.*This mistake showed up in fewer games after practice\. 5 fewer out of 20\..*What counts 20 games each side/);
    // One plain caveat: no cause.
    assert.equal(await text(".progress-hero .practice-caveat"),
      "Counts don’t show what caused a change.");
    assert.doesNotMatch(hero, /small sample/i);
    assert.deepEqual(await page.$$eval(".progress-hero a", links => links.map(a => [a.textContent, a.getAttribute("href")])),
      [["Practice this theme", "/drills?moment=m-fork"]]);
    // The action sits with the theme, before the counts, in reading and keyboard order.
    assert(await page.$eval(".progress-focus", n => n.contains(document.querySelector(".progress-action"))));

    // What counts: closed by default, opens from the keyboard, names the rule, the sample and no cause.
    assert.equal(await page.$eval('[data-section="method-top"]', d => d.open), false);
    await page.focus('[data-section="method-top"] > summary');
    await page.keyboard.press("Enter");
    const method = await text('[data-section="method-top"]');
    assert.match(method, /Rated rapid games Chess Sense checked, split at graded Fork practice on/);
    assert.match(method, /Each game with this mistake counts once/);
    assert.match(method, /20 games nearest that date on each side, at most 30/);
    assert.match(method, /not its cause/);
    await page.click('[data-section="method-top"] > summary');
    assert.equal(await page.$eval(".progress-hero h2", h => h.id), "progress-hero-title");

    // Am I improving: the recent window against the one before it, without causal words.
    assert.equal(await text(".progress-summary"), "30 games · 15 lessons · 0.5 per game");
    assert.match(await text(".progress-verdict"), /^Fewer lessons per game than the previous 30 games · 1 per game then\.$/);

    // Every chart and table starts collapsed; the legacy kind never shows its internal name.
    const sections = await page.$$eval(".progress-disclosure", all => all.map(d => [d.dataset.section, d.open]));
    assert.deepEqual(sections, [["types", false], ["weekly", false], ["practice", false], ["puzzles", false]]);
    assert.doesNotMatch(await page.$eval("#app", n => n.textContent), /legacy/i);
    assert.match(await page.$eval('[data-section="types"] tbody', n => n.textContent), /Other \(older games\)1/);
    if (phone) {
      const tall = await height();
      assert(tall < 1700, `phone page is ${tall}px tall with detail collapsed`);
      console.log(`progress at 390px: ${tall}px`);
    }
    await shot("progress");

    // Keyboard: a disclosure opens from the keyboard and keeps focus on its summary.
    await page.focus('[data-section="weekly"] > summary');
    await page.keyboard.press("Enter");
    assert(await page.$eval('[data-section="weekly"]', d => d.open));
    assert.equal(await page.evaluate(() => document.activeElement?.closest("details")?.dataset.section), "weekly");
    assert.equal(await page.$eval(".trend-bars", n => n.children.length), 12);
    await page.select(".trend-card select", "fork");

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

    // Changing the window keeps the open sections, the filters and focus on the window select.
    await page.focus(".progress-recent select");
    await page.select(".progress-recent select", "100");
    await page.waitForFunction(() => document.querySelector(".progress-summary")?.textContent.startsWith("100 games"));
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")), "Recent games to count");
    assert.deepEqual(await page.$$eval(".progress-disclosure[open]", all => all.map(d => d.dataset.section)), ["weekly", "practice"]);
    assert.equal(await page.$eval(".trend-card select", n => n.value), "fork");
    assert.equal(await page.$eval(".practice-effect select", n => n.value), "pin");
    if (phone) await shot("progress-open");

    // Zero state: no comparison claims, no empty tables, one way forward.
    await group("blitz");
    assert.match(await text(".progress-hero"), /No games checked yet.*Once Chess Sense checks a finished game/);
    assert.deepEqual(await page.$$eval(".progress-hero a", links => links.map(a => a.textContent)), ["Open practice"]);
    assert(await page.$eval(".progress-recent", n => n.hidden));
    assert.equal(await page.$(".progress-more .progress-disclosure"), null);
    await shot("progress-empty");

    // Unpracticed top theme without a target; uncategorized moments never lead.
    await group("bullet");
    const bullet = await text(".progress-hero");
    assert.match(bullet, /Pin.*3 of 13 lessons in 12 rated bullet games/);
    assert.match(bullet, /No graded Pin puzzles yet/);
    assert.doesNotMatch(bullet, /Before|After \d|fewer|more games/);
    assert.deepEqual(await page.$$eval(".progress-hero a", links => links.map(a => a.textContent)), ["Open practice"]);
    // Too few reviews for any window: say where comparisons start instead of "188 more reviews".
    assert.equal(await text(".progress-verdict"),
      "Comparisons start at 20 games: the latest 10 against the 10 before them. 12 so far.");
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
    assert.match(rematch, /9 of 20 lessons in 40 Nemesis practice games/);
    assert.match(rematch, /compared with rated games only/);
    assert.deepEqual(await page.$$eval(".progress-hero a", links => links.map(a => a.textContent)), ["Practice this theme"]);
    await shot("progress-rematch");

    // A window too large to compare offers the largest one that fits, and keeps focus on the window select.
    assert.match(await text(".progress-verdict"), /^40 games: not enough for two windows of 100\. Compare the latest 10$/);
    await page.click(".progress-window-switch");
    await page.waitForFunction(() => document.querySelector(".progress-summary")?.textContent.startsWith("10 games"));
    assert.equal(await page.$eval(".progress-recent select", n => n.value), "10");
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")), "Recent games to count");
    assert.match(await text(".progress-verdict"), /^More lessons per game than the previous 10 games/);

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
