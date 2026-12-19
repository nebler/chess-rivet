import { Chess } from "chess.js";
import { describe, expect, it } from "vitest";
import type { GameRecord } from "../../src/domain/types.ts";
import { buildGameSheet } from "../../src/domain/game-sheet.ts";
import { terminalScore } from "../../src/domain/threats.ts";
import { winChance, type Line } from "../../src/server/analysis/engine.ts";
import { reviewGame } from "../../src/server/analysis/review-game.ts";
import { accuracy, moveAccuracy, strength } from "../../src/server/analysis/review-scoring.ts";
import { reviewIndex, reviewKey } from "../../src/server/analysis/review.ts";

const game: GameRecord = {
  gameId: "test", provider: "chesscom", externalId: "test", pgnHash: "hash", pgn: "1. e4 e5",
  playedAt: 1, color: "white", result: "win", termination: "resigned", rated: true, timeControl: "180",
  timeClass: "blitz", myRating: 480, opponentRating: 500, opponent: "them", opening: "", url: "",
  importedAt: 1, reviewPhase: null, momentCount: 0,
};

function line(uci: string, cp = 0, mate: number | null = null): Line {
  const pv = uci.split(" ");
  return { move: pv[0]!, pv, cp, mate };
}

type Script = (fen: string) => readonly Line[];

// The bank's scan of a game, written by hand: one stored evaluation per position.
function sheetFrom(record: GameRecord, script: Script) {
  const chess = new Chess();
  chess.loadPgn(record.pgn);
  const history = chess.history({ verbose: true });
  const fens = [history[0]!.before, ...history.map(m => m.after)];
  const scan = Object.fromEntries(fens.map((fen, i) => {
    const best = script(fen)[0];
    const evaluation = best ? { cp: best.cp, mate: best.mate !== null, mateIn: best.mate, pv: best.pv }
      : terminalScore(new Chess(fen)) ?? { cp: 0, mate: false, pv: [] };
    return ["ply:" + i, { fen, eval: evaluation }];
  }));
  return buildGameSheet({ pgn: record.pgn, color: record.color, revision: "r1", scan, moments: [] })!;
}

function review(record: GameRecord, script: Script) {
  return reviewGame(record, sheetFrom(record, script), {
    // The second scripted line is the best alternative to the engine's choice.
    alternative: async fen => { const second = script(fen)[1]; return second ? winChance(second.cp) : null; },
  });
}

// Script the final decision and reply only. Earlier moves match the PV.
async function decision(pgn: string, candidates: Line[], reply?: Line) {
  const chess = new Chess();
  chess.loadPgn(pgn);
  const history = chess.history({ verbose: true });
  return review({ ...game, pgn }, (fen) => {
    if (fen === history.at(-1)!.before) return candidates;
    if (fen === chess.fen()) return reply ? [reply] : [];
    return [line(history.find(m => m.before === fen)!.lan)];
  });
}

