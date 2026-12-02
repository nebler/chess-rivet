import { Chess } from "chess.js";
import { describe, expect, it } from "vitest";
import { classifyReviewedGame } from "../../src/domain/classify.ts";
import { endingTheme, materialSignature, nonPawnPieces } from "../../src/domain/motifs.ts";
import { CONFIRM_NODES, RECHECK_NODES, playLine, scoreFor, terminalScore } from "../../src/domain/threats.ts";
import type { Color, GameOutcome, PositionEvaluation } from "../../src/domain/types.ts";

const QUEEN_WIN = "k7/8/2K5/2Q5/8/8/8/8 w - - 0 1";
const SIX_PIECES = "rq2k3/pppppppp/8/8/8/8/PPPPPPPP/RQ2KBN1 w - - 0 1";
const cpFor = (win: number) => Math.log(win / (100 - win)) / 0.00368208;
const evaluation = (win: number, ...pv: string[]): PositionEvaluation => ({ cp: cpFor(win), mate: false, pv });
const mate = (...pv: string[]): PositionEvaluation => ({ cp: 9999, mate: true, mateIn: 1, pv });

function classify(
  fen: string, played: string, best: string, before: number, after: number,
  options?: {
    playerColor?: Color;
    result?: GameOutcome;
    recheck?: number;
    exactConversion?: Parameters<typeof classifyReviewedGame>[0]["exactConversion"];
    seenNodes?: number[];
  },
) {
  const board = new Chess(fen);
  board.move(played);
  return classifyReviewedGame({
    moves: board.history({ verbose: true }),
    evaluations: [evaluation(before, best), evaluation(100 - after)],
    playerColor: options?.playerColor ?? "white",
    result: options?.result ?? "loss",
    termination: "test",
    ...(options?.exactConversion && { exactConversion: options.exactConversion }),
    search: async (position, nodes, forced) => {
      options?.seenNodes?.push(nodes);
      if (position.fen() === board.fen()) {
        return evaluation(100 - after, position.moves({ verbose: true })[0]!.lan);
      }
      if (!forced) return evaluation(before, best);
      if (forced === played) return evaluation(nodes === RECHECK_NODES ? options?.recheck ?? after : after, played);
      return evaluation(50, forced);
    },
  });
}

