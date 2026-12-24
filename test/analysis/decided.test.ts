import { Chess } from "chess.js";
import { describe, expect, it } from "vitest";
import { analyseDecided, parseClocks } from "../../src/server/analysis/decided-analyse.ts";
import type { Line } from "../../src/server/analysis/engine.ts";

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