describe("reviewing the PGN", () => {
  it("finds a dropped queen, replays the alternative and keeps partial clocks aligned", async () => {
    const result = await decision("1. e4 {[%clk 0:03:00]} e5 2. Qh5 {[%clk 0:02:52.4]} Nc6 3. Qxe5+",
      [line("f1c4 g7g6")], line("c6e5", 800));
    expect(result.moves.map(m => m.clock)).toEqual([180, null, 172.4, null, null]);
    expect(result.moves[0]).toMatchObject({ grade: "book", loss: 0, best: null });
    expect(result.moves[4]).toMatchObject({
      grade: "blunder", color: "white", moveNumber: 3, whiteBefore: 50, whiteAfter: 5, loss: 45,
      evalAfter: "-8.0", best: { san: "Bc4", uci: "f1c4" }, bestLine: ["Bc4", "g6"],
      reply: { san: "Nxe5", uci: "c6e5", from: "c6", to: "e5" }, replyLine: ["Nxe5"],
      note: "Loses the queen on e5 to Nxe5.",
    });
    expect(result.keyMoments).toEqual([4]);
    expect(result.white.counts.blunder).toBe(1);
    expect(result.black.counts.blunder).toBe(0);
  });

  it("recognizes allowing mate, missing it, and actually delivering it", async () => {
    const pgn = "1. e4 e5 2. Bc4 Nc6 3. Qh5 Nf6";
    const mate = line("h5f7", 9999, 1);
    const allowed = await decision(pgn, [line("g7g6")], mate);
    expect(allowed.moves.at(-1)).toMatchObject({
      color: "black", grade: "blunder", evalAfter: "M1", whiteAfter: 100, loss: 50,
      note: "Allows mate in 1.",
    });
    for (const cp of [-500, -360]) {
      const lost = await decision(pgn, [line("g7g6", cp)], mate);
      expect(lost.moves.at(-1)).toMatchObject({ grade: "mistake", note: "Already lost. This allows mate in 1." });
    }
    const missed = await decision(pgn + " 4. d3", [mate], line("f6h5", 900));
    expect(missed.moves.at(-1)).toMatchObject({ grade: "blunder", note: "Misses mate in 1." });
    const longer = await decision("1. h3", [line("e2e4")], line("e7e5", 9997, 3));
    expect(longer.moves[0]?.note).toBe("Allows mate in 3.");
    const played = await decision(pgn + " 4. Qxf7#", [mate]);
    expect(played.moves.at(-1)).toMatchObject({ whiteAfter: 100, evalAfter: "M0", loss: 0, grade: "best", reply: null, replyLine: [] });
  });

  it("flags 22.Rd4 missing mate in two even when the move still wins", async () => {
    const pgn = '[SetUp "1"]\n[FEN "r1bq1rk1/ppp3p1/5P2/3p3Q/8/4P1P1/PPp2PP1/2KR3R w - - 4 22"]\n\n22. Rd4';
    const mate = line("f6f7 f8f7 h5h8", 9998, 2);
    // A forced mate reads 100 and a huge material edge tops out at 98, as in the bank.
    for (const [cp, loss] of [[-700, 7], [-1500, 2]] as const) {
      const result = await decision(pgn, [mate], line("d8f6", cp));
      expect(result.moves[0]).toMatchObject({
        grade: "mistake", loss, note: "Misses mate in 2.", bestLine: ["f7+", "Rxf7", "Qh8#"], replyLine: ["Qxf6"],
      });
      expect(result.keyMoments).toEqual([0]);
    }
  });

  it("describes both players' quiet mistakes from the black owner's side", async () => {
    const positions = [line("e2e4", 300), line("e7e5", 300), line("d2d4", 300)];
    const result = await review({ ...game, color: "black", pgn: "1. h3 h6" }, () => [positions.shift()!]);
    expect(result.moves.map(move => move.note)).toEqual([
      "Your win chance was 25% with e4 and 75% after h3.",
      "Your win chance was 75% with e5 and 25% after h6.",
    ]);
  });

  it("accepts a different forced mate", async () => {
    const result = await decision('[SetUp "1"]\n[FEN "7k/5Q2/6K1/8/8/8/8/8 w - - 0 57"]\n\n57. Qf6+',
      [line("f7g7", 9999, 1)], line("h8g8 f6g7", -9999, -1));
    expect(result.moves[0]).toMatchObject({ grade: "good", note: null });
  });

  it("offers no reply after a game-ending repetition, even if the move cost a win", async () => {
    const result = await decision("1. Nf3 Nf6 2. Ng1 Ng8 3. Nf3 Nf6 4. Ng1 Ng8", [line("e7e5", 400)]);
    expect(result.moves.at(-1)).toMatchObject({ grade: "blunder", reply: null, replyLine: [], whiteAfter: 50 });
  });

  it("explains the stalemate on 57.Kf6 before the missed mate", async () => {
    const result = await decision('[SetUp "1"]\n[FEN "7k/5Q2/4K3/8/8/8/8/8 w - - 31 57"]\n\n57. Kf6',
      [line("f7a7 h8g8 e6f6 g8f8 a7f7", 9997, 3)]);
    expect(result.moves[0]).toMatchObject({ note: "Stalemates the opponent.", reply: null });
  });

  it("recognizes the third occurrence after 35.Ke3 using the actual game history", async () => {
    const result = await decision('[SetUp "1"]\n[FEN "7k/2p4P/1p2p1p1/4P3/p3r1PR/P1P2K2/1P1r4/7R b - - 4 29"]\n\n' +
      "29... Ree2 30. Rh6 Rf2+ 31. Ke3 Rde2+ 32. Kd4 Rd2+ 33. Ke3 Rfe2+ 34. Kf4 Rf2+ 35. Ke3", [line("f4g5", 430)]);
    expect(result.moves.at(-1)).toMatchObject({ note: "Repeats the position: the game is drawn.", reply: null });
  });

  it("handles a single legal escape from a setup FEN and an only saving move among alternatives", async () => {
    const result = await decision('[SetUp "1"]\n[FEN "7k/8/6K1/8/8/8/8/7R b - - 0 42"]\n\n42... Kg8',
      [line("h8g8", -9999, -1)], line("h1f1", 9999, 1));
    expect(result.moves[0]).toMatchObject({ grade: "forced", moveNumber: 42, color: "black" });
    const forced = await decision("1. e4 e5 2. Bc4 Nc6 3. Qh5 g6", [line("g7g6"), line("g8f6", -9999, -1)], line("h5f3"));
    expect(forced.moves.at(-1)?.grade).toBe("forced");
  });

  it.each([
    [0, 0, "good"], [0, 65, "inaccuracy"], [0, 133, "mistake"], [0, 300, "blunder"],
    [380, -90, "missed-win"], [380, -55, "blunder"],
  ])("grades %i before and %i for the opponent as %s", async (cp, reply, grade) => {
    const result = await decision("1. h3", [line("e2e4", cp)], line("e7e5", reply));
    expect(result.moves[0]?.grade).toBe(grade);
  });
});

