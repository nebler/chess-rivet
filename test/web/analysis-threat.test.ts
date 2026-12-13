import { Chess } from "chess.js";
import { describe, expect, it } from "vitest";
import type { MomentReplay } from "../../src/server/analysis/moment.ts";
import { playLine, threatOf } from "../../src/server/analysis/moment-story.ts";
import { immediate, lesson, threatBefore } from "../../src/web/analysis/shared/lesson.ts";

function replay(fenBefore: string, playedUci: string, replies: string[], alternative?: string): MomentReplay {
  const played = playLine(fenBefore, [playedUci])[0]!;
  const best = alternative && playLine(fenBefore, [alternative])[0];
  return {
    owner: new Chess(fenBefore).turn() === "w" ? "white" : "black", fenBefore, fenAfter: played.fen, played,
    source: "review", ply: 0, moveNumber: 14, before: 90, after: 37, fenPrev: null, threat: threatOf(null, null, fenBefore),
    best: best ? { ...best, win: 90, band: "held" } : null,
    punish: { line: playLine(played.fen, replies), mateIn: null }, actual: playLine(played.fen, replies),
    finding: { kind: "drop", rule: "Check for forks.", because: "", headline: "A knight fork was possible." },
  };
}

// The smoke-test loss: Black underpromotes with h1=N, and White's Nf6+ forks the king and queen.
const forkFen = "4k3/3q4/8/8/4N3/8/7p/4K3 b - - 0 14";

describe("the threat on the first board", () => {
  it("names who threatens what when the same fork was already there before the move", () => {
    const { game, danger } = lesson(replay(forkFen, "h2h1n", ["e4f6"], "h2h1q"));
    expect(danger).toMatchObject({
      kind: "fork", piece: "n", from: "e4", to: "f6", san: "Nf6+",
      targets: [{ square: "e8", type: "k" }, { square: "d7", type: "q" }],
      headline: "Their knight threatened to fork your king and queen.",
      title: "Their knight threatens Nf6+",
    });
    expect(danger!.text).toBe("From f6 it would attack your king on e8 and your queen on d7. Find a move that stops it.");
    // The first board is the position before the move: one arrow to f6, rings where the targets stand.
    expect(game[0]).toMatchObject({ fen: forkFen, title: "Their knight threatens Nf6+" });
    expect(game[0]!.cue).toMatchObject({ tone: "threat", from: "e4", via: "f6", targets: ["e8", "d7"] });
    const board = new Chess(forkFen);
    expect(board.get("e4")).toMatchObject({ type: "n", color: "w" });
    expect(board.get("e8")).toMatchObject({ type: "k", color: "b" });
    expect(board.get("d7")).toMatchObject({ type: "q", color: "b" });
  });

  it("leaves a fork the move itself created to the frame after the move", () => {
    // Qa3 walks into Nc2+, which only checks the king from the position before.
    const fen = "7k/8/8/8/1n6/7Q/8/4K3 w - - 0 1";
    const { game, danger } = lesson(replay(fen, "h3a3", ["b4c2"]));
    expect(danger).toBeNull();
    expect(game[0]!.title).toBe("Before your move");
    expect(game[0]!.cue.via).toBeUndefined();
    expect(game[1]!.cue.text).toContain("attack two pieces from c2");
  });

  it("names a mate that was already threatened", () => {
    const fen = "4r1k1/8/8/8/8/8/P4PPP/6K1 w - - 0 1";
    const { game, danger } = lesson(replay(fen, "a2a3", ["e8e1"], "h2h3"));
    expect(danger).toMatchObject({ kind: "mate", piece: "r", san: "Re1#", targets: [{ square: "g1", type: "k" }],
      headline: "Their rook threatened checkmate." });
    expect(game[0]!.cue).toMatchObject({ from: "e8", via: "e1", targets: ["g1"] });
  });

  it("shows nothing when the owner starts in check", () => {
    // White is in check from the rook, so flipping the turn would not be a real position.
    const fen = "4k3/8/8/8/8/8/8/r3K3 w - - 0 1";
    const after = new Chess(fen);
    after.move("e1e2");
    const reply = after.move("a1a2");
    expect(threatBefore(fen, reply, "w")).toBeNull();
  });

  it("keeps an ordinary capture story unchanged", () => {
    const fen = "r3k2r/p1pq1pb1/1pn1b1pp/1Q1n4/3P1B2/3BPN2/PP1N1PPP/R4RK1 w kq - 1 12";
    const { game, danger } = lesson(replay(fen, "e3e4", ["d5f4"], "a1c1"));
    expect(danger).toBeNull();
    expect(game[0]!.cue.via).toBeUndefined();
  });

  it("leaves out a fork the queen guarded before the move, and says the guard moved away", () => {
    // Before Qg4, Nc2+ just loses the knight to Qxc2. After it, the knight forks the king and rook.
    const fen = "4k3/8/8/8/1n6/8/8/R2QK3 w Q - 0 1";
    const before = new Chess(fen);
    before.move("d1g4");
    const reply = before.move("b4c2");
    expect(threatBefore(fen, reply, "w")).toBeNull();
    const { game, danger } = lesson(replay(fen, "d1g4", ["b4c2"]));
    expect(danger).toBeNull();
    expect(game[0]!.cue).toMatchObject({ text: "Your queen on d1 guards c2.", tone: "good", from: "d1", targets: ["c2"] });
    expect(game[0]!.cue.via).toBeUndefined();
    expect(game[1]!.cue).toMatchObject({ text: "That guard moved away. Now their knight can attack two pieces from c2.", from: "b4", targets: ["c2"] });
    expect(game[2]!.cue).toMatchObject({ text: "A fork. The knight attacks your king and rook at once.", targets: ["e1", "a1"] });
  });
});

describe("a double attack the defender can simply take", () => {
  it("is a check, not a fork, when the rook takes the queen", () => {
    const board = new Chess("4k3/8/8/8/8/2q5/3P4/R3K3 b Q - 0 1");
    const move = board.move("Qc1+");
    const cue = immediate(board, move, "w");
    expect(cue.text).toBe("You must get out of check.");
    expect(cue.targets).toEqual(["e1"]);
    // In a replay, the reply frame then has one target, so the find-the-targets quiz does not start.
    const fen = "4k3/8/8/8/8/2q5/3P3P/R3K3 w Q - 0 1";
    const { game, danger } = lesson(replay(fen, "h2h3", ["c3c1", "a1c1"]));
    expect(danger).toBeNull();
    expect(game[1]!.cue.text).not.toMatch(/two pieces/);
    expect(game[2]!.cue.targets).toHaveLength(1);
    expect(game[2]!.cue.text).not.toMatch(/fork/i);
  });

  it("keeps a fork when taking the knight would lose the queen to a pawn", () => {
    const defended = new Chess("4kq2/7r/8/4P3/4N3/8/8/4K3 w - - 0 1");
    const fork = defended.move("Nf6+");
    expect(immediate(defended, fork, "w")).toMatchObject({ text: "A fork. The knight attacks their king and rook at once.", targets: ["e8", "h7"] });
    const loose = new Chess("4kq2/7r/8/8/4N3/8/8/4K3 w - - 0 1");
    const check = loose.move("Nf6+");
    expect(immediate(loose, check, "w").targets).toEqual(["e8"]);
  });
});
