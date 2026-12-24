import { Chess } from "chess.js";
import { describe, expect, it } from "vitest";
import { analyseDecided, parseClocks, type DecidedResult } from "../../src/server/analysis/decided-analyse.ts";
import type { Line } from "../../src/server/analysis/engine.ts";
import { answers, clockText, finding, lineText, moveText, tally, verdict } from "../../src/web/analysis/decided/copy.ts";

const winChance = (cp: number) => Math.round(50 + 50 * (2 / (1 + Math.exp(-0.00368208 * Math.max(-1500, Math.min(1500, cp)))) - 1));

/** A fake engine: material from the side to move, plus scripted lines (with an optional mate) for chosen positions. */
function fakeEngine(script: Record<string, { pv: string[]; mate?: number }>) {
  const value: Record<string, number> = { p: 100, n: 300, b: 300, r: 500, q: 900, k: 0 };
  return async (fen: string): Promise<readonly Line[]> => {
    const chess = new Chess(fen);
    let cp = 0;
    for (const rank of chess.board()) for (const p of rank) if (p) cp += (p.color === chess.turn() ? 1 : -1) * value[p.type]!;
    const line = script[fen.split(" ").slice(0, 2).join(" ")];
    if (line) return [{ move: line.pv[0]!, cp: line.mate ? 10000 - line.mate : cp, mate: line.mate ?? null, pv: line.pv }];
    return [{ move: chess.moves({ verbose: true })[0]!.lan, cp, mate: null, pv: [chess.moves({ verbose: true })[0]!.lan] }];
  };
}

// Scholar's mate: Black plays 3…Nf6?? while the queen and bishop already hit f7.
const PGN = `[White "them"]
[Black "me"]
[TimeControl "600"]
[Result "1-0"]

1. e4 {[%clk 0:09:58]} 1... e5 {[%clk 0:09:55]} 2. Bc4 {[%clk 0:09:56]} 2... Nc6 {[%clk 0:09:50]} 3. Qh5 {[%clk 0:09:50]} 3... Nf6 {[%clk 0:09:20]} 4. Qxf7# {[%clk 0:09:45]} 1-0`;

describe("decided analysis", () => {
  it("parses Chess.com clocks", () => {
    expect(parseClocks(PGN)).toHaveLength(7);
    expect(parseClocks("1. e4 {[%clk 0:06:40.5]}")).toEqual([400.5]);
  });

  it("finds the decisive move, the threat that was already there, and the clock", async () => {
    const game = new Chess();
    game.loadPgn(PGN);
    const h = game.history({ verbose: true });
    const afterNf6 = h[5]!.after.split(" ").slice(0, 2).join(" ");
    const r = await analyseDecided("g1", PGN, "black", "checkmated", fakeEngine({ [afterNf6]: { pv: ["h5f7"], mate: 1 } }), winChance);
    expect(r.curve).toHaveLength(h.length + 1);
    expect(r.curve.at(-1)).toBe(0);
    expect(r.clock).toMatchObject({ has: true, base: 600, lostOnTime: false });
    expect(r.decisive).toMatchObject({ ply: 6, san: "Nf6", mateIn: 1, clockLeft: 590, spent: 30, reply: ["Qxf7#"] });
    expect(r.decisive?.threat).toMatchObject({ from: "h5", to: "f7", attacker: "queen", target: "pawn", existedBefore: true, movedThere: false, defenders: 1 });
    expect(r.causes[0]).toBe("threat");
  });

  it("scales the low-clock threshold to the starting time in blitz", async () => {
    const blitz = PGN.replace("600", "180").replaceAll("0:09:", "0:00:").replaceAll("0:00:50", "0:00:25");
    const result = (pgn: string) => analyseDecided("g", pgn, "black", "checkmated", fakeEngine({}), winChance, { decisivePly: 6 });
    expect((await result(blitz)).causes).not.toContain("clock");
    expect((await result(blitz.replaceAll("0:00:25", "0:00:12"))).causes).toContain("clock");
  });

  it("reads a Chess.com timeout as a loss on time", async () => {
    const r = await analyseDecided("g2", PGN, "black", "timeout", fakeEngine({}), winChance);
    expect(r.clock.lostOnTime).toBe(true);
  });
});

