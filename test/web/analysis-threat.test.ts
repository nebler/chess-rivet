import { Chess } from "chess.js";
import { describe, expect, it } from "vitest";
import type { MomentReplay } from "../../src/server/analysis/moment.ts";
import { playLine, threatOf } from "../../src/server/analysis/moment-story.ts";
import { lesson, threatBefore } from "../../src/web/analysis/shared/lesson.ts";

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
});