describe("conversion and scoring fixtures", () => {
  it("counts a queen and annotates the first queen-versus-king stalemate", async () => {
    expect(nonPawnPieces(QUEEN_WIN)).toBe(1);
    const [moment] = await classify(QUEEN_WIN, "c5b6", "c5a5", 97, 50, { result: "draw" });
    expect(moment).toMatchObject({
      kind: "thrown-win", afterWin: 50, phase: "endgame", motif: ["queenEndgame"],
      conversion: {
        entryPly: 0, source: "engine", result: "draw", termination: "test",
        entry: { player: [1, 0, 0, 0, 0], opponent: [0, 0, 0, 0, 0] },
      },
    });
    expect(moment?.explanation[0]).toContain("Qb6 stalemates");
  });

  it("applies the same stalemate rule from Black's perspective", async () => {
    const [moment] = await classify("8/8/8/8/2q5/2k5/8/K7 b - - 0 1", "c4b3", "c4a4",
      97, 50, { playerColor: "black", result: "draw" });
    expect(moment).toMatchObject({ kind: "thrown-win", afterWin: 50 });
  });

  it("uses the halfmove clock for a cursed queen ending", async () => {
    const fen = QUEEN_WIN.replace("0 1", "99 1");
    const line = playLine(new Chess(fen), ["c5a5", "a8b8", "a5b6"]);
    expect(line.steps).toHaveLength(1);
    expect(line.end.isDrawByFiftyMoves()).toBe(true);
    expect(await classify(fen, "c5a5", "c5d6", 97, 50, {
      exactConversion: async () => ({ root: "draw", child: "draw" }),
    })).not.toEqual(expect.arrayContaining([expect.objectContaining({ kind: "thrown-win" })]));
  });

  it("counts no pieces for the drawn rook pawn against the corner king", () => {
    const fen = "k7/P7/K7/8/8/8/8/8 w - - 0 1";
    expect(nonPawnPieces(fen)).toBe(0);
    expect(endingTheme(fen)).toBe("pawnEndgame");
    expect(materialSignature(new Chess(fen), "w")).toEqual({
      player: [0, 0, 0, 0, 1], opponent: [0, 0, 0, 0, 0],
    });
  });

  it.each([["e7e8q", "queenEndgame"], ["e7e8r", "rookEndgame"]] as const)(
    "recounts a promoted piece on the %s line", (move, theme) => {
      const root = new Chess("8/4P1k1/8/8/8/8/1p4K1/8 w - - 0 1");
      expect(nonPawnPieces(root.fen())).toBe(0);
      const child = playLine(root, [move]).end;
      expect(nonPawnPieces(child.fen())).toBe(1);
      expect(endingTheme(child.fen())).toBe(theme);
    },
  );

  it.each([
    ["7k/8/8/8/8/8/R7/1Q4K1 w - - 0 1", "a2a7", "queenRookEndgame"],
    ["8/1P2K2r/8/8/8/8/1R6/7k w - - 0 1", "e7f6", "rookEndgame"],
    [QUEEN_WIN, "c5a5", "queenEndgame"],
  ] as const)("preserves an exact win with %s %s regardless of DTZ", async (fen, played, theme) => {
    expect(endingTheme(fen)).toBe(theme);
    const best = new Chess(fen).moves({ verbose: true }).find((move) => move.lan !== played)!.lan;
    const moments = await classify(fen, played, best, 95, 89, {
      exactConversion: async () => ({ root: "win", child: "loss" }),
    });
    expect(moments).toEqual([]);
  });

  it("scores a legal Black mating move from both perspectives", () => {
    const root = new Chess("8/8/8/8/8/2k5/2q5/K7 b - - 0 1");
    const child = playLine(root, ["c2b2"]);
    expect(child.steps[0]?.san).toBe("Qb2#");
    const score = terminalScore(child.end)!;
    expect(scoreFor(score, child.end.turn(), "b")).toBe(100);
    expect(scoreFor(score, child.end.turn(), "w")).toBe(0);
  });

  it.each([[95, 84], [95, 83], [93, 87], [95, 89]] as const)(
    "counts the first crossing of 90 even below the ordinary drop floor (%d to %d)", async (before, after) => {
      expect(nonPawnPieces(SIX_PIECES)).toBe(6);
      expect(new Chess(SIX_PIECES).board().flat().filter(Boolean)).toHaveLength(24);
      const [moment] = await classify(SIX_PIECES, "e2e4", "d2d4", before, after);
      expect(moment).toMatchObject({ kind: "thrown-win", phase: "endgame" });
      expect(moment?.drop).toBeCloseTo(before - after);
    },
  );

  it("records only the first crossing after a recovery in the same game", async () => {
    const { moves } = playLine(new Chess(SIX_PIECES), ["e2e4", "e7e5", "f2f4"]);
    const selected = await classifyReviewedGame({
      moves, evaluations: [evaluation(93), evaluation(13), evaluation(93), evaluation(13)],
      playerColor: "white", result: "draw", termination: "agreed", maxMoments: 3,
      search: async (board, _nodes, forced) => {
        if (board.turn() === "b") return evaluation(13, board.moves({ verbose: true })[0]!.lan);
        return forced ? evaluation(87, forced) : evaluation(93, "d2d4");
      },
    });
    expect(selected).toHaveLength(1);
    expect(selected[0]).toMatchObject({ kind: "thrown-win", ply: 0, conversion: { entryPly: 0 } });
  });

  it("bounds conversion probes in chronological order", async () => {
    const { moves } = playLine(new Chess(SIX_PIECES), ["e2e4", "e7e5", "f2f4"]);
    const roots: string[] = [];
    await classifyReviewedGame({
      moves, evaluations: [evaluation(96), evaluation(12), evaluation(96), evaluation(12)],
      playerColor: "white", result: "draw", termination: "agreed", maxConversionCandidates: 1,
      search: async (board, _nodes, forced) => {
        if (forced) return evaluation(95, forced);
        roots.push(board.fen());
        return evaluation(97, "d2d4");
      },
    });
    expect(roots).toEqual([moves[0]!.before]);
  });

  it("requires a draw or loss for the game-level conversion moment", async () => {
    expect(await classify(SIX_PIECES, "e2e4", "d2d4", 95, 89, { result: "win" })).toEqual([]);
  });

  it.each([[99, 91], [8, 1]] as const)("suppresses ordinary teaching at %d to %d", async (before, after) => {
    expect(await classify(SIX_PIECES, "e2e4", "d2d4", before, after)).toEqual([]);
  });

  it.each([[62, true], [61.999, false]] as const)("checks the unrounded 12-point floor at %d", async (before, eligible) => {
    const moments = await classify(SIX_PIECES, "e2e4", "d2d4", before, 50);
    expect(moments.length > 0).toBe(eligible);
  });

  it("withholds a move if the confirmation drops from 13 to 10 on recheck", async () => {
    const seenNodes: number[] = [];
    expect(await classify(SIX_PIECES, "e2e4", "d2d4", 63, 50, { recheck: 53, seenNodes })).toEqual([]);
    expect(seenNodes).toContain(CONFIRM_NODES);
    expect(seenNodes).toContain(RECHECK_NODES);
  });

  it("gives a slower winning mate zero score drop", () => {
    const mateInFour = { cp: 9996, mate: true, mateIn: 4, pv: [] };
    expect(scoreFor(mate("f7f8"), "w", "w") - scoreFor(mateInFour, "w", "w")).toBe(0);
  });

  it("distinguishes a legal checkmate from a stalemate", () => {
    const root = new Chess("7k/5Q2/6K1/8/8/8/8/8 w - - 0 1");
    const mateChild = playLine(root, ["f7f8"]).end;
    const stalemate = playLine(root, ["f7e6"]).end;
    expect(scoreFor(terminalScore(mateChild)!, mateChild.turn(), "w")).toBe(100);
    expect(scoreFor(terminalScore(stalemate)!, stalemate.turn(), "w")).toBe(50);
  });

  it("recognizes repetition from the source history even when the final FEN has legal moves", () => {
    const board = new Chess();
    const cycle = ["g1f3", "g8f6", "f3g1", "f6g8"];
    const { end, steps } = playLine(board, [...cycle, ...cycle, "e2e4"], 9);
    expect(steps).toHaveLength(8);
    expect(terminalScore(end)?.cp).toBe(0);
    expect(terminalScore(new Chess(end.fen()))).toBeNull();
  });
});