describe("accuracy and estimated ratings", () => {
  it("clamps the published exponential and combines volatility and harmonic means by side", () => {
    expect(moveAccuracy(-1)).toBe(100);
    expect(moveAccuracy(12)).toBeCloseTo(58.01596, 4);
    expect(moveAccuracy(25)).toBeCloseTo(31.57155, 4);
    expect(moveAccuracy(100)).toBe(0);
    const moves = [
      { color: "white", whiteBefore: 50, whiteAfter: 50, loss: 0 },
      { color: "black", whiteBefore: 50, whiteAfter: 50, loss: 0 },
      { color: "white", whiteBefore: 50, whiteAfter: 38, loss: 12 },
    ] as const;
    expect(accuracy(moves, "white")).toBeCloseTo(((50 + 6 * 58.016) / 6.5 + 2 / (0.01 + 1 / 58.016)) / 2, 1);
    expect(accuracy(moves, "black")).toBe(100);
  });

  it("estimates only from the last 20 rated results per time class, including draws", () => {
    const draws = Array.from({ length: 20 }, () => ({ ...game, result: "draw" as const }));
    expect(strength(draws)).toEqual({ low: 420, center: 500, high: 580 });
    expect(strength(draws.slice(1))).toBeNull();
    const entries = [{ ...game, rated: false }, { ...game, timeClass: "rapid" as const }, ...draws, game]
      .map(game => ({ game, state: null }));
    expect(reviewIndex(entries).strength).toEqual([{ timeClass: "blitz", low: 420, center: 500, high: 580 }]);
  });

  it("keeps rating histories separate and invalidates by game, side and PGN", () => {
    const entries = [game, { ...game, timeClass: "rapid" as const }, { ...game, myRating: 490 }]
      .map(game => ({ game, state: null }));
    expect(reviewIndex(entries).games.map(g => g.ratingDelta)).toEqual([-10, null, null]);
    const keys = [game, { ...game, gameId: "2" }, { ...game, color: "black" as const }, { ...game, pgnHash: "new" }]
      .map(game => reviewKey("me", game, "r1"));
    // The same game for another player, or at another bank revision, is another saved review.
    keys.push(reviewKey("you", game, "r1"), reviewKey("me", game, "r2"));
    expect(new Set(keys).size).toBe(6);
  });

  it("leaves per-game estimates null on both sides and the index", async () => {
    const result = await decision(game.pgn, [line("e7e5")], line("g1f3"));
    expect(result.white.estimatedRating).toBeNull();
    expect(result.black.estimatedRating).toBeNull();
    const index = reviewIndex([{ game, state: { state: "done", result } }]);
    expect(index.games[0]).toMatchObject({ accuracy: 100, estimatedRating: null });
  });
});

