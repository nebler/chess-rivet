import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp } from "node:fs/promises";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import puppeteer, { type Page } from "puppeteer-core";
import { importProfiles, makeFixtureClient, profiles } from "./server.ts";

const started = performance.now();
const output = resolve(process.env.CHESS_DEV_OUTPUT ?? ".data/dev");
await mkdir(output, { recursive: true });
const directory = await mkdtemp(join(output, "run-"));
const storage = join(directory, "storage");
await mkdir(storage);
process.env.CHESS_WEB_BUILD_DIR = join(directory, "web");
process.env.CHESS_PUZZLES_DIR = join(storage, "catalog");
const serving = process.argv.includes("--serve");
const token = randomBytes(18).toString("base64url");
const chrome = process.env.CHROME_PATH ??
  (process.platform === "darwin" ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : "/usr/bin/chromium");

async function build() {
  const child = spawn("pnpm", ["build:web"], { stdio: "inherit" });
  await new Promise<void>((complete, fail) => {
    child.once("error", fail);
    child.once("exit", (code) => code === 0 ? complete() : fail(new Error(`Web build exited with ${code}`)));
  });
}

let fixtures: Awaited<ReturnType<typeof makeFixtureClient>> | undefined;
let http: Awaited<ReturnType<typeof import("../../src/server/http.ts")["startHttpServer"]>> | undefined;
let browser: Awaited<ReturnType<typeof puppeteer.launch>> | undefined;
let screenshotCount = 0;
const stop = new AbortController();
const interrupt = () => stop.abort();
process.once("SIGINT", interrupt);
process.once("SIGTERM", interrupt);

