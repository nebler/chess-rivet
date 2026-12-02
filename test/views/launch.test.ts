import type { Client } from "rivetkit";
import { describe, expect, it, vi } from "vitest";
import type { ChessRegistry } from "../../src/registry.ts";
import { startHttpServer } from "../../src/server/http.ts";
import { renderNemesis } from "../../src/server/views/launch.ts";

describe("owner launch views", () => {
  it("authenticates before actor lookup and pins the profile to the listed commit", async () => {
    const readFile = vi.fn(async () => "<script>unsafe</script>");
    const get = vi.fn(() => ({
      log: async () => [{ oid: "123456789", parents: ["parent"], message: "one\nbody" }],
      diff: async () => [{ path: "weaknesses.json", status: "modified" }],
      readFile,
    }));
    const server = await startHttpServer({ nemesis: { get } } as unknown as Client<ChessRegistry>,
      { ownerToken: "test-owner", port: 0, enableNemesisGit: false });
    try {
      const url = `${server.url}/api/players/Player/views/nemesis`;
      expect((await fetch(url)).status).toBe(401);
      expect(get).not.toHaveBeenCalled();
      const response = await fetch(url, { headers: { Authorization: "Bearer test-owner" } });
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(get).toHaveBeenCalledWith(["player"]);
      expect(readFile).toHaveBeenCalledWith("README.md", "123456789");
      expect(readFile).toHaveBeenCalledWith("weaknesses.json", "parent");
      const html = await response.text();
      expect(html).toContain("12345678 one");
      expect(html).toContain("Latest diff");
      expect(html).toContain("&lt;script&gt;unsafe&lt;/script&gt;");
      expect(html).not.toContain("<script>");
    } finally {
      await server.close();
    }
  });

  it("renders a fresh player's empty profile without creating an actor", async () => {
    const log = vi.fn().mockRejectedValue({ group: "actor", code: "not_found" });
    const client = { nemesis: { get: () => ({ log }) } };
    const server = await startHttpServer(client as unknown as Client<ChessRegistry>,
      { ownerToken: "test-owner", port: 0, enableNemesisGit: false });
    try {
      const response = await fetch(`${server.url}/api/players/player/views/nemesis`,
        { headers: { Authorization: "Bearer test-owner" } });
      expect(response.status).toBe(200);
      expect(await response.text()).toContain("No profile commits yet.");
    } finally {
      await server.close();
    }
  });

  it.each([
    ["uses the commit trailer", "Review\n\nNemesis-Game: imported-late\n", "played-later", "Move 18, Re2"],
    ["uses the pinned profile for a legacy commit", "Review", "imported-late", "Move 18, Re2"],
    ["omits examples from other games", "Review\n\nNemesis-Game: missing-example\n", "played-later", null],
  ])("%s in Latest game", async (_, message, lastGameId, expected) => {
    const client = { nemesis: { get: () => ({
      log: async () => [{ oid: "tip", parents: ["parent"], message }],
      diff: async () => [{ path: "weaknesses.json", status: "modified" }],
      readFile: async (path: string, commit: string) => path === "weaknesses.json" ? JSON.stringify({
        gamesAnalyzed: commit === "tip" ? 2 : 1,
        lastGameId,
        patterns: { fork: { patternKey: "missed-threat:fork", count: commit === "tip" ? 2 : 1, recent: [
          { gameId: "played-later", moveNumber: 7, playedSan: "Nd3" },
          { gameId: "imported-late", moveNumber: 18, playedSan: "Re2" },
        ] } },
      }) : null,
    }) } } as unknown as Client<ChessRegistry>;
    const latest = (await renderNemesis(client, "player")).split("<section><h2>Latest game</h2>")[1]!.split("</section>")[0];
    expect(latest).toContain("2 recorded (+1)");
    expect(latest).not.toContain("Move 7, Nd3");
    if (expected) expect(latest).toContain(expected);
    else expect(latest).not.toContain(" · Move ");
  });

  it("shows the latest game's stored events and move, pairing the account poll by import time", async () => {
    const listGames = vi.fn(async () => ({ games: [{ gameId: "demo" }] }));
    const getReview = vi.fn(async () => ({
      game: { gameId: "demo", playedAt: 1, importedAt: 2000, color: "black" },
      review: { phase: "completed" },
      moments: [{
        fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 0 1",
        playedUci: "e7e5", playedSan: "e5", beforeWin: 56, afterWin: 40, drop: 16,
      }],
      timeline: [
        { step: "reviewCommitted", at: 3000 },
        { step: "nemesisCommit", at: 4000, ref: "a1b2c3d4e5" },
      ],
    }));
    const getTimeline = vi.fn(async () => [{ step: "poll", at: 8000 }, { step: "poll", at: 2000 }]);
    const client = { mistakeBank: { get: () => ({ listGames, getReview, getTimeline }) } };
    const server = await startHttpServer(client as unknown as Client<ChessRegistry>,
      { ownerToken: "test-owner", port: 0, enableNemesisGit: false });
    try {
      const response = await fetch(`${server.url}/api/players/player/views/timeline`,
        { headers: { Authorization: "Bearer test-owner" } });
      expect(response.status).toBe(200);
      expect(listGames).toHaveBeenCalledWith({ limit: 1 });
      expect(getReview).toHaveBeenCalledWith({ gameId: "demo" });
      const html = await response.text();
      expect(html).toContain("black at the bottom");
      expect(html).toContain("Played e5");
      expect(html).toContain("00:00:02.000 UTC");
      expect(html).not.toContain("00:00:08.000 UTC");
      expect(html.indexOf("Archive poll recorded")).toBeLessThan(html.indexOf("Review committed"));
      expect(html.indexOf("Review committed")).toBeLessThan(html.indexOf("Nemesis commit recorded"));
      expect(html).toContain(">a1b2c3d4</code>");
    } finally {
      await server.close();
    }
  });
});

it("starts the account import explicitly and protects import progress with owner authentication", async () => {
  const snapshot = { playerId: "player", gamesFound: 30, gamesReviewed: 1, gamesFailed: 0,
    backfillPending: true, archivesFound: 2, etaSeconds: null };
  const startImport = vi.fn(async () => snapshot);
  const getImportProgress = vi.fn(async () => snapshot);
  const getOrCreate = vi.fn(() => ({ startImport, getImportProgress }));
  const server = await startHttpServer({ mistakeBank: { getOrCreate } } as unknown as Client<ChessRegistry>,
    { ownerToken: "test-owner", port: 0, enableNemesisGit: false });
  try {
    const route = `${server.url}/api/players/Player`;
    const headers = { Authorization: "Bearer test-owner" };
    expect((await fetch(route + "/import", { method: "POST" })).status).toBe(401);
    expect((await fetch(route + "/import-progress")).status).toBe(401);
    expect(getOrCreate).not.toHaveBeenCalled();
    const progress = await fetch(route + "/import-progress", { headers });
    expect(progress.status).toBe(200);
    expect(await progress.json()).toEqual(snapshot);
    expect(startImport).not.toHaveBeenCalled();
    expect((await fetch(route + "/import", { method: "POST", headers, body: "1" })).status).toBe(400);
    expect(startImport).not.toHaveBeenCalled();
    const accepted = await fetch(route + "/import", { method: "POST", headers });
    expect(accepted.status).toBe(202);
    expect(await accepted.json()).toEqual(snapshot);
    expect(startImport).toHaveBeenCalledOnce();
    expect(getOrCreate).toHaveBeenCalledWith(["player"]);
  } finally {
    await server.close();
  }
});
