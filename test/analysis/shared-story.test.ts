import { Chess } from "chess.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GameRecord } from "../../src/domain/types.ts";
import { analysisEngine } from "../../src/server/analysis/engine.ts";
import { focusAndCost } from "../../src/server/analysis/focus.ts";
import { findingFor, playLine, threatOf } from "../../src/server/analysis/moment-story.ts";
import { buildReplay, parseGame } from "../../src/server/analysis/moment.ts";
import { selectStreak } from "../../src/server/analysis/streak.ts";
import { analyseGame } from "../../src/server/analysis/streak-game.ts";

afterEach(() => vi.restoreAllMocks());

const slyzer = "3r4/5pkp/p4Np1/1p6/5B2/4P3/P1b2PPP/2R3K1 w - - 4 27";

function inspect(fenBefore: string, uci: string, pv: string[], mateIn: number | null) {
  const played = new Chess(fenBefore).move(uci);
  const finding = findingFor({ fenBefore, moveNumber: 5, played: { san: played.san, uci }, punish: pv,
    before: 70, after: 12, mateIn, threat: threatOf(null, null, fenBefore) });
  return focusAndCost(fenBefore, played.after, playLine(played.after, pv), finding, 70, 12, mateIn);
}

describe("shared analysis story", () => {
  it("points at Qxb2 and stops the film when the rook is taken", () => {
    const fen = "r1b1kbnr/pppp1ppp/2n5/4P3/1q3B2/5N2/PPP1PPPP/RN1QKB1R w KQkq - 5 5";
    const { focus, cost } = inspect(fen, "d1d2", ["b4b2", "c2c3", "b2a1", "d2c2"], null);
    expect(focus).toMatchObject({ kind: "capture", target: { square: "b2", type: "p" },
      move: { san: "Qxb2", from: "b4", to: "b2" }, stillThere: true });
    expect(cost).toEqual({ kind: "piece", piece: { square: "a1", type: "r" }, at: 2, text: "You lose the rook on a1." });
  });

  it("shows Rd1# and the squares the king cannot escape to", () => {
    const { focus, cost } = inspect(slyzer, "c1c2", ["d8d1"], 1);
    expect(focus).toMatchObject({ kind: "mate", target: { square: "g1", type: "k" },
      move: { san: "Rd1#", from: "d8", to: "d1" }, stillThere: false });
    expect(focus.blocked).toEqual(["f1", "f2", "g2", "h1", "h2"]);
    expect(cost).toEqual({ kind: "mate", piece: null, at: 0, text: "Rd1# checkmates you." });
  });

  it("uses the same decision and win chances in streak, decided and the moment scan", async () => {
    const game = new Chess();
    for (const san of ["e4", "e5", "Bc4", "Nc6", "Qh5", "Nf6", "Qxf7#"]) game.move(san);
    const losingFen = game.history({ verbose: true })[5]!.after;
    vi.spyOn(analysisEngine, "analyse").mockImplementation(async (fen) =>
      fen === losingFen ? [{ move: "h5f7", pv: ["h5f7"], mate: 1, cp: 9999 }] : []);
    const record = { color: "black", pgn: game.pgn(), gameId: "test", pgnHash: "test", termination: "checkmate" } as GameRecord;
    const result = await analyseGame(record, () => undefined);
    const story = result.streak.story!;
    expect(story).toMatchObject({ source: "preview", ply: 5, san: "Nf6", before: 50, after: 0, kind: "mate" });
    expect(result.streak.decisive?.classification.cause).toBe("mate");
    expect(result.decided.causes).toEqual(["move"]);
    expect(result.decided.story).toEqual(story);
    expect(result.decided.decisive).toMatchObject({ ply: story.ply + 1, san: story.san, winBefore: story.before, winAfter: story.after });
    expect(result.moves.find((move) => move.ply === story.ply)).toMatchObject({ san: story.san, before: story.before, after: story.after });
    expect(result.finding?.because).toBe("Qxf7# checkmates you.");
  });
});

it("keeps a hypothetical capture out of the recorded loss, including a resignation", () => {
  const fenBefore = "r1b1kbnr/pppp1ppp/2n5/4P3/1q3B2/5N2/PPP1PPPP/RN1QKB1R w KQkq - 5 5";
  const punish = ["b4b2", "c2c3", "b2a1"];
  const headline = (actual: string[]) => findingFor({ fenBefore, moveNumber: 5, played: { san: "Qd2", uci: "d1d2" },
    punish, actual, before: 70, after: 12, mateIn: null, threat: threatOf(null, null, fenBefore) }).headline;
  expect(headline(["b4a5"])).toContain("risked");
  expect(headline(["b4b2"])).toContain("risked");
  expect(headline(punish)).toContain("You lost");
});

