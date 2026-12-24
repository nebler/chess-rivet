import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { open } from "./sqlite.ts";
import { Chess } from "chess.js";
import { RECHECK_NODES } from "../../src/domain/threats.ts";
import type { EngineEvalRequest } from "../../src/domain/types.ts";
import { expect, it, vi } from "vitest";
import { DrillStore, migrateDrills } from "../../src/actors/bank/drills.ts";
import { migrateBankSchema } from "../../src/actors/bank/schema.ts";
import { judgeMove, type DrillPosition } from "../../src/drill/judge.ts";
import { createEngineService } from "../../src/engines/index.ts";

it("returns the same receipt under concurrent retries and after reopening SQLite", async () => {
  const directory = await mkdtemp(join(tmpdir(), "drill-test-"));
  const file = join(directory, "bank.sqlite");
  let sql = open(file);
  try {
    // Set up the file-backed schema atomically instead of syncing every DDL statement.
    await sql.transaction(tx => migrateBankSchema(tx));
    await sql.execute("INSERT INTO drills (moment_id, revision_id, due_at, streak, generation) VALUES ('moment', 'rev', 0, 0, 0)");
    await sql.execute(`INSERT INTO drill_assignments VALUES ('assignment', 'moment', 'rev', 0, '{"pgn":"*"}', 100, NULL)`);
    const input = { assignmentId: "assignment", attemptId: "attempt", move: "e2e4", square: null };
    const judge = vi.fn(async () => ({
      status: "graded" as const, movePassed: true, squarePassed: null, threatenedSquare: null,
      drop: 0, candidateLine: [], bestLine: [], punishLine: [],
    }));
    const store = new DrillStore(sql);
    expect(await store.submit(input, () => 1, async () => ({ status: "indeterminate" })))
      .toEqual({ status: "indeterminate" });
    const results = await Promise.all([
      store.submit(input, () => 1, judge),
      store.submit(input, () => 1, judge),
    ]);
    expect(results[0]).toMatchObject({ status: "graded", clean: true });
    // The player is told when it comes back.
    expect(results[0]).toMatchObject({ dueAt: 3 * 86_400_000 + 1 });
    expect(results[1]).toEqual(results[0]);
    expect(await sql.execute("SELECT streak, generation, due_at FROM drills"))
      .toEqual([{ streak: 2, generation: 1, due_at: 1 }]);
    expect(await sql.execute("SELECT id FROM drill_attempts")).toEqual([{ id: "attempt" }]);
    await sql.close();
    sql = open(file);
    const restarted = new DrillStore(sql);
    await restarted.nextAlarm(200, "profile");
    expect(await sql.execute("SELECT id FROM drill_assignments")).toEqual([]);
    expect(await restarted.submit(input, () => 200, judge)).toEqual(results[0]);
    expect(await restarted.submit({ ...input, move: "d2d4" }, () => 200, judge)).toEqual({ status: "conflict" });
    expect(judge).toHaveBeenCalledTimes(2);
  } finally {
    await sql.close();
    await rm(directory, { recursive: true, force: true });
  }
});

it("resolves the assigned PGN by revision and expires the assignment if the source changes", async () => {
  const sql = open(":memory:");
  const board = new Chess();
  const fen = board.fen();
  board.move("Nh3");
  const original = board.pgn();
  try {
    await migrateBankSchema(sql);
    await sql.execute(`INSERT INTO games
      (game_id, provider, external_id, pgn_hash, pgn, played_at, color, result, termination,
       rated, time_control, my_rating, opponent_rating, opponent, opening, url, imported_at)
      VALUES ('game', 'chesscom', 'game', 'v1', ?, 1, 'white', 'loss', 'resigned', 1, '600',
        1000, 1000, 'rival', 'Unknown', '', 1)`, original);
    await sql.execute(`INSERT INTO moments
      (moment_id, revision_id, game_id, pgn_hash, profile_id, ply, move_number, kind, tags, pattern_key,
       before_win, after_win, drop_points, fen, played_uci, played_san, best_uci, best_san, evidence_json,
       motif, phase, side)
      VALUES ('moment', 'rev', 'game', 'v1', 'profile', 0, 1, 'missed-tactic', '[]', 'hangingPiece',
        70, 30, 40, ?, 'g1h3', 'Nh3', 'e2e4', 'e4', ?, '["hangingPiece"]', 'opening', 'attack')`,
      fen, JSON.stringify({ bestLine: [{ uci: "e2e4", san: "e4", from: "e2", to: "e4" }], explanation: ["Play e4."] }));
    const store = new DrillStore(sql);
    const assignment = (await store.forMoment(0, "profile", "moment")).assignment!;
    const [saved] = await sql.execute("SELECT position FROM drill_assignments WHERE id=?", assignment.id);
    expect(JSON.parse(String(saved!.position))).not.toHaveProperty("pgn");
    const judge = vi.fn(async (_position: DrillPosition) => ({ status: "indeterminate" as const }));
    const input = { assignmentId: assignment.id, attemptId: "attempt", move: "e2e4", square: null };
    expect(await store.submit(input, () => 1, judge)).toEqual({ status: "indeterminate" });
    expect(judge).toHaveBeenCalledWith(expect.objectContaining({ fen, pgn: original }));
    await sql.execute("UPDATE games SET pgn_hash='v2', pgn='1. d4'");
    expect(await store.submit(input, () => 1, judge)).toEqual({ status: "expired" });
    expect(judge).toHaveBeenCalledTimes(1);
  } finally {
    await sql.close();
  }
});

