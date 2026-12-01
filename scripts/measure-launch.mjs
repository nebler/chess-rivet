import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createServer as createSocket } from "node:net";
import { arch, cpus, release, tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as wait } from "node:timers/promises";
import { randomBytes } from "node:crypto";

const runs = Number(process.argv[2] ?? 5);
if (!Number.isSafeInteger(runs) || runs < 1) throw Error("Run count must be a positive integer");
const player = "nebleroni";
const upstream = "https://api.chess.com/pub";
const target = "188158699936";
const seed = "188406794590";
const live = process.env.LAUNCH_LIVE === "1";
const output = process.env.LAUNCH_OUTPUT;
const interval = live ? 20_000 : 8_000;
const budget = 120_000;
const token = randomBytes(24).toString("hex");
const headers = { Authorization: `Bearer ${token}` };
const archive = await fetch(`${upstream}/player/${player}/games/2026/11`, { signal: AbortSignal.timeout(15_000) });
if (!archive.ok) throw Error(`Chess.com archive HTTP ${archive.status}`);
const observedOnChessComAt = Date.now();
const { games } = await archive.json();
function findGame(id) {
  const match = games.find((game) => game.url.endsWith(`/${id}`));
  if (!match) throw Error(`Game ${id} is missing from the archive`);
  return match;
}
const selected = [findGame(seed), findGame(target)];

async function port() {
  const socket = createSocket();
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  const { port } = socket.address();
  await new Promise((resolve) => socket.close(resolve));
  return port;
}

function processes(pid) {
  const rows = execFileSync("ps", ["-axo", "pid=,ppid=,rss=,comm="], { encoding: "utf8" }).trim().split("\n");
  return rows.map((row) => row.trim().split(/\s+/, 4))
    .filter(([id, parent]) => Number(id) === pid || Number(parent) === pid)
    .map(([id, , rss, command]) => ({ pid: Number(id), rssKiB: Number(rss), command }));
}