it("keeps a coarse drop on the curve without inventing a lesson when review confirmed none", async () => {
  const board = new Chess();
  for (const san of ["e4", "e5", "Nf3", "Nc6", "Bc4", "Bc5"]) board.move(san);
  const moves = board.history({ verbose: true });
  const fens = [moves[0]!.before, ...moves.map(move => move.after)];
  const scan = Object.fromEntries(fens.map((fen, i) => [`ply:${i}`, {
    fen, stepKey: `ply:${i}`, evaluatedAt: 1, eval: { cp: i === 3 ? 650 : 0, mate: false, pv: [i === 2 ? "f1c4" : moves[i]?.lan ?? "e1g1"] },
  }]));
  const record = { color: "white", pgn: board.pgn(), gameId: "test", pgnHash: "test", termination: "resigned" } as GameRecord;
  const engine = vi.spyOn(analysisEngine, "analyse").mockRejectedValue(new Error("unexpected rescan"));
  const result = await analyseGame({ ...record, bank: { revision: "r1", scan, moments: [] } }, () => {});
  expect(engine).not.toHaveBeenCalled();
  expect(result.moves[1]!.drop).toBeGreaterThan(15);
  expect(result.moves.every(move => !move.confirmed)).toBe(true);
  expect(buildReplay(parseGame(record), 2, result)).toMatchObject({ source: "review", confirmed: false });
  expect(result).toMatchObject({
    source: "review", finding: null,
    streak: { status: "ok", story: null, decisive: null, trace: result.moves.map(move => move.after) },
    decided: { story: null, decisive: null, turning: [], causes: [] },
  });
  // The biggest counted mistake is still where every page opens. It is published apart from the
  // decisive move, so nothing treats it as a confirmed lesson.
  expect(result.summary).toMatchObject({ primary: null, biggest: 2, turningPoints: [] });
  expect(result).toMatchObject({ openPly: 2, streak: { openPly: 2 }, decided: { openPly: 2 } });
});

it("uses the bank's confirmed move and owner scores without running a new scan", async () => {
  const board = new Chess();
  for (const san of ["e4", "e5", "Bc4", "Nc6", "Qh5", "Nf6", "Qxf7#"]) board.move(san);
  const moves = board.history({ verbose: true });
  const fens = [moves[0]!.before, ...moves.map(m => m.after)];
  const scan = Object.fromEntries(fens.map((fen, i) => [`ply:${i}`, { fen, stepKey: `ply:${i}`, evaluatedAt: 1,
    eval: { cp: 0, mate: false, pv: moves[i] ? [moves[i].lan] : [] } }]));
  const record = { color: "black", pgn: board.pgn(), gameId: "test", pgnHash: "test", termination: "checkmate" } as GameRecord;
  const engine = vi.spyOn(analysisEngine, "analyse").mockRejectedValue(new Error("unexpected rescan"));
  const result = await analyseGame({ ...record, bank: { revision: "r1", scan, moments: [{
    revisionId: "test:r1", gameId: "test", pgnHash: "test", profileId: "r1", moveNumber: 3,
    playedSan: "Nf6", bestSan: "g6", tags: [], patternKey: "mate", ply: 5, fen: fens[5]!, playedUci: "g8f6", beforeWin: 68, afterWin: 0, drop: 68, momentId: "test:ply:5",
    kind: "blunder", bestUci: "g7g6", evidence: { tacticalLesson: true, cpBefore: 200, cpAfter: -9999, mateBefore: null,
      mateAfter: -1, classifierVersion: "test", bestLine: playLine(fens[5]!, ["g7g6"]), punishLine: playLine(fens[6]!, ["h5f7"]) },
  }] } }, () => {});
  const parsed = parseGame(record);
  const replay = buildReplay(parsed, 5, result);
  expect(replay).toMatchObject({ before: 68, after: 0, best: { san: "g6" }, source: "review",
    punish: { line: [{ san: "Qxf7#" }], mateIn: 1 }, actual: [{ san: "Qxf7#" }] });
  expect(buildReplay(parsed, 1, result)).toMatchObject({ before: 50, after: 50, best: { uci: "e7e5" } });
  expect(engine).not.toHaveBeenCalled();
  expect(result.streak.story).toMatchObject({ source: "review", practiceId: "test:ply:5", ply: 5, before: 68, after: 0, kind: "mate" });
  expect(result.decided.decisive).toMatchObject({ winBefore: 68, winAfter: 0 });
});

it("limits a peak comparison to rated losses in the same time class", () => {
  const games = Array.from({ length: 6 }, (_, index) => ({
    provider: "chesscom", rated: true, timeClass: "rapid", playedAt: index + 1,
    result: index ? "loss" : "win", myRating: 1500 - index,
  } as GameRecord));
  const selection = selectStreak([...games, { ...games[1]!, timeClass: "blitz" },
    { ...games[1]!, provider: "rematch" }, { ...games[1]!, rated: false }]);
  expect(selection.selection).toMatchObject({ rule: "peak", gamesSincePeak: 5 });
  expect(selection.losses).toEqual(games.slice(1).reverse());
});

