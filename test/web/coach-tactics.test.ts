import { describe, it, expect } from "vitest";
import { Chess, type Color } from "chess.js";
import { candidates, tactics } from "../../src/web/coach/tactics.ts";

const game = (fen: string, sans: string[]) => {
  const b = new Chess(fen);
  for (const s of sans) b.move(s);
  return b.history({ verbose: true });
};
const run = (fen: string, sans: string[], color: Color = "w") => tactics(game(fen, sans), color);
const ids = (fen: string, sans: string[], color: Color = "w") => run(fen, sans, color).map((i) => i.concept);

// Every insight must be internally consistent: fen matches the ply and the worked line is legal.
function consistent(fen: string, sans: string[], color: Color = "w") {
  const moves = game(fen, sans);
  const out = tactics(moves, color);
  for (const i of out) {
    expect(i.fen).toBe(moves[i.ply]!.before);
    expect(moves[i.ply]!.color).toBe(color);
    expect(i.answers.length).toBeGreaterThan(0);
    expect(i.concept).toMatch(/^[a-z]+(-[a-z]+)*$/);
    expect(/In the game|Possible/.test(i.why)).toBe(true);
    const b = new Chess(i.fen);
    for (const s of i.steps) {
      expect(b.move(s.san).san).toBe(s.san);
      for (const mk of s.marks) expect(mk).toMatch(/^!?[a-h][1-8]([a-h][1-8])?$/);
    }
  }
  return out;
}

