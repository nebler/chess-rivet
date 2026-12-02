import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp } from "node:fs/promises";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import puppeteer, { type Page } from "puppeteer-core";
import { makeFixtureClient, profiles } from "./server.ts";

const started = performance.now();
const output = resolve(process.env.CHESS_DEV_OUTPUT ?? ".data/dev");
await mkdir(output, { recursive: true });
const directory = await mkdtemp(join(output, "run-"));
const storage = join(directory, "storage");
await mkdir(storage);
process.env.CHESS_WEB_BUILD_DIR = join(directory, "web");
process.env.CHESS_PUZZLES_DIR = join(storage, "catalog");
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
const stop = new AbortController();
const interrupt = () => stop.abort();
process.once("SIGINT", interrupt);
process.once("SIGTERM", interrupt);

try {
  const setup = await Promise.allSettled([
    build(),
    makeFixtureClient(storage).then((value) => { fixtures = value; }),
  ]);
  for (const result of setup) if (result.status === "rejected") throw result.reason;
  const { startHttpServer } = await import("../../src/server/http.ts");
  http = await startHttpServer(fixtures!.client, { port: 0, ownerToken: token, enableNemesisGit: false });
  if (process.argv.includes("--serve")) {
    console.log(`Open ${http.url}/drills · Username rapid30 or rapid1000 · Owner token ${token}`);
    console.log(`Storage: ${storage}\nPress Ctrl+C to stop.`);
    if (!stop.signal.aborted) await new Promise<void>((done) => stop.signal.addEventListener("abort", () => done(), { once: true }));
  } else {
    stop.signal.throwIfAborted();
    browser = await puppeteer.launch({ executablePath: chrome, headless: true, handleSIGINT: false, handleSIGTERM: false });
    stop.signal.addEventListener("abort", () => { void browser?.close(); }, { once: true });
    const captures = [390, 1280].flatMap((width) => ["light", "dark"].map((theme) => ({ width, theme })));
    const jobs = captures.map(async ({ width, theme }) => {
      const context = await browser!.createBrowserContext();
      const page = await context.newPage();
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(String(error)));
      await page.setViewport({ width, height: width === 390 ? 844 : 900 });
      await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: theme },
        { name: "prefers-reduced-motion", value: "reduce" }]);
      try {
        for (const player of Object.keys(profiles)) {
          const target = join(directory, "shots", player, `${width}-${theme}`);
          await mkdir(target, { recursive: true });
          const open = async (path: string) => {
            const response = await page.goto(http!.url + path, { waitUntil: "load" });
            assert.equal(response?.status(), 200, path);
          };
          const capture = async (name: string) => {
            await page.evaluate(() => document.fonts.ready.then(() => undefined));
            assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
              `${name} overflows at ${width}px`);
            assert.deepEqual(errors, [], `${name} raised a browser error`);
            await page.screenshot({ path: join(target, `${name}.png`), fullPage: true });
          };

          await open("/drills");
          await page.evaluate(() => sessionStorage.clear());
          await page.reload({ waitUntil: "load" });
          await capture("sign-in");
          await page.locator("[name=player]").fill(player);
          await page.locator("[name=token]").fill(token);
          await page.click("#login button");
          await page.waitForSelector(".puzzle-board");
          await capture("puzzles");

          await open("/rematch");
          await page.waitForSelector(".rematch .board");
          await capture("rematch");
          await page.locator("::-p-text(White)").click();
          await page.waitForSelector(".rematch .board.playable");
          await capture("rematch-playing");

          await open("/progress");
          await page.waitForSelector(".progress-grid");
          await capture("progress");
          for (const path of ["/nemesis", "/timeline"]) {
            await open(path);
            await waitForView(page);
            await capture(path.slice(1));
          }
        }
      } finally {
        await context.close();
      }
    });
    const results = await Promise.allSettled(jobs);
    for (const result of results) if (result.status === "rejected") throw result.reason;
    console.log(`Captured ${captures.length * Object.keys(profiles).length * 7} screenshots in ${((performance.now() - started) / 1000).toFixed(1)} s.`);
    console.log(join(directory, "shots"));
  }
} finally {
  await browser?.close();
  await http?.close();
  await fixtures?.close();
  process.removeListener("SIGINT", interrupt);
  process.removeListener("SIGTERM", interrupt);
}

async function waitForView(page: Page) {
  const element = await page.waitForSelector(".owner-frame");
  const frame = await element?.contentFrame();
  await frame?.waitForSelector("main h1");
}