async function reviewedPosition(fen: string, moves: string[], kind: "blunder" | "missed-threat" | "missed-tactic", best: string, replies: string[]) {
  const board = new Chess(fen);
  for (const move of moves) board.move(move);
  const history = board.history({ verbose: true });
  const first = history[0]!;
  const scan = Object.fromEntries([first.before, ...history.map(m => m.after)].map((fen, i) =>
    ["ply:" + i, { fen, stepKey: "ply:" + i, evaluatedAt: 1, eval: { cp: 0, mate: false,
      pv: history[i] ? [history[i].lan] : board.moves({ verbose: true }).slice(0, 1).map(move => move.lan) } }]));
  const record = { color: "white", pgn: board.pgn(), gameId: "test", pgnHash: "test", termination: "resigned" } as GameRecord;
  const beforeWin = kind === "missed-tactic" ? 71 : 59;
  const afterWin = kind === "missed-tactic" ? 55 : 9;
  return analyseGame({ ...record, bank: { revision: "r1", scan, moments: [{
    revisionId: "test:r1", gameId: "test", pgnHash: "test", profileId: "r1", moveNumber: Number(fen.split(" ")[5]),
    playedSan: first.san, bestSan: new Chess(fen).move(best).san, tags: [], patternKey: kind, ply: 0,
    fen, playedUci: first.lan, beforeWin, afterWin, drop: beforeWin - afterWin, momentId: "test:ply:0",
    kind, motif: ["hangingPiece"], bestUci: best, evidence: { tacticalLesson: true, cpBefore: 100, cpAfter: -250, mateBefore: null,
      mateAfter: null, classifierVersion: "test", bestLine: playLine(fen, [best]), punishLine: playLine(first.after, replies) },
  }] } }, () => {});
}

it("keeps a bishop taken on the final move visible despite a hypothetical trade", async () => {
  const result = await reviewedPosition("r3k2r/p1pqppb1/1pn1b1pp/1Q1n4/3P1B2/3BPN2/PP1N1PPP/R4RK1 w kq - 0 12",
    ["e4", "Nxf4"], "blunder", "f4g3", ["d5f4", "d4d5", "a7a6", "d5e6", "f7e6"]);
  expect(result.decided.causes).toEqual(["blunder"]);
  expect(result.replays[0]?.reply).toEqual(["d5f4"]);
  expect(result.streak.story).toMatchObject({ kind: "removed-guard", cost: { piece: { square: "f4", type: "b" } } });
});

it("accepts a confirmed threat even when the line also loses material", async () => {
  const result = await reviewedPosition("r1bqkr2/pp5p/2pb1n2/3pB1p1/QP6/2PBP3/P4PPP/RN3RK1 w q - 0 14",
    ["c4", "Bxe5", "cxd5", "Nxd5"], "missed-threat", "e5g3", ["d6e5", "b1a3", "e5a1", "f1a1"]);
  expect(result.decided.causes).toEqual(["threat", "blunder"]);
});

it("identifies an unplayed tactic even for a small drop", async () => {
  const result = await reviewedPosition("r5k1/pp3pp1/1q1r3p/3p1Q2/3P4/PP1pP3/5PPP/2R2RK1 w - - 0 22",
    ["Rfd1"], "missed-tactic", "f5d3", ["b6b3", "f5d3", "b3d3", "d1d3"]);
  expect(result.decided.causes).toEqual(["tactic"]);
  expect(result.finding?.headline).toContain("Qxd3");
});

it("shows a recovery and links the next confirmed drop in the replay", async () => {
  const board = new Chess();
  for (const move of ["e4", "e5", "Nf3", "Nc6", "Bc4", "Bc5"]) board.move(move);
  const h = board.history({ verbose: true });
  const scores = new Map([[h[0]!.after, 600], [h[2]!.before, 400]]);
  vi.spyOn(analysisEngine, "analyse").mockImplementation(async fen =>
    [{ move: "", pv: [], mate: null, cp: scores.get(fen) ?? 0 }]);
  const game = { color: "white", pgn: board.pgn(), gameId: "test", pgnHash: "test", termination: "resigned" } as GameRecord;
  const result = await analyseGame(game, () => {});
  expect(result.decided.story?.recovery).toMatchObject({ moveNumber: 2, later: { ply: 2, san: "Nf3" } });
  expect(buildReplay(parseGame(game), 0, result).recovery).toEqual(result.decided.story?.recovery);
  expect(buildReplay(parseGame(game), 2, result).recovery).toBeUndefined();
});