describe("material notes from real games", () => {
  function materialDecision(fen: string, played: string, better: string, reply: string, cp: number, after: number) {
    const board = new Chess(fen);
    const variation = (san: string, score: number) => {
      const copy = new Chess(board.fen());
      return line(san.split(" ").map(s => copy.move(s).lan).join(" "), score);
    };
    const best = variation(better, cp);
    board.move(played);
    return decision(board.pgn(), [best], variation(reply, after));
  }

  it.each([
    ["4R3/5P2/8/5k1p/8/1KP5/8/3q4 w - - 5 68",
      "Kc4", "Kb2 Qd2+ Kb1 Qd3+ Kb2", 0, "Qa4+ Kd3 Qd7+ Kc2 Qxf7 Ra8", 580,
      "After Kc4, Qa4+ leads to Qxf7, winning the pawn on f7."],
    ["7k/2p4P/1p2prp1/2r5/p4P1R/P1P1P3/1P4P1/4K2R b K - 0 24",
      "Rd5", "Rb5 O-O Rxb2 Rd1 Rf8 Rd7", -110, "Ke2 Rb5 Rb1 e5 fxe5 Re6", 390,
      "After Rd5, Ke2 leads to fxe5, winning the pawn on e5."],
    ["5r2/2Q2p1k/4p1pP/4P3/3q4/p7/R7/2K2B2 b - - 1 38",
      "Qb2+", "Qf4+ Kc2 Qf2+ Kd3 Qxf1+ Ke3", 650, "Rxb2 axb2+ Kb1 Kxh6 Bc4 Kg7", 750,
      "Rxb2 wins the queen for a rook."],
    ["r5k1/p1pqrp1p/Ppbp2p1/8/1P3P2/2BBP1Q1/2P3PP/R5K1 b - - 2 20",
      "Bb5", "f5 Bc4+ d5 Rd1 Qe6 Bf1", 110, "Qg5 Qe6 Qxb5 Qxe3+ Kh1 c5", 460, "In this line, Black loses a bishop for a pawn."],
    ["r3r1k1/ppp1qpbp/2n2np1/6B1/4B3/2N1PQ1P/PPP2PP1/2KR3R w - - 1 14",
      "Bd3", "Bxc6 bxc6 Qxc6 Rab8 Nd5 Nxd5", 150, "Ne5 Qf4 c6 Be2 Qe6 Kb1", 150, "Misses Bxc6, winning a pawn after the trades."],
    ["r3r1k1/ppp1qpbp/2n2np1/6B1/4B3/2N1PQ1P/PPP2PP1/2KR3R w - - 1 14",
      "Bd3", "Bxc6 bxc6 Qxc6 Rab8 Nd5 Nxd5", 300, "Ne5 Qf4 c6 Be2 Qe6 Kb1", 300, "Your win chance was 75% with Bxc6 and 25% after Bd3."],
    ["r1bq1r1Q/ppp2kp1/5p2/3pP3/4p3/3BP1P1/PPP2PP1/2KR3R b - - 0 17",
      "exd3", "Rxh8 Rxh8 Qxh8 Bf1 Be6 exf6", 860, "Qh5+ Ke7 Rxd3 Be6 Qg6 fxe5", -100,
      "Misses Rxh8, taking the queen on h8."],
    ["r3r1k1/pp4bp/2n1p1p1/6N1/3q2n1/6B1/P1PN1PPP/R2QR1K1 w - - 4 17",
      "Nxe6", "Rb1 Nge5 Rxb7 Rad8 Nge4 Re7", 210, "Qxa1 Qxa1 Bxa1 Rxa1", 650,
      "Loses the rook on a1 for a bishop after Qxa1."],
    ["r3r1k1/pp4bp/2n1p1p1/6N1/3q2n1/6B1/P1PN1PPP/R2QR1K1 w - - 4 17",
      "Nxe6", "Rb1 Nge5 Rxb7 Rad8 Nge4 Re7", 210, "Qxa1", 650, "Your win chance was 68% with Rb1 and 8% after Nxe6."],
    ["4k1nr/pp5p/5pp1/8/5B2/P2nPP2/1r4PP/RN1K3R w k - 0 18",
      "Bc7", "Nd2 Ne7 Bg3 Kf7 Ke2 Rc8", -90, "Rxg2 Rf1 Nb2+ Kc1 Kd7 Ba5", 530, "Bc7 loses the pawn on g2 to Rxg2."],
    ["r1b1kr2/pp3Npp/3p4/2b1p3/1nB1p1nq/7P/PPP2PP1/RNBQ1RK1 w q - 1 13",
      "Nc3", "Nxd6+ Ke7 Nxc8+ Raxc8 Qxg4 Qxg4", 0, "Nxf2 Rxf2 Bxf2+ Kh1 Rxf7 Bg5", 550, "In this line, White loses a rook and a pawn."],
    ["r1bq2k1/ppp3p1/5r2/3p3Q/3R4/4P1P1/PPp2PP1/2K4R w - - 0 23",
      "Rg4", "Qh8+ Kf7 Qxd8 Be6 Qxc7+ Kg6", 860, "Bxg4 Qxg4 Qe8 Kxc2 Rxf2+ Kb1", 770,
      "Misses Qh8+, which wins the queen on d8. Bxg4 takes the rook."],
    ["3r2k1/p4p1p/2PN2p1/2PB4/1q4b1/8/r4PPP/2R2RK1 w - - 1 24",
      "c7", "Bxf7+ Kg7 Bxa2 Qd2 Bc4 Rf8", 270, "Rxd6 cxd6 Rd2 c8=Q+ Bxc8 Rxc8+", -10,
      "Misses Bxf7+, which wins the rook on a2."],
    ["3r2k1/p1P2p1p/3N2p1/2PB4/1q4b1/8/r4PPP/2R2RK1 b - - 0 24",
      "Ra8", "Rxd6 cxd6 Rd2 c8=Q+ Bxc8 Rxc8+", -10, "Bxa8 Rb2 Bf3 Be6 c8=R+ Bxc8", 550,
      "Loses the rook on a8 to Bxa8."],
    ["4R3/5P2/8/5k1p/2K5/2P5/8/1q6 b - - 20 75",
      "Qe4+", "Qa2+ Kd3 Qxf7 Re1 Qd5+ Kc2", 630, "Rxe4 Kxe4 f8=Q Ke5 Qb8+ Ke6", 850,
      "Rxe4 wins the queen for a rook. White can promote to a queen with f8=Q."],
    ["rnb2rk1/pp2ppbp/5np1/2p1P1B1/2P5/2N2N2/PP3PPP/3RKB1R b K - 0 9",
      "Ne8", "Nfd7 Nd5 Nc6 Bxe7 Re8 Bd6", -30, "Bxe7 Nd7 e6 fxe6 Bxf8 Nxf8", 500,
      "In this line, Black loses a rook for a bishop."],
  ] as const)("keeps both variations for %s after %s", async (fen, played, better, cp, reply, after, expected) => {
    const result = await materialDecision(fen, played, better, reply, cp, after);
    expect(result.moves[0]).toMatchObject({
      note: expected, bestLine: better.split(" "), replyLine: reply.split(" "), reply: { san: reply.split(" ")[0] },
    });
  });

  it.each([
    ["r1b2rk1/p4p1p/6p1/1N1pp3/3q4/1P1P1Q2/P4PPP/2R2RK1 b - - 0 20",
      "Bg4", "Qf4 Qxf4 exf4 Nc7 Rb8 Nxd5", "Nxd4 Bxf3 Nxf3 f6 Nd2 Kg7", "In this line, Black loses a bishop."],
    ["3r1rk1/2p1qp2/p3p1pp/1p2P1P1/b2R1P2/2P1P3/PP2Q3/2K2B1R w - - 0 20",
      "gxh6", "Rxh6 Kg7 Qh2 Rh8 Rxd8 Qxd8", "b4 Qxa6 Ra8 Qc4 c5 Rd6", "Your win chance was 75% with Rxh6 and 25% after gxh6."],
    ["3r1r2/2p2p1k/p3p1pP/1p2P3/b2R1P2/qPP1P3/P3Q3/2K2B1R w - - 1 22",
      "Kb1", "Qb2 Qe7 Bg2 Rb8 Rhd1 a5", "Rxd4 cxd4 Bxb3 axb3 Qxb3+ Kc1", "Your win chance was 75% with Qb2 and 25% after Kb1."],
    ["5r2/2p2p1k/4p1pP/p3P3/1q1P1P2/8/1K6/1Q3B1R w - - 0 32",
      "Kc1", "Kc2 Qxd4 Bd3 Qf2+ Kc3 Rd8", "Qxd4 Qb7 Qxf4+ Kb1 Rd8 Ba6", "In this line, White loses two pawns."],
    ["5r2/2Q2p1k/4p1pP/4P3/8/p7/Rq6/2K2B2 w - - 2 39",
      "Kd1", "Rxb2 axb2+ Kb1 Kxh6 Bc4 Kg7", "Qxa2 Qd6 Qb3+ Ke2 Qc4+ Kf2", "Misses Rxb2, winning the queen for a rook."],
    ["r1bq1rk1/pp3pbp/2np1np1/6N1/2B5/8/PPP2PPP/RNBQ1RK1 b - - 1 10",
      "Re8", "d5 Be2 Re8 Nf3 Ne4 Nbd2", "Bxf7+ Kh8 Bxe8 Qxe8 Re1 Qg8", "Loses the rook on e8 and a pawn for a bishop after Bxf7+."],
    ["r3r1k1/pp4bp/2n1p1p1/6N1/3q2n1/6B1/P1PN1PPP/R2QR1K1 w - - 4 17",
      "Nxe6", "Rb1 Nge5 Rxb7 Rad8 Nge4 Re7", "Qxa1 Qxa1 Bxa1 f3 Nh6 Rxa1", "Loses the rook on a1 for a bishop after Qxa1."],
    ["r3r1k1/pp4bp/2n1N1p1/8/3q2n1/6B1/P1PN1PPP/R2QR1K1 b - - 0 17",
      "Be5", "Qxa1 Qxa1 Bxa1 f3 Nh6 Rxa1", "Nxd4 Bxd4 Qxg4 Bxa1 Rxa1 Rad8", "Doesn't save the queen on d4 from Nxd4."],
    ["r2q1r2/pp3pkp/3pp1p1/5b2/4n2N/1P1QP3/P1P1BPPP/R4RK1 w - - 0 15",
      // The line ends with the queens coming off and White about to take the knight on g3: the shared
      // material fact names no loss there, so the note may not name the knight either (Analysis does not).
      "Bf3", "Nxf5+ gxf5 c4 d5 cxd5 Qxd5", "Qxh4 g3 Nxg3 Qc3+ Qf6 Qxf6+", "Your win chance was 75% with Nxf5+ and 25% after Bf3."],
    ["r1bq1rk1/ppp2pbp/2n1p1p1/3p4/3PN2N/1P1BP3/PBP2PPP/R2QK2R b KQ - 0 10",
      "Qxh4", "dxe4 Nxg6 hxg6 Bxe4 Qh4 Bxc6", "Nd2 e5 Nf3 Qe7 Nxe5 Nxe5", "Your win chance was 25% with dxe4 and 75% after Qxh4."],
    ["r1b2rk1/p1p2pbp/1p2p1p1/3p4/N2P3q/1P1PP3/PB3PPP/R2Q1RK1 b - - 0 14",
      "c5", "Bd7 Rc1 Rfc8 Nc3 Qe7 Re1", "dxc5 Bxb2 Nxb2 bxc5 Rc1 Ba6", "Your win chance was 25% with Bd7 and 75% after c5."],
  ] as const)("checks %s after %s", async (fen, played, better, reply, expected) => {
    const result = await materialDecision(fen, played, better, reply, 300, 300);
    expect(result.moves[0]?.note).toBe(expected);
  });
});