it("emits one versioned entry for a won game with zero moments", async () => {
  const { moves } = playLine(new Chess(QUEEN_WIN), ["c5a5", "a8b8", "a5b6"]);
  const entries: unknown[] = [];
  expect(moves).toHaveLength(3);
  const moments = await classifyReviewedGame({
    moves, evaluations: [evaluation(96), evaluation(4), evaluation(96), evaluation(4)],
    playerColor: "white", result: "win", termination: "resignation",
    onConversionEntry: (entry) => entries.push(entry),
    search: async () => { throw new Error("No mistake needs confirmation"); },
  });
  expect(moments).toEqual([]);
  expect(entries).toEqual([{
    version: 1, entryPly: 0, entry: { player: [1, 0, 0, 0, 0], opponent: [0, 0, 0, 0, 0] },
    result: "win", termination: "resignation",
  }]);
});

it("uses the exact child outcome even when the played engine score stays above 90", async () => {
  const tried: string[] = [];
  const moments = await classify(QUEEN_WIN, "c5a5", "c5a3", 96, 93, {
    exactConversion: async (_root, _after, move) => {
      tried.push(move.lan);
      return { root: "win", child: move.lan === "c5a5" ? "draw" : "loss" };
    },
  });
  expect(tried).toEqual(["c5a5", "c5a3"]);
  expect(moments[0]).toMatchObject({
    kind: "thrown-win", conversion: { source: "tablebase" }, bestLine: [{ uci: "c5a3" }],
  });
});