describe("coach tactics", () => {
  it("never teaches a stalemating capture instead of a winning pawn push", () => {
    const fen = "8/3R4/7P/1NB3R1/P7/6Pk/5P2/6Kb w - - 3 40";
    const b = new Chess(fen);
    b.move("Kxh1");
    expect(b.isStalemate()).toBe(true);
    expect(ids(fen, ["h7"])).not.toContain("free-piece");
  });

  it("checks whether a cheaper attacker can win a defended queen in return", () => {
    for (const [fen, capture, reply] of [
      ["r1b1r1k1/pp3pbp/2n2np1/3pq3/2B2B2/P1N2P2/1P1Q2PP/2KR2NR b - - 1 15", "dxc4", "Bxe5"],
      ["2kr3r/pp3pp1/2p1pq2/2Pp1b1p/7R/3QPNP1/PP2BnP1/R3K3 w Q - 0 19", "Kxf2", "Bxd3"],
    ] as const) {
      const b = new Chess(fen);
      const move = b.move(capture);
      expect(b.move(reply).captured).toBe("q");
      const items = consistent(fen, [capture, reply], move.color);
      expect(items.filter((i) => i.concept === "free-piece").flatMap((i) => i.answers)).not.toContain(
        move.to,
      );
    }
  });

  it("tracks a stationary target through quiet moves, but stops when it moves", () => {
    const fen = "4k3/8/8/n7/8/8/8/R3K3 w - - 0 30";
    const spots = (line: string[]) => consistent(fen, line).filter((i) => i.concept === "free-piece");
    expect(spots(["Kf2", "Kd8", "Kg3", "Ke8", "Rxa5"]).map((i) => i.outcome)).toEqual(["found"]);
    expect(spots(["Kf2", "Nb7", "Kg3", "Na5", "Rxa5"])).toContainEqual(
      expect.objectContaining({ ply: 0, outcome: "missed" }),
    );
  });

  it("grades only the most valuable safe targets, with ties", () => {
    const [queen] = consistent("4k3/8/1q6/3N4/7n/8/8/4K2R w - - 0 30", ["Rxh4"]);
    expect(queen).toMatchObject({ outcome: "missed", answers: ["b6"] });
    const [tie] = consistent("4k3/8/1b6/3N4/7n/8/8/4K2R w - - 0 30", ["Rxh4"]);
    expect(new Set(tie!.answers)).toEqual(new Set(["h4", "b6"]));
  });

  it("credits a queen-winning check ahead of the spare knight", () => {
    const xs = consistent("q3k3/8/8/3N3n/8/8/8/4K2R w - - 0 30", ["Nc7+", "Kd7", "Nxa8"]);
    expect(xs.find((i) => i.ply === 0)).toMatchObject({ concept: "forking-check", outcome: "found" });
  });

  it("remembers a trade across an intervening check", () => {
    const xs = consistent("4k3/8/8/3n4/8/2N5/8/2RQK3 b - - 0 30", ["Nxc3", "Qe2+", "Kd8", "Rxc3"]);
    expect(xs.filter((i) => i.concept === "free-piece")).toEqual([]);
  });

  it("finds a free piece the player missed and took", () => {
    const fen = "4k3/8/8/n7/8/8/8/R3K3 w - - 0 30";
    const [missed] = consistent(fen, ["Kf2"]);
    expect(missed).toMatchObject({
      concept: "free-piece",
      outcome: "missed",
      answers: ["a5"],
    });
    expect(missed!.why).toContain("was possible");
    expect(consistent(fen, ["Rxa5"])[0]).toMatchObject({
      concept: "free-piece",
      outcome: "found",
    });
  });
  it("treats an ordinary recapture as a trade, for either colour", () => {
    // Black takes the knight on c3 and White takes back: nothing was won.
    const white = "4k3/8/8/3n4/8/2N5/8/2R1K3 b - - 0 30";
    expect(ids(white, ["Nxc3", "Rxc3"])).not.toContain("free-piece");
    const black = "2r1k3/8/2n5/8/3N4/8/8/4K3 w - - 0 30";
    expect(ids(black, ["Nxc6", "Rxc6"], "b")).not.toContain("free-piece");
    // Not taking back is still a miss, but not called free material.
    const [miss] = consistent(white, ["Nxc3", "Rb1"]);
    expect(miss).toMatchObject({
      concept: "free-piece",
      outcome: "missed",
      answers: ["c3"],
    });
    expect(miss!.title).toBe("You could take back the knight");
    expect(miss!.title).not.toMatch(/free/);
    expect(miss!.why).toContain("even trade");
    expect(miss!.steps[0]!.san).toBe("Rxc3");
  });
  it("labels a recapture that wins material by the net of the trade", () => {
    // A knight that takes a defended pawn is lost for a pawn.
    const [won] = consistent("4k3/8/8/3n4/8/2P5/8/2R1K3 b - - 0 30", ["Nxc3", "Rxc3"]);
    expect(won).toMatchObject({ concept: "free-piece", outcome: "found" });
    expect(won!.title).toBe("The trade on c3 won material");
    expect(won!.why).toContain("wins a knight for a pawn");
    const [black] = consistent("2r1k3/8/2p5/8/3N4/8/8/4K3 w - - 0 30", ["Nxc6", "Rxc6"], "b");
    expect(black).toMatchObject({ concept: "free-piece", outcome: "found" });
    expect(black!.why).toContain("nothing White has");
  });
  it("keeps a late miss after earlier finds fill the concept", () => {
    const fen = "4kb2/8/8/n6n/8/8/8/R3K2R w - - 0 30";
    const sans = ["Rxa5", "Kd8", "Rhxh5", "Ba3", "Kf2"];
    const all = candidates(game(fen, sans), "w").filter((i) => i.concept === "free-piece");
    expect(all.map((i) => [i.ply, i.outcome])).toEqual([
      [4, "missed"],
      [0, "found"],
      [2, "found"],
    ]);
    const shown = consistent(fen, sans).filter((i) => i.concept === "free-piece");
    expect(shown).toHaveLength(2);
    expect(shown[0]).toMatchObject({
      ply: 4,
      outcome: "missed",
      answers: ["a3"],
    });
  });
  it("does not call a capture missed when a check comes first and the piece is taken next", () => {
    const fen = "4k3/8/8/n7/8/8/8/R2QK3 w - - 0 30";
    const out = consistent(fen, ["Qe2+", "Kd8", "Rxa5"]);
    expect(out.filter((i) => i.concept === "free-piece").map((i) => i.outcome)).toEqual(["found"]);
    expect(consistent(fen, ["Kf2"])[0]).toMatchObject({
      concept: "free-piece",
      outcome: "missed",
    });
  });
  it("does not call a defended piece free", () => {
    expect(ids("4k3/8/1p6/n7/8/8/8/R3K3 w - - 0 30", ["Kf2"])).not.toContain("free-piece");
  });
  it("finds a forking check only when every reply still loses the piece", () => {
    const fen = "q3k3/8/8/3N4/8/8/8/4K3 w - - 0 30";
    const [fork] = consistent(fen, ["Nc7+", "Kd7", "Nxa8"]);
    expect(fork).toMatchObject({
      concept: "forking-check",
      outcome: "found",
      answers: ["c7"],
    });
    expect(fork!.why).toContain("In the game");
    expect(consistent(fen, ["Kf2"])[0]).toMatchObject({
      concept: "forking-check",
      outcome: "missed",
    });
    // A rook covering c7 takes the knight.
    expect(ids("q1r1k3/8/8/3N4/8/8/8/4K3 w - - 0 30", ["Kf2"])).not.toContain("forking-check");
  });
  it("explains a dropped guard, in the game or as a possibility", () => {
    const fen = "5r1k/8/8/5B2/3N4/8/8/4K3 w - - 0 30";
    const [taken] = consistent(fen, ["Nb3", "Rxf5"]);
    expect(taken).toMatchObject({
      concept: "abandoned-guard",
      outcome: "missed",
    });
    expect(taken!.answers).toContain("f5");
    expect(taken!.why).toContain("In the game Black took it");
    const [spared] = consistent(fen, ["Nb3", "Kg7"]);
    expect(spared!.why).toContain("Possible");
    // A second guard on f5 means nothing was lost.
    expect(ids("5r1k/8/8/5B2/3NP3/8/8/4K3 w - - 0 30", ["Nb3", "Kg7"])).toEqual([]);
  });
  it("flags a piece moved onto an attacked square but not a fair trade", () => {
    const fen = "4k3/8/7p/8/8/8/8/2B1K3 w - - 0 30";
    const [hung] = consistent(fen, ["Bg5", "hxg5"]);
    expect(hung).toMatchObject({
      concept: "moved-into-attack",
      answers: ["h6"],
    });
    // Bishop takes a knight and is then taken: an even trade, not a mistake.
    expect(ids("4k3/8/7p/6n1/8/8/8/2B1K3 w - - 0 30", ["Bxg5", "hxg5"])).not.toContain("moved-into-attack");
  });
  it("notices a piece left under attack", () => {
    const fen = "4k3/8/8/8/8/8/r7/B3K3 w - - 0 30";
    expect(ids(fen, ["Kd1", "Rxa1+"])).toContain("left-hanging");
  });
  it("credits rooks on open files and doubled rooks, not half-blocked ones", () => {
    const open = "6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 30";
    expect(consistent(open, ["Rd1"])[0]).toMatchObject({
      concept: "rook-open-file",
      outcome: "found",
    });
    expect(ids("6k1/5ppp/3p4/8/8/8/5PPP/R5K1 w - - 0 30", ["Rd1"])).toEqual([]);
    expect(ids("6k1/5ppp/8/8/8/8/R4PPP/3R2K1 w - - 0 30", ["Rad2"])).toEqual(["doubled-rooks"]);
    expect(ids("6k1/5ppp/8/8/8/3P4/R4PPP/3R2K1 w - - 0 30", ["Rad2"])).toEqual([]);
    // Too early in the game.
    expect(ids("6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 3", ["Rd1"])).toEqual([]);
  });
  it("only reports the chosen side and runs quickly on full games", () => {
    const b = new Chess();
    b.loadPgn(
      "1. e4 e5 2. Nf3 d6 3. d4 Bg4 4. dxe5 Bxf3 5. Qxf3 dxe5 6. Bc4 Nf6 7. Qb3 Qe7 8. Nc3 c6 9. Bg5 b5 10. Nxb5 cxb5 11. Bxb5+ Nbd7 12. O-O-O Rd8 13. Rxd7 Rxd7 14. Rd1 Qe6 15. Bxd7+ Nxd7 16. Qb8+ Nxb8 17. Rd8#",
    );
    const moves = b.history({ verbose: true });
    const t = performance.now();
    for (let i = 0; i < 20; i++) for (const c of ["w", "b"] as const) tactics(moves, c);
    expect(performance.now() - t).toBeLessThan(2000);
    for (const c of ["w", "b"] as const)
      for (const i of tactics(moves, c)) expect(moves[i.ply]!.color).toBe(c);
  });
});

it("replays ambiguous captures by origin square when two rooks can take", () => {
  const fen = "4k3/8/8/8/8/8/4K3/R2n3R w - - 0 42";
  const [i] = consistent(fen, ["Raxd1"]);
  expect(i?.steps[0]?.san).toBe("Raxd1");
});
