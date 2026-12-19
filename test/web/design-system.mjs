// The design system, as the browser computes it. One screen may not drift from another: this
// loads the built page with every route's stylesheet, places the shared components inside #app
// with the class names the areas use, and checks what the browser computes for height, type,
// weight and corner radius, plus the size tokens themselves.
import assert from "node:assert/strict";
import { readdir } from "node:fs/promises";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { serveDrillWeb } from "../../src/web/serve.ts";

const buildRoot = process.env.CHESS_WEB_BUILD_DIR ?? fileURLToPath(new URL("../../.data/drill-web/", import.meta.url));
const sheets = (await readdir(buildRoot + "/assets")).filter(name => name.endsWith(".css"));
assert(sheets.length > 1, "Run pnpm build:web first: the route stylesheets are missing.");

const server = createServer(async (req, res) => {
  if (!await serveDrillWeb(req.url, res)) res.writeHead(404).end();
});
await new Promise(r => server.listen(0, "127.0.0.1", r));
const origin = "http://127.0.0.1:" + server.address().port;
const browser = await puppeteer.launch({ channel: "chrome", headless: true });

// tokens.css: five type sizes, three weights, one radius, one control height.
const tokens = {
  "--t-small": "13px", "--t-ui": "15px", "--t-body": "17px", "--t-head": "22px",
  "--w-regular": "400", "--w-medium": "550", "--w-bold": "650",
  "--r": "2px", "--control-h": "44px",
};
// The one statement of a screen steps down once on a phone; nothing else changes with width.
const byWidth = { 1440: { "--t-title": "30px", "--t-display": "44px" }, 375: { "--t-title": "26px", "--t-display": "40px" } };

const samples = `
  <button class="ui-button button-primary" data-kind="primary" data-case="primary">Practice</button>
  <a class="ui-button button-primary review-link" data-kind="primary" href="#" data-case="primary link">Practice this position</a>
  <button class="button-primary" data-case="primary, area class">Open</button>
  <button class="puzzle-primary" data-case="primary, puzzle class">Next</button>
  <button class="ui-button control" data-kind="secondary" data-case="secondary">Next mistake</button>
  <button class="control" data-case="secondary, area class">Back</button>
  <button class="ui-button control quiet" data-kind="quiet" data-case="quiet">Compare moves</button>
  <nav class="ui-seg"><a href="#" aria-current="page" data-case="segment, selected">Daily</a><a href="#" data-case="segment">Blitz</a></nav>
  <div class="rv-tabs"><button aria-pressed="true" data-case="segment, selected (Review)">Rapid</button><button aria-pressed="false" data-case="segment (Review)">Blitz</button></div>
  <div class="an-tabs"><button aria-selected="true" data-case="segment, selected (Lessons)">Lesson</button><button data-case="segment (Lessons)">Compare</button></div>
  <div class="rv-controls">
    <button class="control">‹</button><button class="control">›</button>
    <button class="ui-button control" data-kind="secondary">Previous mistake</button>
    <button class="ui-button control" data-kind="secondary" data-case="secondary (Review controls)">Next mistake</button>
  </div>
  <div class="an-stage" data-case="board" style="width:200px"></div>`;

const expected = {
  "primary": { size: "15px", weight: "650" },
  "primary link": { size: "15px", weight: "650" },
  "primary, area class": { size: "15px", weight: "650" },
  "primary, puzzle class": { size: "15px", weight: "650" },
  "secondary": { size: "15px", weight: "550" },
  "secondary, area class": { size: "15px", weight: "550" },
  "secondary (Review controls)": { size: "15px", weight: "550" },
  "quiet": { size: "15px", weight: "550" },
  "segment, selected": { size: "15px", weight: "650" },
  "segment": { size: "15px", weight: "550" },
  "segment, selected (Review)": { size: "15px", weight: "650" },
  "segment (Review)": { size: "15px", weight: "550" },
  "segment, selected (Lessons)": { size: "15px", weight: "650" },
  "segment (Lessons)": { size: "15px", weight: "550" },
};

try {
  for (const width of [1440, 375]) for (const theme of ["light", "dark"]) {
    const page = await browser.newPage(), errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.setViewport({ width, height: width === 375 ? 667 : 800 });
    await page.evaluateOnNewDocument(t => { try { localStorage.setItem("chess-rivet:theme", t); } catch { /* optional */ } }, theme);
    await page.goto(origin);
    await page.waitForSelector(".welcome-link");
    const where = `at ${width} ${theme}`;
    const result = await page.evaluate(async (sheets, samples, names) => {
      // Every route's stylesheet, as if each screen had been opened: a local rule must not win.
      await Promise.all(sheets.map(name => new Promise((resolve, reject) => {
        const link = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/drills/assets/" + name });
        link.onload = resolve; link.onerror = reject;
        document.head.append(link);
      })));
      await document.fonts.ready;
      const app = document.querySelector("#app");
      app.hidden = false;
      app.innerHTML = samples;
      const root = getComputedStyle(document.documentElement);
      const read = node => {
        const style = getComputedStyle(node);
        return { height: node.offsetHeight, size: style.fontSize, weight: style.fontWeight, radius: style.borderTopLeftRadius };
      };
      return {
        tokens: Object.fromEntries(names.map(name => [name, root.getPropertyValue(name).trim()])),
        cases: Object.fromEntries(Array.from(app.querySelectorAll("[data-case]"), node => [node.dataset.case, read(node)])),
        welcome: read(document.querySelector(".welcome-link")),
        theme: document.documentElement.dataset.theme,
      };
    }, sheets, samples, [...Object.keys(tokens), ...Object.keys(byWidth[width])]);

    assert.equal(result.theme, theme);
    assert.deepEqual(result.tokens, { ...tokens, ...byWidth[width] }, "size tokens " + where);
    for (const [name, want] of Object.entries(expected)) {
      const got = result.cases[name];
      assert(got, `missing sample "${name}"`);
      assert.equal(got.height, 44, `${name}: one control height ${where}`);
      assert.equal(got.radius, "2px", `${name}: one radius ${where}`);
      assert.equal(got.size, want.size, `${name}: type size ${where}`);
      assert.equal(got.weight, want.weight, `${name}: weight ${where}`);
    }
    assert.equal(result.cases.board.radius, "2px", "board corner " + where);
    assert.deepEqual(result.welcome, { height: 44, size: "15px", weight: "650", radius: "2px" }, "Welcome link is the primary button " + where);
    assert.deepEqual(errors, []);
    await page.close();
    console.log("Design system holds", where);
  }
} finally { await browser.close(); server.close(); }
