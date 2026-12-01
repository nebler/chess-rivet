import type { Client } from "rivetkit";
import { describe, expect, it, vi } from "vitest";
import type { ChessRegistry } from "../../src/registry.ts";
import { startHttpServer } from "../../src/server/http.ts";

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