describe("decided words", () => {
  it("numbers moves as a book does", () => {
    expect(moveText(23, "e4")).toBe("12.e4");
    expect(moveText(24, "Nxf4")).toBe("12…Nxf4");
    expect(lineText(24, ["Nxf4", "d5", "Nxd3"])).toBe("12…Nxf4 13.d5 Nxd3");
    expect(clockText(400.6)).toBe("6:40");
  });

  const base: DecidedResult = {
    gameId: "x", color: "white", plies: [], curve: [50, 50, 58, 11], turning: [3],
    decisive: {
      ply: 23, moveNumber: 12, san: "e4", uci: "e3e4", fenBefore: "", fenAfter: "", winBefore: 58, winAfter: 11,
      bestSan: "Bg3", reply: ["Nxf4", "d5"], replyUci: ["d5f4", "d4d5"], actualReply: "Nxf4",
      threat: { at: 0, from: "d5", to: "f4", attacker: "knight", target: "bishop", existedBefore: true, movedThere: false, defenders: 0, forks: [] },
      materialLost: 3, mateIn: null, clockLeft: 411, spent: 30,
    },
    peak: { ply: 0, win: 58 },
    clock: { has: true, base: 600, increment: 0, lostOnTime: false, lowest: 380, finalWin: 10 },
    termination: "resigned", causes: ["threat"],
  };

  it("answers a wrong clock guess with the time that was left", () => {
    expect(verdict("clock", base)).toEqual(["Not the clock. You had 6:51 left when it turned.", "It was move 12: their knight already attacked your bishop."]);
  });

  it("names the threat precisely", () => {
    expect(finding(base.decisive!)).toBe("Their knight on d5 already attacked your bishop on f4. Nothing guarded it. You played 12.e4; 12…Nxf4 takes it.");
  });

  it("keeps an honest tally", () => {
    expect(tally({ a: "clock", b: "clock" }, {})).toBeNull();
    expect(tally({ a: "clock", b: "clock", c: "threat" }, { a: ["clock"], b: ["clock"], c: ["move"] })).toBeNull();
    expect(tally({ a: "clock", b: "clock", c: "clock", d: "threat" }, { a: ["threat"], b: ["clock"], c: ["blunder"], d: ["threat"] }))
      .toBe("Your first guess matched in 2 of 4 losses. Most common miss was guessing the clock (2).");
  });
});

describe("a missed threat that takes a piece", () => {
  const result = (fenBefore: string, san: string, from: string, to: string, causes: readonly string[] = ["threat"]) =>
    ({ causes, decisive: { fenBefore, san, threat: { from, to, at: 0 } } }) as unknown as DecidedResult;

  it("also accepts Hanging piece as the answer", () => {
    // 12.Bxg7 leaves the queen on g4 to the bishop on c8.
    const queen = "rnbq1b1r/p3k1pp/2p5/1p1pB3/6Q1/2NBP3/PPP2PPP/R3K2R w KQ - 4 12";
    expect(answers(result(queen, "Bxg7", "c8", "g4"))).toEqual(["threat", "blunder"]);
    expect(answers(result(queen, "Bxg7", "c8", "g4", ["slip"]))).toEqual(["slip"]);
  });

  it("does not when the capture is an even trade", () => {
    // 21.cxb4 Bxg2 Rxg2 is bishop for bishop.
    const trade = "r4bnr/3k4/2p1pp2/p2p4/1p1Pb1Pp/N1P1P2P/PP1NKPBB/6R1 w - - 0 21";
    expect(answers(result(trade, "cxb4", "e4", "g2"))).toEqual(["threat"]);
  });
});