console.log(JSON.stringify({
  host: `${process.platform} ${release()} ${arch()} ${cpus()[0]?.model}`,
  node: process.version, git: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
  interval, sliceSize: 12, mode: live ? "live" : "controlled archive replay", observedOnChessComAt,
}));
for (let run = 1; run <= runs; run++) {
  const dir = await mkdtemp(join(tmpdir(), "chess-launch-"));
  let replay;
  let stage = 1;
  let archiveVisibleAt;
  let archiveRequestAt;
  if (!live) {
    replay = createServer((req, res) => {
      res.setHeader("content-type", "application/json");
      if (req.url.endsWith("/archives")) {
        res.end(JSON.stringify({ archives: [`http://127.0.0.1:${replay.address().port}/pub/player/${player}/games/2026/11`] }));
      } else {
        if (stage === 2) archiveRequestAt ??= Date.now();
        res.end(JSON.stringify({ games: selected.slice(0, stage) }));
      }
    });
    replay.listen(0, "127.0.0.1");
    await once(replay, "listening");
  }
  const enginePort = await port();
  const env = { ...process.env, PORT: "0", RIVET_ENGINE_PORT: String(enginePort),
    RIVETKIT_STORAGE_PATH: join(dir, "storage"), CHESS_OWNER_TOKEN: token, CHESS_PLAYER: player,
    CHESS_POLL_INTERVAL_MS: String(interval), CHESS_REVIEW_SLICE_SIZE: "12" };
  delete env.RIVET_ENDPOINT;
  delete env.CHESSCOM_BASE_URL;
  if (replay) env.CHESSCOM_BASE_URL = `http://127.0.0.1:${replay.address().port}/pub`;

  const child = spawn(process.execPath, ["--import", "tsx", "src/server/main.ts"],
    { env, stdio: ["ignore", "pipe", "inherit"] });
  const exited = once(child, "exit");
  const lines = createInterface({ input: child.stdout });
  let httpUrl;
  const rss = {};
  try {
    httpUrl = await Promise.race([
      new Promise((resolve) => lines.on("line", (line) => {
        if (process.env.LAUNCH_VERBOSE) console.error(line);
        if (line.startsWith('{"event":"chess-rivet.started"')) resolve(JSON.parse(line).httpUrl);
      })),
      exited.then(([code]) => { throw Error(`Server exited during startup (${code})`); }),
      wait(30_000, undefined, { ref: false }).then(() => { throw Error("Server startup timed out"); }),
    ]);
    const api = `${httpUrl}/api/players/${player}`;
    async function read(route) {
      const response = await fetch(api + route, { headers, signal: AbortSignal.timeout(10_000) });
      return response.ok ? response.json() : null;
    }
    async function completed(id) {
      const deadline = Date.now() + budget;
      while (Date.now() < deadline) {
        const result = await read(`/review?gameId=chesscom:live/${id}`);
        for (const { command, rssKiB } of processes(child.pid)) {
          const label = command.split("/").pop();
          rss[label] = Math.max(rss[label] ?? 0, rssKiB);
        }
        if (result?.review?.phase === "completed") return result;
        await wait(500);
      }
      throw Error(`Review ${id} did not complete`);
    }
    if (!live) {
      await completed(seed);
      if (output && run === 1) {
        execFileSync("git", ["-c", `http.extraHeader=Authorization: Bearer ${token}`,
          "clone", `${httpUrl}/nemesis/${player}.git`, output], { stdio: ["ignore", "ignore", "ignore"] });
        execFileSync("git", ["-C", output, "tag", "before-demo"]);
      }
      stage = 2;
      archiveVisibleAt = Date.now();
    } else {
      // No owner API calls during the first scheduled interval.
      await wait(interval + 3_000);
    }
    if (live) {
      const status = await read("/status");
      const poll = status?.timeline?.find(({ step }) => step === "poll");
      if (!poll) throw Error("No stored poll after the disconnected interval");
      console.log(JSON.stringify({ run, scheduledPoll: poll, counts: status.counts }));
      continue;
    }
    const result = await completed(target);
    const reviewAt = result.timeline.find(({ step }) => step === "reviewCommitted")?.at;
    const commit = result.timeline.find(({ step }) => step === "nemesisCommit");
    if (output && run === 1 && !live) {
      execFileSync("git", ["-C", output, "-c", `http.extraHeader=Authorization: Bearer ${token}`, "pull", "--ff-only"],
        { stdio: ["ignore", "ignore", "ignore"] });
      const clonedTip = execFileSync("git", ["-C", output, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
      if (clonedTip !== commit?.ref) throw Error("Clone tip differs from recorded publication");
      for (const name of ["timeline", "nemesis"]) {
        const url = `${api}/views/${name}${name === "timeline" ? `?gameId=chesscom:live/${target}` : ""}`;
        const response = await fetch(url, { headers });
        if (!response.ok) throw Error(`Export ${name} returned HTTP ${response.status}`);
        await writeFile(join(output, `${name}.html`), await response.text());
      }
    }
    console.log(JSON.stringify({
      run, archiveVisibleAt, archiveRequestAt, importedAt: result.game.importedAt, reviewAt,
      nemesisRecordedAt: commit?.at, hash: commit?.ref, steps: result.review.totalSteps,
      moments: result.moments.length, reviewMsFromImport: reviewAt - result.game.importedAt,
      rssPeakKiB: rss,
    }));
  } finally {
    const before = processes(child.pid);
    child.kill("SIGTERM");
    const result = await Promise.race([exited, wait(20_000, undefined, { ref: false }).then(() => null)]);
    if (!result) {
      child.kill("SIGKILL");
      await exited;
    }
    console.log(JSON.stringify({ run, shutdown: result, survivingProcesses: before.filter(({ pid }) => {
      try { process.kill(pid, 0); return true; } catch { return false; }
    }) }));
    if (replay) await new Promise((resolve) => replay.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
}
