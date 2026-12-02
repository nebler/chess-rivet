import childProcess, { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { syncBuiltinESMExports } from "node:module";
import { arch, cpus, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createClient } from "rivetkit/client";

const player = "nonschi";
const token = "any";
const self = fileURLToPath(import.meta.url);
const [mode, input, limitArg, budgetArg] = process.argv.slice(2);

if (mode === "serve") {
  const spawnProcess = childProcess.spawn;
  childProcess.spawn = function (file, ...args) {
    const child = spawnProcess(file, ...args);
    if (file !== process.env.STOCKFISH_PATH) return child;
    const write = child.stdin.write.bind(child.stdin);
    child.stdin.write = (command, ...args) => {
      if (String(command).startsWith("go ")) {
        console.log(JSON.stringify({ scaleSearch: String(command).trim() }));
      }
      return write(command, ...args);
    };
    return child;
  };
  syncBuiltinESMExports();
  const { startProductionServer } = await import(pathToFileURL(resolve("src/server/main.ts")).href);
  await startProductionServer();
} else if (mode === "snapshot") {
  const pub = "https://api.chess.com/pub";
  const get = async (url) => {
    const res = await fetch(url, {
      headers: { "User-Agent": "chess-rivet/0.1" },
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) throw Error(`Chess.com responded ${res.status} for ${url}`);
    return res.json();
  };
  const { archives } = await get(`${pub}/player/${player}/games/archives`);
  const months = {};
  for (const url of archives.toReversed()) {
    await wait(350);
    months[url.slice(-7)] = (await get(url)).games;
  }
  await writeFile(input, JSON.stringify(months));
  console.log(JSON.stringify({ archives: archives.length, rawGames: Object.values(months).flat().length }));
} else {
  if (!["live", "replay", "inspect", "resume"].includes(mode)) {
    throw Error("Use snapshot FILE, live EXPECTED [BUDGET_MS], replay FILE [GAMES] [BUDGET_MS], inspect STORAGE, or resume STORAGE EXPECTED [BUDGET_MS]");
  }
  const dir = await mkdtemp(join(tmpdir(), "chess-scale-"));
  const storage = ["inspect", "resume"].includes(mode) ? resolve(input) : join(dir, "storage");
  const started = Date.now();
  const limit = Number(mode === "live" ? input : limitArg);
  const budgetMs = Number((mode === "live" ? limitArg : budgetArg) ??
    (mode === "resume" ? 120_000 : 14_400_000));
  let replay;
  let child;
  let exited;
  const observed = new Set();
  const searchCounts = {};
  const peakRssKiB = {};
  let interrupted = false;
  const interrupt = () => { interrupted = true; };
  process.once("SIGINT", interrupt);
  process.once("SIGTERM", interrupt);

  async function listen(server) {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    return server.address().port;
  }

  function sampleProcesses() {
    const rows = execFileSync("ps", ["-axo", "pid=,ppid=,rss=,comm="], { encoding: "utf8" });
    const parsed = rows.trim().split("\n").map((row) => {
      const [pid, parent, rss, ...command] = row.trim().split(/\s+/);
      return { pid: Number(pid), parent: Number(parent), rss: Number(rss), name: command.join(" ").split("/").at(-1) };
    });
    observed.add(child.pid);
    const rssByName = {};
    for (const row of parsed) {
      if (row.pid !== child.pid && !observed.has(row.parent)) continue;
      observed.add(row.pid);
      rssByName[row.name] = (rssByName[row.name] ?? 0) + row.rss;
    }
    for (const [name, rss] of Object.entries(rssByName)) {
      peakRssKiB[name] = Math.max(peakRssKiB[name] ?? 0, rss);
    }
    peakRssKiB.total = Math.max(peakRssKiB.total ?? 0, Object.values(rssByName).reduce((a, b) => a + b, 0));
  }

  try {
    let baseUrl;
    let expected = limit;
    if (mode === "replay") {
      const snapshot = JSON.parse(await readFile(input, "utf8"));
      const all = Object.values(snapshot).flat().filter((g) => g.rules === "chess" && g.pgn)
        .sort((a, b) => b.end_time - a.end_time);
      const games = Number.isFinite(limit) ? all.slice(0, limit) : all;
      expected = new Set(games.map((game) => game.url)).size;
      replay = createServer((req, res) => {
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(req.url.endsWith("/archives")
          ? { archives: [`${baseUrl}/player/${player}/games/2026/08`] }
          : { games }));
      });
      baseUrl = `http://127.0.0.1:${await listen(replay)}/pub`;
    }
    const portServer = createServer();
    const enginePort = await listen(portServer);
    await new Promise((done) => portServer.close(done));
    const env = {
      ...process.env,
      CHESS_PLAYER: player,
      CHESS_OWNER_TOKEN: token,
      MAIA_WEIGHTS_DIR: process.env.MAIA_WEIGHTS_DIR ?? join(process.env.HOME, ".local/share/chess-rivet/maia"),
      PORT: "0",
      RIVET_ENGINE_PORT: String(enginePort),
      RIVETKIT_STORAGE_PATH: storage,
      CHESS_POLL_INTERVAL_MS: "3600000",
      STOCKFISH_PATH: execFileSync("realpath", [process.env.STOCKFISH_PATH ?? execFileSync("which", ["stockfish"], { encoding: "utf8" }).trim()], { encoding: "utf8" }).trim(),
    };
    delete env.RIVET_ENDPOINT;
    delete env.CHESSCOM_BASE_URL;
    if (baseUrl) env.CHESSCOM_BASE_URL = baseUrl;
    child = spawn(process.execPath, ["--import", "tsx", self, "serve"], { env, stdio: ["ignore", "pipe", "inherit"] });
    exited = once(child, "exit");
    const lines = createInterface({ input: child.stdout });
    const { httpUrl: http, rivetEndpoint } = await Promise.race([
      new Promise((ready) => lines.on("line", (line) => {
        if (line.startsWith('{"event":"chess-rivet.started"')) ready(JSON.parse(line));
        if (line.startsWith('{"scaleSearch":')) {
          const key = JSON.parse(line).scaleSearch.split(" searchmoves ")[0];
          searchCounts[key] = (searchCounts[key] ?? 0) + 1;
        }
      })),
      exited.then(([code]) => { throw Error(`Server exited during startup (${code})`); }),
      wait(30_000, undefined, { ref: false }).then(() => { throw Error("Server startup timed out"); }),
    ]);
    console.log(JSON.stringify({ phase: "start", mode, dir, expected, startupMs: Date.now() - started, arch: arch(), cpu: cpus()[0]?.model, node: process.version }));
    if (mode === "inspect") {
      console.log(JSON.stringify({ phase: "inspection", sqlite: await readSqlite(rivetEndpoint, true) }));
    } else {
      const headers = { Authorization: `Bearer ${token}` };
      const api = `${http}/api/players/${player}`;
      const pollAt = Date.now();
      const poll = mode === "resume"
        ? Promise.resolve({})
        : fetch(`${api}/poll`, { method: "POST", headers, signal: AbortSignal.timeout(45_000) })
          .then(async (res) => { if (!res.ok) throw Error(`Poll HTTP ${res.status}`); return res.json(); });
      poll.catch(() => {});
      let last = 0;
      let lastFound = 0;
      let archiveFinishedMs;
      let firstInsightMs;
      let status;
      let completed = 0;
      let initial;
      const stopAfter = Number(process.env.SCALE_STOP_AFTER ?? expected);
      const milestones = mode === "live" ? [0, 50, 100, 200, 500] : [];
      while (!interrupted && Date.now() - pollAt < budgetMs) {
        const response = await fetch(`${api}/status`, { headers, signal: AbortSignal.timeout(10_000) });
        if (!response.ok) throw Error(`Status HTTP ${response.status}`);
        status = await response.json();
        initial ??= status.counts;
        sampleProcesses();
        const elapsedMs = Date.now() - pollAt;
        completed = status.counts.reviewsCompleted;
        if (firstInsightMs === undefined) {
          const commit = status.timeline.findLast((entry) => entry.step === "reviewCommitted" && entry.at >= pollAt);
          if (commit) firstInsightMs = commit.at - pollAt;
        }
        if (archiveFinishedMs === undefined && status.counts.games >= expected) archiveFinishedMs = elapsedMs;
        if (completed !== last || status.counts.games !== lastFound || !last && elapsedMs < 2_000) {
          console.log(JSON.stringify({ elapsedMs, ...status.counts, searchCounts, peakRssKiB }));
          last = completed;
          lastFound = status.counts.games;
        }
        const milestone = milestones[0];
        if (process.env.SCALE_SQLITE === "1" && archiveFinishedMs !== undefined &&
            milestone !== undefined && completed >= milestone) {
          milestones.shift();
          console.log(JSON.stringify({ phase: "milestone", completed, elapsedMs, searchCounts, peakRssKiB,
            sqlite: await readSqlite(rivetEndpoint, completed > 0) }));
        }
        if (status.counts.games >= expected && completed + status.counts.reviewsFailed >= stopAfter) break;
        await wait(1_000);
      }
      const { imported, indexError, rateLimited } = await poll;
      const elapsedMs = Date.now() - pollAt;
      const sqlite = process.env.SCALE_SQLITE === "1"
        ? await readSqlite(rivetEndpoint, completed > 0) : undefined;
      let clone;
      if (completed) {
        const cloneDir = join(dir, "nemesis");
        try {
          execFileSync("git", ["-c", `http.extraHeader=Authorization: Bearer ${token}`, "clone", "--quiet",
            `${http}/nemesis/${player}.git`, cloneDir], { timeout: 45_000 });
          clone = {
            commits: Number(execFileSync("git", ["-C", cloneDir, "rev-list", "--count", "HEAD"], { encoding: "utf8" })),
            tip: execFileSync("git", ["-C", cloneDir, "rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
            objectStorage: await storageBytes(join(cloneDir, ".git", "objects")),
          };
        } catch (error) {
          clone = { error: error.message };
        }
      }
      console.log(JSON.stringify({ phase: "result", elapsedMs, firstInsightMs, archiveFinishedMs, firstPollImported: imported, indexError, rateLimited,
        expected, searchCounts, peakRssKiB, sqlite, clone, initial, counts: status?.counts }));
      if (mode === "resume") {
        if (completed <= (initial?.reviewsCompleted ?? 0) || status?.counts.games !== expected ||
            status.counts.reviewsFailed !== initial.reviewsFailed) process.exitCode = 1;
      } else if (completed < stopAfter || status?.counts.games !== expected || status.counts.reviewsFailed > 0) {
        process.exitCode = 1;
      }
    }
  } finally {
    if (child) {
      sampleProcesses();
      child.kill("SIGTERM");
      const result = await Promise.race([exited, wait(18_000, undefined, { ref: false }).then(() => null)]);
      if (!result) {
        for (const pid of observed) {
          try { process.kill(pid, "SIGKILL"); } catch (error) { if (error.code !== "ESRCH") throw error; }
        }
        await exited;
      }
      const survivors = [...observed].filter((pid) => {
        try { process.kill(pid, 0); return true; } catch { return false; }
      });
      console.log(JSON.stringify({ phase: "shutdown", result, survivors, storage: await storageBytes(storage) }));
      if (survivors.length) process.exitCode = 1;
    }
    if (replay) await new Promise((done) => replay.close(done));
    if (!process.env.SCALE_KEEP_STORAGE) await rm(dir, { recursive: true, force: true });
  }
}

async function storageBytes(dir) {
  const files = await readdir(dir, { recursive: true }).catch((error) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  let logicalBytes = 0;
  let allocatedBytes = 0;
  let fileCount = 0;
  for (const name of files) {
    const info = await stat(join(dir, name));
    if (!info.isFile()) continue;
    logicalBytes += info.size;
    allocatedBytes += info.blocks * 512;
    fileCount++;
  }
  return { logicalBytes, allocatedBytes, fileCount };
}


async function readSqlite(endpoint, includeGrove) {
  const client = createClient({ endpoint });
  try {
    return {
      bank: await client.mistakeBank.getOrCreate([player]).getStorageStats(),
      grove: includeGrove ? await client.nemesis.getOrCreate([player]).getStorageStats(token) : null,
    };
  } finally {
    await client.dispose();
  }
}