it("grades a legal winning move and cites the forced line through real Stockfish", async () => {
  const engine = createEngineService();
  try {
    const fen = "6k1/5ppp/8/8/8/8/5PPP/4R1K1 w - - 0 1";
    const board = new Chess(fen);
    const position: DrillPosition = {
      fen, ply: 0, pgn: board.pgn(), kind: "thrown-win", fingerprint: engine.defaultProfileFingerprint,
      evidence: { bestLine: [], punishLine: [], cpBefore: 0, cpAfter: 0, mateBefore: null, mateAfter: null, classifierVersion: "fixture" },
    };
    const input = { assignmentId: "a", attemptId: "b", move: "e1e8", square: null };
    expect(await judgeMove(position, input, engine)).toMatchObject({
      status: "graded", movePassed: true, candidateLine: [{ san: "Re8#", uci: "e1e8" }],
    });
    expect(await judgeMove(position, { ...input, move: "e1f8" }, engine)).toEqual({ status: "illegal" });
    const nonterminal = { ...position, kind: "mistake", fen: new Chess().fen(), pgn: "*" };
    const forced = await judgeMove(nonterminal, { ...input, move: "e2e4" }, engine);
    expect(forced).toMatchObject({ status: "graded", movePassed: true });
    expect(forced.candidateLine?.[0]).toMatchObject({ san: "e4", uci: "e2e4" });
    expect(forced.candidateLine?.length).toBeGreaterThan(1);
  } finally {
    await engine.close();
  }
}, 30_000);

it("grades the named square separately from the move and probes a surviving capture", async () => {
  const fen = "r3k3/8/8/8/8/8/Q7/4K3 w - - 0 1";
  const position: DrillPosition = {
    fen, pgn: new Chess(fen).pgn(), ply: 0, kind: "missed-threat", fingerprint: null,
    evidence: {
      threat: { square: "a2", uci: "a8a2" },
      bestLine: [], punishLine: [], cpBefore: 100, cpAfter: -300,
      mateBefore: null, mateAfter: null, classifierVersion: "fixture",
    },
  };
  const evaluate = vi.fn(async (request: EngineEvalRequest) => ({
    cp: request.history?.length ? 300 : 100, mate: false, pv: [request.searchMove ?? "a2b2"],
  }));
  const input = { assignmentId: "a", attemptId: "b", move: "a2b2", square: null };
  expect(await judgeMove(position, input, { evaluate })).toEqual({ status: "square_required" });
  expect(evaluate).not.toHaveBeenCalled();
  const saved = new Chess(fen).move("Qb2");
  const reviewed = { ...position, fingerprint: "current", evidence: { ...position.evidence,
    bestLine: [{ uci: saved.lan, san: saved.san, from: saved.from, to: saved.to, fen: saved.after }] } };
  expect(await judgeMove(reviewed, { ...input, square: "b2" }, { evaluate, defaultProfileFingerprint: "current" }))
    .toMatchObject({ status: "graded", movePassed: true, squarePassed: false, candidateLine: [{ san: "Qb2" }] });
  expect(evaluate).not.toHaveBeenCalled();
  // The engine was updated since the review: the app's own answer still passes, and other moves still get a grade.
  expect(await judgeMove(reviewed, { ...input, square: "a2" }, { evaluate, defaultProfileFingerprint: "different" }))
    .toMatchObject({ status: "graded", movePassed: true, squarePassed: true });
  expect(evaluate).not.toHaveBeenCalled();
  expect(await judgeMove(position, { ...input, square: "b2" }, { evaluate }))
    .toMatchObject({ status: "graded", movePassed: true, squarePassed: false, threatenedSquare: "a2" });
  expect(await judgeMove(position, { ...input, move: "e1f1", square: "a2" }, { evaluate }))
    .toMatchObject({ status: "graded", movePassed: false, squarePassed: true });
  expect(evaluate).toHaveBeenCalledWith(expect.objectContaining({ searchMove: "a8a2", history: ["e1f1"], lane: "judge" }));
});

