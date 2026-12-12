import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Chess } from "chess.js";
import { createClient } from "rivetkit/client";
import { expect, it } from "vitest";
import type { ChessRegistry } from "../../src/registry.ts";
import { hashPgn } from "../../src/domain/game-identity.ts";
import { createLocalRivetHarness } from "../bank/rivet-harness.ts";
import { hasLedger } from "../../src/server/studies/selection.ts";

it("keeps historical repetition, isolated timelines and independent coaching across a restart", async () => {
  const harness = await createLocalRivetHarness(fileURLToPath(new URL("./runner.ts", import.meta.url)));
  await harness.start();
  let client = createClient<ChessRegistry>({ endpoint: harness.endpoint });
  const url = () => harness.events.findLast(e => e.event === "http")!.url;
  const playerId = "student";
  async function api(path: string, body?: unknown, expected = 200, player = playerId) {
    const response = await fetch(url() + "/api/players/" + player + "/" + path, {
      headers: { authorization: "Bearer test-owner-token", "content-type": "application/json" },
      ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
    });
    const data = await response.json();
    expect(response.status, JSON.stringify(data)).toBe(expected);
    return data;
  }
  try {
    const chess = new Chess();
    for (const move of ["Nf3", "Nf6", "Ng1", "Ng8", "Nf3", "Nf6", "Ng1", "e5"]) chess.move(move);
    const pgn = chess.pgn();
    const gameId = "rematch:history";
    const pgnHash = hashPgn(pgn);
    await client.mistakeBank.getOrCreate([playerId]).importRematch({
      gameId, pgnHash, pgn, color: "black", externalId: "history", provider: "rematch",
      result: "loss", termination: "resigned", rated: false, timeControl: "-", timeClass: null,
      playedAt: 123, myRating: 1300, opponentRating: 1450, opponent: "Nemesis", opening: "", url: "",
    }, "test-internal");
    const origin = { gameId, pgnHash, ply: 7 };
    await api("studies", { ...origin, ply: 6 }, 400);
    await api("studies", { ...origin, pgnHash: "stale" }, 409);
    const first = await api("studies", origin);
    expect(await api("studies", origin)).toEqual(first);
    const root = "studies/" + first.id;
    await api(root, undefined, 404, "different");
    const second = await api(root + "/1/open", {});
    expect(first.matchId).not.toBe(second.matchId);
    const play = (id: string, uci: string) => api("matches/" + id + "/moves", { uci, clientMoveId: id, ply: 0 });
    const draw = await play(first.matchId, "f6g8");
    expect(draw.status).toBe("draw");
    expect(draw.repetition).toBe(true);
    expect(draw.importStatus).toBeUndefined();
    expect((await api(root + "/0/coach", { note: "I repeated." }))[0].answer).toContain("1/2-1/2");
    expect(await api(root + "/1/coach")).toEqual([]);
    const branch = await play(second.matchId, "d7d5");
    expect(branch.nemesisCommit).toEqual(draw.nemesisCommit);
    await expect.poll(async () => (await api(root)).lines[1].moves.length, { timeout: 8000 }).toBe(2);
    expect((await api(root + "/1/coach", { note: "Check my position" }))[0].answer).toContain("Stockfish");
    await api(root + "/2/open", { inherit: 0 });
    expect((await api(root + "/2/coach"))[0]).toMatchObject({ slot: 0, prompt: "I repeated." });
    await api(root + "/2/coach", { note: "What if I avoid repetition?" });
    await api(root + "/2/open", { inherit: 1 });
    expect(await api(root + "/0/coach")).toHaveLength(1);
    if (hasLedger()) {
      const decisions = await Promise.all([0,1].map(slot => fetch(url()+"/api/players/student/"+root+"/"+slot+"/choose", {
        method: "POST", headers: {authorization:"Bearer test-owner-token"},
      })));
      expect(decisions.map(d => d.status).sort()).toEqual([200, 409]);
      // Recreate a stop after Sekali selected the winner but before the
      // local preference and receipt transaction committed.
      const index = new DatabaseSync(join(harness.storage, "studies/index.sqlite"));
      try {
        index.exec("BEGIN; UPDATE studies SET pending=selected, selected=NULL, receipt=NULL; DELETE FROM practice; COMMIT;");
      } finally { index.close(); }
    } else await api(root + "/0/choose", {}, 503);
    await client.dispose();
    await harness.restart();
    client = createClient<ChessRegistry>({ endpoint: harness.endpoint });
    const view = await api(root);
    if (hasLedger()) expect(view.active).toBe(true);
    expect((await api(root + "/2/coach")).map((e: { slot: number }) => e.slot)).toEqual([2, 0]);
    expect(view.lines[0]).toMatchObject({ moves: ["Ng8"], status: "draw" });
    expect(view.lines[1].moves[0]).toBe("d5");
    expect((await api(root + "/0/coach"))[0].prompt).toBe("I repeated.");
    expect((await api(root + "/1/coach"))[0].prompt).toBe("Check my position");
    expect((await client.mistakeBank.get([playerId]).listGames()).games.map(g=>g.gameId)).toEqual([gameId]);
    if (hasLedger()) {
      const winner = view.selected === "fork" ? 1 : 0;
      expect((await api(root + "/" + winner + "/choose", {})).active).toBe(true);
      await api(root + "/" + (1-winner) + "/choose", {}, 409);
      const fresh = await api("matches", { ownerColor: "white" }, 201);
      expect(fresh.plan).toMatchObject({ source: "practice", id: view.selected });
      expect((await api(root + "/" + winner + "/clear", {})).active).toBe(false);
      expect((await api("matches", { ownerColor: "white" }, 201)).plan?.source).not.toBe("practice");
    }
  } finally { await client.dispose(); await harness.close(); }
}, 120_000);
