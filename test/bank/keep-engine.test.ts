import { execFileSync, spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { engineCommand } from "../../src/server/keep-engine.ts";
import { freePort } from "./rivet-harness.ts";

function enginePids(storage: string) {
  return execFileSync("ps", ["-axww", "-o", "pid=,command="], { encoding: "utf8", maxBuffer: 4 * 1024 * 1024 })
    .split("\n").flatMap(line => {
      const match = /^\s*(\d+)\s+\S*rivet-engine --config (.*)$/.exec(line);
      return match?.[2]!.includes(storage) ? [Number(match[1])] : [];
    });
}

describe("keeping the Rivet engine running", () => {
  it("reads how RivetKit started it, with spaces in paths and values", () => {
    expect(engineCommand("/a b/rivet-engine --config /my data/config.json HOME=/x RIVET__GUARD__PORT=1 RIVET__A__PATH=/my data/x SSL_CERT_FILE=/c.pem NOTE=a b\n")).toEqual({
      file: "/a b/rivet-engine", args: ["--config", "/my data/config.json"],
      env: { RIVET__GUARD__PORT: "1", RIVET__A__PATH: "/my data/x", SSL_CERT_FILE: "/c.pem" },
    });
    expect(engineCommand("node server.js")).toBeNull();
  });

  it("answers while starting, starts a stopped engine again, and leaves nothing behind", async () => {
    const storage = await mkdtemp(join(tmpdir(), "chess-keep-"));
    const [port, enginePort] = [await freePort(), await freePort()];
    const child = spawn(process.execPath, ["--import", "tsx", "src/server/main.ts"], {
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env, PORT: String(port), RIVET_ENGINE_PORT: String(enginePort), RIVETKIT_STORAGE_PATH: storage,
        CHESS_RIVET_ANALYSIS_CACHE: join(storage, "analysis"), CHESS_STUDY_DIR: join(storage, "studies"),
        CHESS_PLAYER: "tester", CHESS_OWNER_TOKEN: "keep", CHESSCOM_BASE_URL: "http://127.0.0.1:9", RIVET_LOG_LEVEL: "error",
      },
    });
    let output = "";
    child.stdout.on("data", chunk => { output += chunk; });
    child.stderr.on("data", chunk => { output += chunk; });
    const progress = () => fetch(`http://127.0.0.1:${port}/api/players/tester/progress`, { headers: { authorization: "Bearer keep" } });
    try {
      await expect.poll(() => progress().then(r => r.status, () => 0), { timeout: 40_000, message: output }).toBe(200);
      // The request above was waiting before the server was ready.
      const [first] = enginePids(storage);
      expect(first).toBeGreaterThan(0);
      process.kill(first!, "SIGKILL");
      expect((await progress()).status, output).toBe(200);
      const [second, ...more] = enginePids(storage);
      expect(second).not.toBe(first);
      expect(more).toEqual([]);
      const exit = new Promise(resolve => child.once("exit", resolve));
      child.kill("SIGTERM");
      await exit;
      expect(enginePids(storage)).toEqual([]);
    } finally {
      child.kill("SIGKILL");
      for (const pid of enginePids(storage)) process.kill(pid, "SIGKILL");
      await rm(storage, { recursive: true, force: true, maxRetries: 5 });
    }
  }, 90_000);
});
