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
      readFile,
    }));
    const server = await startHttpServer({ nemesis: { get }, mistakeBank: { get: () => ({ listGames: async () => ({ games: [] }) }) } } as unknown as Client<ChessRegistry>,
      { ownerToken: "test-owner", port: 0, enableNemesisGit: false });
    try {
      const url = `${server.url}/api/players/Player/views/nemesis`;
      expect((await fetch(url)).status).toBe(401);
      expect(get).not.toHaveBeenCalled();
      const response = await fetch(url, { headers: { Authorization: "Bearer test-owner" } });
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(get).toHaveBeenCalledWith(["player"]);
      expect(readFile).toHaveBeenCalledWith("style.json", "123456789");
      expect(readFile).toHaveBeenCalledWith("weaknesses.json", "123456789");
      const html = await response.text();
      expect(html).toContain("Your nemesis is learning how you play.");
      expect(html).not.toContain("<script>");
    } finally {
      await server.close();
    }
  });

  it("renders a fresh player's empty profile without creating an actor", async () => {
    const log = vi.fn().mockRejectedValue({ group: "actor", code: "not_found" });
    const client = { nemesis: { get: () => ({ log }) },
      mistakeBank: { get: () => ({ listGames: async () => ({ games: [] }) }) } };
    const server = await startHttpServer(client as unknown as Client<ChessRegistry>,
      { ownerToken: "test-owner", port: 0, enableNemesisGit: false });
    try {
      const response = await fetch(`${server.url}/api/players/player/views/nemesis`,
        { headers: { Authorization: "Bearer test-owner" } });
      expect(response.status).toBe(200);
      expect(await response.text()).toContain("After your first game review");
    } finally {
      await server.close();
    }
  });

  it("explains an opening learned from imports before the first review", async () => {
    const games = ["a", "b"].map(gameId => ({ gameId, provider: "chesscom", result: "loss",
      pgn: "1. e4 e5 2. Nf3 Nc6", opening: "Open Game", color: "white" }));
    const client = { nemesis: { get: () => ({ log: async () => [] }) },
      mistakeBank: { get: () => ({ listGames: async () => ({ games }) }) } };
    const html = await renderNemesis(client as unknown as Client<ChessRegistry>, "player");
    expect(html).toContain("Open Game");
    expect(html).toContain("From 2 imported games");
    expect(html).not.toContain("Practice this position");
  });

  it.each([
    [3, 2, "Seen in 2 of 3 reviewed games"],
    [501, 2, "501 games reviewed · Seen in 2 of the last 3"],
    [501, 38, "From 38 of your games · 501 games reviewed"],
  ] as const)("summarises %i reviews with %i plan examples", async (gamesAnalyzed, gamesSeen, expected) => {
    const recentGames = ["a", "b", "c"].map((gameId, i) => ({
      gameId, exploits: i < 2 ? [["fork", "missed-threat", 1]] : [],
    }));
    const client = {
      nemesis: { get: () => ({
        log: async () => [{ oid: "tip", message: "Review" }],
        readFile: async (path: string) => JSON.stringify(path === "style.json"
          ? { generation: 1, targetPatterns: [{ exploit: "fork", gamesSeen }] }
          : { gamesAnalyzed, recentGames }),
      }) },
      mistakeBank: { get: () => ({ listGames: async () => ({ games: [] }) }) },
    } as unknown as Client<ChessRegistry>;
    const html = await renderNemesis(client, "player");
    expect(html).toContain(`<p class="context nem-evidence">${expected}</p>`);
  });

  it.each([true, false])("links only the matching missed capture when trainable=%s, never the opening", async (trainable) => {
    const gameId = "chesscom:live/123";
    const opening = { name: "King’s Pawn", color: "white", moves: ["e2e4"], lost: true };
    const getReview = vi.fn(async () => ({
      game: { gameId, pgn: "1. e4 e5", pgnHash: "revision", color: "white", opponent: "Opponent <3", playedAt: 1700000000 },
      moments: [{
        momentId: "capture/34", playedUci: "d1d2", evidence: { bestLine: [{ uci: trainable ? "d1d5" : "d1d3" }], threat: { uci: "d5d1" } },
        kind: "missed-threat", side: "attack", patternKey: "missed-threat:hangingPiece",
        moveNumber: 18, ply: 34, fen: "4k3/8/8/3r4/8/8/8/3QK3 w - - 0 18", bestUci: "d1d5",
      }],
    }));
    const client = {
      nemesis: { get: () => ({
        log: async () => [{ oid: "tip", message: `Review\n\nNemesis-Game: ${gameId}` }],
        readFile: async (path: string) => JSON.stringify(path === "style.json" ? {
          generation: 99, openingTargets: [opening],
          targetPatterns: [{ exploit: "missed-capture" }, { exploit: "rookEndgame" }],
        } : {
          gamesAnalyzed: 5,
          recentGames: [{ gameId, opening, exploits: [["missed-capture", "missed-threat", 1]] }],
        }),
      }) },
      mistakeBank: { get: () => ({ getReview, listGames: async () => ({ games: [{ gameId, result: "loss" }] }) }) },
    } as unknown as Client<ChessRegistry>;
    const html = await renderNemesis(client, "player");
    expect(html).toContain("5 games reviewed");
    expect(html).toContain("It leaves pieces you could take, betting you won’t see them.");
    expect(html).toContain('href="/analysis?game=chesscom%3Alive%2F123&amp;view=moment&amp;ply=34&amp;hash=revision" target="_top"');
    expect(html).toContain("arrow from d1 to d5");
    expect(html).toContain("Opponent &lt;3");
    expect(html).toContain("You missed a capture you could make.");
    expect(html.match(/class="nem-board"/g)).toHaveLength(2);
    expect(html.match(/class="nem-counter"/g)).toHaveLength(3);
    expect(html).toContain('href="/rematch" target="_top"');
    expect(html.match(/Practice this position/g) ?? []).toHaveLength(trainable ? 1 : 0);
    if (trainable) expect(html).toContain('href="/drills?moment=capture%2F34" target="_top"');
    expect(html.slice(html.indexOf("</header>"))).not.toContain("/drills?moment=");
    expect(getReview).toHaveBeenCalledTimes(1);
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