try {
  const setup = await Promise.allSettled([
    build(),
    makeFixtureClient(storage).then((value) => { fixtures = value; }),
    ...(serving ? [] : [puppeteer.launch({
      executablePath: chrome, headless: true, handleSIGINT: false, handleSIGTERM: false,
    }).then((value) => { browser = value; })]),
  ]);
  for (const result of setup) if (result.status === "rejected") throw result.reason;
  console.log(`Built and seeded both profiles in ${((performance.now() - started) / 1000).toFixed(1)} s.`);
  stop.signal.throwIfAborted();
  const { startHttpServer } = await import("../../src/server/http.ts");
  http = await startHttpServer(fixtures!.client, { port: 0, ownerToken: token, enableNemesisGit: false });
  if (serving) {
    console.log(`Open ${http.url}/games · Username rapid30 or rapid1000 · Owner token ${token}`);
    console.log(`Import fixtures: ${Object.keys(importProfiles).join(", ")}`);
    console.log(`Storage: ${storage}\nPress Ctrl+C to stop.`);
    if (!stop.signal.aborted) await new Promise<void>((done) => stop.signal.addEventListener("abort", () => done(), { once: true }));
  } else {
    stop.signal.throwIfAborted();
    stop.signal.addEventListener("abort", () => { void browser?.close().catch(() => undefined); }, { once: true });
    // THEME=light (or a comma-separated list) limits the run; by default every theme is captured.
    const themes = (process.env.THEME ?? "light,dark").split(",").map((name) => name.trim()).filter(Boolean);
    const captures = themes.flatMap((theme) => [390, 1280].map((width) => ({ width, theme })));
    // Four seeded games carry the practice position, so at most four browsers grade it at once.
    const slots = 4;
    const job = async ({ width, theme }: { width: number; theme: string }, captureIndex: number) => {
      const context = await browser!.createBrowserContext();
      const page = await context.newPage();
      page.setDefaultTimeout(10_000);
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(String(error)));
      await page.setViewport({ width, height: width === 390 ? 844 : 900 });
      await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
      await page.evaluateOnNewDocument((name) => {
        try { localStorage.setItem("chess-rivet:theme", name); } catch { /* Storage is optional. */ }
      }, theme);
      const click = async (selector: string, label: string) => {
        const clicked = await page.$$eval(selector, (items, text) => {
          const item = items.find((element) => element.textContent?.trim() === text);
          if (!(item instanceof HTMLElement) || item.matches(":disabled")) return false;
          item.click();
          return true;
        }, label);
        assert(clicked, `Could not activate ${label}`);
      };
      const open = async (path: string) => {
        const response = await page.goto(http!.url + path, { waitUntil: "load" });
        assert.equal(response?.status(), 200, path);
      };
      const captureFor = async (player: string) => {
        const target = join(directory, "shots", theme, player, String(width));
        await mkdir(target, { recursive: true });
        return async (name: string) => {
          assert(await page.evaluate(async () => {
            await document.fonts.ready;
            return document.documentElement.scrollWidth <= innerWidth;
          }), `${name} overflows at ${width}px`);
          assert.deepEqual(errors, [], `${name} raised a browser error`);
          await page.screenshot({ path: join(target, `${name}.png`), fullPage: true, optimizeForSpeed: true });
          screenshotCount++;
        };
      };
      try {
        for (const player of Object.keys(profiles)) {
          const capture = await captureFor(player);

          if (page.url() !== "about:blank") await page.evaluate(() => sessionStorage.clear());
          await open("/");
          await page.waitForSelector(".welcome-position .an-stage");
          await capture("welcome");
          await open("/games");
          await capture("sign-in");
          await page.$eval("[name=player]", (node, value) => { (node as HTMLInputElement).value = value; }, player);
          await page.$eval("[name=token]", (node, value) => { (node as HTMLInputElement).value = value; }, token);
          await page.click("#login button");
          await page.waitForSelector(".import-summary progress");
          await page.waitForSelector(".latest-review");
          assert.match(await page.$eval(".latest-review", (node) => node.textContent ?? ""), /Turning point/);
          await capture("import");
          await page.waitForFunction(() => document.querySelector(".import-summary h2")?.textContent === "Chess.com history", { polling: 100 });
          await capture("games");
          const entries = await page.$$(".game-row");
          assert.equal(entries.length, 12);
          assert.equal(await page.$eval(".import-counts dd", (node) => node.textContent),
            new Intl.NumberFormat().format(profiles[player as keyof typeof profiles]));
          await click(".game-pagination button", "Next");
          await page.waitForFunction(() => document.querySelector(".game-pagination")?.textContent?.startsWith("13–24"), { polling: 100 });

          await open("/drills");
          await page.waitForSelector(".puzzle-board");
          await capture("puzzles");

          await open("/timeline");
          await page.waitForSelector(".report-moment");
          assert(await page.$eval(".report-moment", (moment) => {
            const heading = moment.querySelector(".moment-heading");
            const board = moment.querySelector(".report-board");
            const practice = moment.querySelector(".moment-copy .review-link");
            if (!heading || !board || !practice) return false;
            const boardRect = board.getBoundingClientRect();
            return Boolean(heading.compareDocumentPosition(board) & Node.DOCUMENT_POSITION_FOLLOWING) &&
              Boolean(board.compareDocumentPosition(practice) & Node.DOCUMENT_POSITION_FOLLOWING) &&
              (innerWidth > 650 || boardRect.width >= 300 && boardRect.bottom <= practice.getBoundingClientRect().top);
          }), "Expected the lesson heading, board, and practice link in reading order");
          await capture("game-review");

          await open("/timeline?gameId=chesscom%3Alive%2F190000000001");
          await page.waitForSelector(".review-insights li");
          assert.equal(await page.$(".report-moment"), null);
          await capture("game-review-without-moment");

          // Each viewport grades a different copy of the position, preserving
          // the real attempt writes while the browser contexts run in parallel.
          const index = [0, 6, 18, 24][captureIndex % slots]!;
          await open(`/timeline?gameId=chesscom%3Alive%2F${190000000000 + index}`);
          await page.waitForSelector(".report-moment a");
          await click(".report-moment a", "Practice this position");
          await page.waitForSelector(".puzzle-board .board.playable");
          await page.click('[data-square="g7"]');
          await page.click('[data-square="g6"]');
          await page.waitForSelector(".puzzle-primary:enabled");
          await click(".puzzle-primary", "Play g6");
          await page.waitForSelector(".puzzle-explanation");
          assert(await page.evaluate(() => {
            const explanation = document.querySelector(".puzzle-explanation");
            const replay = document.querySelector(".puzzle-replay");
            return Boolean(explanation?.firstElementChild?.matches(".puzzle-candidate") &&
              explanation.firstElementChild.textContent?.startsWith("g6 blocks the route to f7, preventing Qxf7#") &&
              explanation.querySelector(".puzzle-game-move")?.textContent?.startsWith("In the game you played Nf6") && replay &&
              explanation.getBoundingClientRect().bottom <= replay.getBoundingClientRect().top);
          }));
          await capture("puzzle-review");

          await open("/rematch");
          await page.waitForSelector(".rematch .board");
          await capture("rematch");
          await click(".rematch-score button", "White");
          await page.waitForSelector(".rematch .board.playable");
          await capture("rematch-playing");

          await open("/progress");
          await page.waitForSelector(".progress-grid");
          assert.match(await page.$eval(".trend-current-summary", (node) => node.textContent ?? ""), /Week to date.*reviewed.*mistakes?.*per game/);
          await capture("progress");
          await open("/nemesis");
          await waitForView(page);
          await capture("nemesis");
        }
        const importTitles = {
          not_started: "Ready to import",
          discovering: "Importing from Chess.com",
          index_error: "Couldn’t load Chess.com archives",
          empty: "No games found",
        } as const;
        for (const [player, status] of Object.entries(importProfiles)) {
          const capture = await captureFor(player);
          await page.evaluate((credentials) => {
            sessionStorage.setItem("chess-rivet:owner", JSON.stringify(credentials));
          }, { player, token });
          await open("/games");
          await page.waitForSelector(".import-summary h2");
          await page.waitForSelector(".game-history [role=status]");
          assert.equal(await page.$eval(".import-summary h2", (node) => node.textContent), importTitles[status]);
          if (status === "discovering" || status === "index_error") {
            const response = await page.waitForResponse((response) =>
              response.url().endsWith(`/players/${player}/import-progress`));
            assert.equal((await response.json()).discoveryStatus, status);
          }
          if (status === "index_error") {
            assert.match(await page.$eval(".import-summary", (node) => node.textContent ?? ""), /HTTP 503.*Next retry at/);
          }
          await capture("import");
        }
      } finally {
        await context.close();
      }
    };
    for (let start = 0; start < captures.length; start += slots) {
      const results = await Promise.allSettled(captures.slice(start, start + slots).map((capture, i) => job(capture, start + i)));
      for (const result of results) if (result.status === "rejected") throw result.reason;
    }
  }
} finally {
  const closing = await Promise.allSettled([browser?.close(), http?.close()]);
  await fixtures?.close();
  for (const result of closing) if (result.status === "rejected") throw result.reason;
  process.removeListener("SIGINT", interrupt);
  process.removeListener("SIGTERM", interrupt);
}

if (screenshotCount) {
  console.log(`Captured ${screenshotCount} screenshots in ${((performance.now() - started) / 1000).toFixed(1)} s.`);
  console.log(join(directory, "shots"));
}

async function waitForView(page: Page) {
  const element = await page.waitForSelector(".owner-frame");
  const frame = await element?.contentFrame();
  await frame?.waitForSelector("main h1");
  await page.waitForFunction(() => Number.parseFloat(document.querySelector<HTMLIFrameElement>(".owner-frame")?.style.height ?? "") > 0,
    { polling: 50 });
}
