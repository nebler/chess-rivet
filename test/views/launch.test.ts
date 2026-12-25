import type { Client } from "rivetkit";
import { describe, expect, it, vi } from "vitest";
import type { ChessRegistry } from "../../src/registry.ts";
import { startHttpServer } from "../../src/server/http.ts";
import { renderNemesis } from "../../src/server/views/launch.ts";

describe("owner launch views", () => {
  it("authenticates before actor lookup and pins the plan to the listed commit", async () => {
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
      expect(html).toContain("No plan yet");
      expect(html).not.toContain("<script>");
    } finally {
      await server.close();
    }
  });

  it("says there is no plan for a fresh player without creating an actor", async () => {
    const log = vi.fn().mockRejectedValue({ group: "actor", code: "not_found" });
    const client = { nemesis: { get: () => ({ log }) },
      mistakeBank: { get: () => ({ listGames: async () => ({ games: [] }) }) } };
    const server = await startHttpServer(client as unknown as Client<ChessRegistry>,
      { ownerToken: "test-owner", port: 0, enableNemesisGit: false });
    try {
      const response = await fetch(`${server.url}/api/players/player/views/nemesis`,
        { headers: { Authorization: "Bearer test-owner" } });
      expect(response.status).toBe(200);
      expect(await response.text()).toContain("No plan yet");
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
    expect(html).toContain('data-nemesis-plan data-symbol="opening"');
    expect(html).not.toContain("data-nemesis-example");
  });

  const gameId = "chesscom:live/123";
  const planClient = (style: object, moment: object | object[], color = "white") => {
    const opening = { name: "King’s Pawn", color: "white", moves: ["e2e4"], lost: true };
    const getReview = vi.fn(async () => ({
      game: { gameId, pgn: "1. e4 e5", pgnHash: "revision", color, opponent: "Opponent", playedAt: 1700000000 },
      moments: [moment].flat().map(row => ({ momentId: "capture/34", moveNumber: 18, ply: 34, ...row })),
    }));
    const client = {
      nemesis: { get: () => ({
        log: async () => [{ oid: "tip", message: "Review" }],
        readFile: async (path: string) => JSON.stringify(path === "style.json" ? { generation: 99, openingTargets: [opening], ...style } : {
          gamesAnalyzed: 5,
          recentGames: [{ gameId, opening, exploits: [["missed-capture", "missed-threat", 1], ["fork", "missed-threat", 1], ["hangingPiece", "missed-threat", 1]] }],
        }),
      }) },
      mistakeBank: { get: () => ({ getReview, listGames: async () => ({ games: [{ gameId, result: "loss" }] }) }) },
    } as unknown as Client<ChessRegistry>;
    return { client, getReview };
  };
  const link = 'href="/analysis?game=chesscom%3Alive%2F123&amp;view=moment&amp;ply=34&amp;hash=revision"';

  it("shows the first plan with its own example and never gives away a move the player missed", async () => {
    const missed = {
      playedUci: "d1d2", evidence: { bestLine: [{ uci: "d1d5" }], threat: { uci: "d5d1" } },
      kind: "missed-threat", side: "attack", patternKey: "missed-threat:hangingPiece", fen: "4k3/8/8/3r4/8/8/8/3QK3 w - - 0 18", bestUci: "d1d5",
    };
    // The first one cost nothing, so its lesson has nothing to practice. The one that did is shown.
    const { client, getReview } = planClient({ targetPatterns: [{ exploit: "missed-capture" }, { exploit: "rookEndgame" }] },
      [{ ...missed, ply: 20, moveNumber: 11, beforeWin: 97, afterWin: 96 }, { ...missed, beforeWin: 90, afterWin: 40 }]);
    const html = await renderNemesis(client, "player");
    expect(html).toContain("It leaves pieces you could take, betting you won’t see them.");
    expect(html).toContain("Scan for loose pieces");
    expect(html.match(/data-nemesis-plan/g)).toHaveLength(1);
    expect(html).toContain('data-fen="4k3/8/8/3r4/8/8/8/3QK3 w - - 0 18" data-color="white" data-move="18" data-threat=""');
    expect(html).toContain(link);
    expect(html).toContain("It was your move here. What could you take?");
    expect(html).not.toMatch(/d1d5|Qxd5/);
    expect(getReview).toHaveBeenCalledTimes(1);
  });

  it("names the reply their position allowed, but not under a plan another mistake decided", async () => {
    const fork = {
      kind: "missed-threat", patternKey: "missed-threat:fork", motif: ["fork"], playedUci: "h2h1n", bestUci: "h2h1q",
      fen: "4k3/3q4/8/8/4N3/8/7p/4K3 b - - 0 14", evidence: { punishLine: [{ uci: "e4f6" }], mateAfter: null },
    };
    const style = { targetPatterns: [{ exploit: "fork" }] };
    const html = await renderNemesis(planClient(style, fork, "black").client, "player");
    expect(html).toContain('data-threat="e4f6"');
    expect(html).toContain("Nf6+ would fork your king on e8 and queen on d7.");
    // They could checkmate instead: that is what the position teaches.
    const mated = await renderNemesis(planClient(style, { ...fork, evidence: { ...fork.evidence, mateAfter: -2 } }, "black").client, "player");
    expect(mated).toContain("data-nemesis-plan");
    expect(mated).not.toContain("data-nemesis-example");
  });

  it("says a loose piece is taken, also when the capture attacks more", async () => {
    const { client } = planClient({ targetPatterns: [{ exploit: "hangingPiece" }] }, {
      kind: "missed-threat", patternKey: "missed-threat:hangingPiece", motif: ["hangingPiece"], playedUci: "f1g1", bestUci: "e4c3",
      fen: "rn2kb1r/ppB1pppp/4q3/8/3PN3/8/PPP1B2n/R2QKR2 w Qkq - 0 13", evidence: { punishLine: [{ uci: "e6e4" }] },
    });
    expect(await renderNemesis(client, "player")).toContain(">Qxe4 would take your knight on e4.</a>");
  });

  it("shows where the opening it repeats went wrong when that is the plan", async () => {
    const { client } = planClient({ targetPatterns: [] }, {});
    const html = await renderNemesis(client, "player");
    expect(html).toContain("It likes to replay the early moves from your King’s Pawn games as white.");
    expect(html).toContain('data-color="white" data-move="1" data-threat=""');
    expect(html).toContain("ply=0&amp;hash=revision");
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
      expect(html.indexOf("Checked Chess.com")).toBeLessThan(html.indexOf("Game checked"));
      expect(html.indexOf("Game checked")).toBeLessThan(html.indexOf("Nemesis updated"));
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