it("still grades positions reviewed with an older engine", async () => {
  const engine = createEngineService();
  try {
    const position: DrillPosition = {
      fen: new Chess().fen(), ply: 0, pgn: "*", kind: "mistake", fingerprint: "an older engine",
      evidence: { bestLine: [], punishLine: [], cpBefore: 0, cpAfter: 0, mateBefore: null, mateAfter: null, classifierVersion: "fixture" },
    };
    expect(await judgeMove(position, { assignmentId: "a", attemptId: "b", move: "e2e4", square: null }, engine))
      .toMatchObject({ status: "graded", movePassed: true });
  } finally {
    await engine.close();
  }
}, 30_000);

it("accepts a stable conversion above 90 even when more than five points below mate", async () => {
  const fen = "k7/8/2K5/2Q5/8/8/8/8 w - - 0 1";
  const position: DrillPosition = {
    fen, pgn: new Chess(fen).pgn(), ply: 0, kind: "thrown-win", fingerprint: null,
    evidence: { bestLine: [], punishLine: [], cpBefore: 0, cpAfter: 0, mateBefore: null, mateAfter: null, classifierVersion: "fixture" },
  };
  const input = { assignmentId: "a", attemptId: "b", move: "c5a5", square: null };
  const evaluate = vi.fn(async (request: EngineEvalRequest) => request.searchMove
    ? { cp: 610, mate: false, pv: [request.searchMove] }
    : { cp: 9999, mate: true, mateIn: 1, pv: ["c5a3"] });
  expect(await judgeMove(position, input, { evaluate })).toMatchObject({
    status: "graded", movePassed: true, drop: expect.any(Number), candidateLine: [{ san: "Qa5+" }],
  });
  expect(evaluate).toHaveBeenCalledWith(expect.objectContaining({ searchNodes: RECHECK_NODES }));
  const unstable = async (request: EngineEvalRequest) => request.searchNodes === RECHECK_NODES && request.searchMove
    ? { cp: 580, mate: false, pv: [request.searchMove] } : evaluate(request);
  // One search says it holds and a deeper one says just short of it: too close to call it a mistake.
  expect(await judgeMove(position, input, { evaluate: unstable })).toMatchObject({ status: "graded", movePassed: true });
  const mated = async (request: EngineEvalRequest) => request.searchNodes === RECHECK_NODES && request.searchMove
    ? { cp: -9999, mate: true, pv: [request.searchMove] } : evaluate(request);
  expect(await judgeMove(position, input, { evaluate: mated })).toMatchObject({ status: "graded", movePassed: false });
});

it("grades an exact conversion with the same verdict source as its review", async () => {
  const fen = "k7/8/2K5/2Q5/8/8/8/8 w - - 0 1";
  const material = { player: [1, 0, 0, 0, 0], opponent: [0, 0, 0, 0, 0] } as const;
  const position: DrillPosition = {
    fen, pgn: new Chess(fen).pgn(), ply: 0, kind: "thrown-win", fingerprint: null,
    evidence: {
      bestLine: [], punishLine: [], cpBefore: 0, cpAfter: 0, mateBefore: null, mateAfter: null, classifierVersion: "fixture",
      conversion: { source: "tablebase", entry: material, position: material, entryPly: 0, result: "draw", termination: "stalemate" },
    },
  };
  const evaluate = vi.fn(async () => { throw new Error("Engine must not override an exact verdict"); });
  const input = { assignmentId: "a", attemptId: "b", move: "c5a5", square: null };
  const exact = vi.fn(async (_root, _after, move) => ({ root: "win" as const,
    child: move.lan === "c5b6" ? "draw" as const : "loss" as const }));
  expect(await judgeMove(position, input, { evaluate }, exact)).toMatchObject({ status: "graded", movePassed: true });
  expect(await judgeMove(position, { ...input, move: "c5b6" }, { evaluate }, exact)).toMatchObject({
    status: "graded", movePassed: false,
  });
  expect(await judgeMove(position, input, { evaluate })).toEqual({ status: "indeterminate" });
  expect(evaluate).not.toHaveBeenCalled();
});

