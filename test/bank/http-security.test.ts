import { afterEach, describe, expect, it, vi } from "vitest";
import type { Client } from "rivetkit";
import type { ChessRegistry } from "../../src/registry.ts";
import { startHttpServer, type RunningHttpServer } from "../../src/server/http.ts";
import { startProductionServer } from "../../src/server/main.ts";
import { searchable } from "../../src/engines/position.ts";

const ownerToken = "security-test-key";
const bearer = { authorization: `Bearer ${ownerToken}` };
let running: RunningHttpServer | undefined;
afterEach(async () => { await running?.close(); running = undefined; vi.restoreAllMocks(); });

async function serve(bank: Record<string, unknown> = {}) {
  const actors: string[] = [];
  const get = (kind: string) => (key: string[]) => {
    actors.push(kind + ":" + key[0]);
    return { fetch: async () => new Response("refs", { status: 200 }), ...bank };
  };
  const client = {
    mistakeBank: { getOrCreate: get("bank"), get: get("bank") }, nemesis: { get: get("nemesis") }, match: { getOrCreate: get("match"), get: get("match") },
  } as unknown as Client<ChessRegistry>;
  running = await startHttpServer(client, { port: 0, ownerToken });
  return { url: running.url, actors };
}

describe("a server that strangers can reach", () => {
  it("does not touch an actor for a Git request without the key, whatever name it asks for", async () => {
    const { url, actors } = await serve();
    const basic = (key: string) => ({ authorization: "Basic " + Buffer.from("x:" + key).toString("base64") });
    for (const headers of [{}, basic("wrong"), { authorization: "Bearer wrong" }]) {
      for (const [path, method] of [["info/refs?service=git-upload-pack", "GET"], ["git-upload-pack", "POST"]]) {
        const answer = await fetch(`${url}/nemesis/anna.git/${path}`, { method: method!, headers });
        expect(answer.status).toBe(401);
        expect(answer.headers.get("www-authenticate")).toMatch(/^Basic/);
      }
    }
    expect(actors).toEqual([]);
    for (const headers of [basic(ownerToken), bearer]) {
      expect((await fetch(`${url}/nemesis/anna.git/info/refs?service=git-upload-pack`, { headers })).status).toBe(200);
    }
    expect(actors).toEqual(["nemesis:anna", "nemesis:anna"]);
  });

  it("lets nobody keep, include or guess the type of an answer, and allows no other site", async () => {
    const { url } = await serve({ getStatus: async () => ({ ok: true }) });
    for (const headers of [{}, bearer]) {
      const answer = await fetch(url + "/status", { headers: { ...headers, origin: "https://elsewhere.example" } });
      expect(answer.headers.get("cache-control")).toBe("no-store");
      expect(answer.headers.get("x-content-type-options")).toBe("nosniff");
      expect(answer.headers.get("cross-origin-resource-policy")).toBe("same-origin");
      expect(answer.headers.get("access-control-allow-origin")).toBeNull();
    }
  });

  it("answers a mistyped address with a page and a way on, and a program with JSON", async () => {
    const { url, actors } = await serve();
    const page = await fetch(url + "/gmaes", { headers: { accept: "text/html,*/*" } });
    expect([page.status, page.headers.get("content-type")]).toEqual([404, "text/html; charset=utf-8"]);
    expect(await page.text()).toContain('<a href="/">');
    const call = await fetch(url + "/api/players/anna/games", { headers: { accept: "text/html" } });
    expect([call.status, await call.json()]).toEqual([401, { error: "Unauthorized" }]);
    expect(actors).toEqual([]);
  });

  it("says in the log what failed without the player's name, and nothing to the visitor", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { url } = await serve({ getStatus: async () => { throw new Error("disk is full"); } });
    const answer = await fetch(url + "/api/players/anna/status?secret=1", { headers: bearer });
    expect([answer.status, await answer.json()]).toEqual([500, { error: "Internal server error" }]);
    const line = String(log.mock.calls[0]![0]);
    expect(line).toContain("/api/players/:id/status");
    expect(line).toContain("disk is full");
    expect(line).not.toMatch(/anna|secret|security-test-key/);
  });

  it("refuses positions that make Stockfish exit, before any actor hears of them", async () => {
    const { url, actors } = await serve();
    const bad = [
      "4k3/8/8/8/8/8/4R3/4K3 w - - 0 1", // The king can be taken.
      "QQQQQQQQ/QQQQQQQQ/QQQQQQQQ/8/8/QQQQQQQQ/QQQQQQQQ/k6K w - - 0 1",
      "4k3/pppppppp/p7/8/8/8/8/4K3 b - - 0 1",
      "4k3/8/8/8/8/8/4P3/4K3 w - - 99999999 1",
    ];
    for (const fen of bad) {
      expect(searchable(fen)).toBeNull();
      for (const [path, body] of [
        ["drills/line", { fen }], ["drills/blitz/check", { fen, solution: "e1d1", move: "e1d1" }],
        ["matches", { initialFen: fen }], ["analysis/moment/try", { fen, uci: "e1d1", owner: "white" }],
      ] as const) {
        const answer = await fetch(`${url}/api/players/anna/${path}`, { method: "POST", headers: bearer, body: JSON.stringify(body) });
        expect([path, answer.status]).toEqual([path, 400]);
      }
    }
    expect(actors).toEqual([]);
    expect(searchable("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1")).not.toBeNull();
    // Studies without rooks but with old castling rights are fine for the engine.
    expect(searchable("4k3/8/8/8/8/8/8/4K3 w KQkq - 0 1")).not.toBeNull();
  });

  it("does not start for others with a key that can be guessed", async () => {
    await expect(startProductionServer({ httpHost: "0.0.0.0", ownerToken: "demo", defaultPlayer: "anna", registerSignalHandlers: false }))
      .rejects.toThrow(/too short/);
  });
});