it("stores one versioned conversion outcome across a repeated zero-moment review", async () => {
  const { saveConversionEntry } = await import("../../src/actors/bank/drills.ts");
  const board = new Chess("k7/8/2K5/2Q5/8/8/8/8 w - - 0 1");
  const { materialSignature } = await import("../../src/domain/motifs.ts");
  const sql = open(":memory:");
  try {
    await migrateDrills(sql);
    const review = { gameId: "game", profileId: "profile", pgnHash: "revision" };
    const entry = { version: 1, entryPly: 0, entry: materialSignature(board, "w"), result: "win", termination: "flag" } as const;
    for (let retry = 0; retry < 2; retry++) await sql.transaction((tx) => saveConversionEntry(tx, review, entry));
    expect(await sql.execute("SELECT game_id, version, entry_ply, result, termination FROM conversion_entries"))
      .toEqual([{ game_id: "game", version: 1, entry_ply: 0, result: "win", termination: "flag" }]);
    await sql.transaction((tx) => saveConversionEntry(tx, { ...review, pgnHash: "other-revision" }, null));
    expect(await sql.execute("SELECT pgn_hash FROM conversion_entries")).toEqual([{ pgn_hash: review.pgnHash }]);
  } finally {
    await sql.close();
  }
});

it("serves a position with its game lead-in and lets it be practised again right away", async () => {
  const sql = open(":memory:");
  const board = new Chess();
  board.move("e4");
  board.move("e5");
  for (const move of ["Nf3", "Nf6", "Ng1", "Ng8"]) board.move(move);
  const fen = board.fen();
  board.move("Nh3");
  try {
    await migrateBankSchema(sql);
    await sql.execute(`INSERT INTO games
      (game_id, provider, external_id, pgn_hash, pgn, played_at, color, result, termination,
       rated, time_control, my_rating, opponent_rating, opponent, opening, url, imported_at)
      VALUES ('game', 'chesscom', 'game', 'v1', ?, 1, 'white', 'loss', 'resigned', 1, '600',
        1000, 1000, 'rival', 'Unknown', '', 1)`, board.pgn());
    await sql.execute(`INSERT INTO moments
      (moment_id, revision_id, game_id, pgn_hash, profile_id, ply, move_number, kind, tags, pattern_key,
       before_win, after_win, drop_points, fen, played_uci, played_san, best_uci, best_san, evidence_json,
       motif, phase, side)
      VALUES ('moment', 'rev', 'game', 'v1', 'profile', 6, 4, 'missed-tactic', '[]', 'hangingPiece',
        70, 30, 40, ?, 'g1h3', 'Nh3', 'g1f3', 'Nf3', ?, '["hangingPiece"]', 'opening', 'attack')`,
      fen, JSON.stringify({ bestLine: [{ uci: "g1f3", san: "Nf3", from: "g1", to: "f3" }], explanation: ["Play Nf3."] }));
    const store = new DrillStore(sql);
    const queue = await store.forMoment(1, "profile", "moment");
    const assignment = queue.assignment!;
    expect(assignment.source === "own" && assignment.context.leadIn?.moves.map((move) => move.san)).toEqual(["e4", "e5", "Nf3", "Nf6", "Ng1", "Ng8"]);
    const judge = vi.fn(async () => ({
      status: "graded" as const, movePassed: true, squarePassed: null, threatenedSquare: null,
      drop: 0, candidateLine: [], bestLine: [], punishLine: [],
    }));
    const input = { assignmentId: assignment.id, attemptId: "practice", move: "g1f3", square: null };
    expect(assignment.source === "own" && assignment.context).toMatchObject({ timeControl: "600", moveNumber: 4 });
    expect(await store.assigned(input, () => 2)).toMatchObject({ pgn: board.pgn(), position: { fen } });
    expect(await sql.execute("SELECT id FROM drill_attempts")).toEqual([]);
    expect(await store.submit(input, () => 2, judge)).toMatchObject({ status: "graded", clean: true });
    expect(await store.assigned(input, () => 2)).toMatchObject({ consumed: true });
    // due_at only records when it was last practised.
    expect(await sql.execute("SELECT generation, due_at FROM drills")).toEqual([{ generation: 1, due_at: 2 }]);
    // Try again: a fresh assignment for the same position.
    const again = (await store.forMoment(3, "profile", "moment")).assignment!;
    expect(again.id).not.toBe(assignment.id);
  } finally {
    await sql.close();
  }
});
