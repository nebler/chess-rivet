import { Chess } from "chess.js";
import { describe, expect, it } from "vitest";
import { explainReply, immediate } from "../../src/web/analysis/shared/lesson.ts";

// The smoke-test loss: Black underpromotes with h1=N, and White's Nf6+ forks the king and queen.
const forkFen = "4k3/3q4/8/8/4N3/8/7p/4K3 b - - 0 14";

describe("a double attack the defender can simply take", () => {
  it("agrees with Games when a bishop blocking check is pinned to its king", () => {
    const board = new Chess("r5k1/1q5r/8/8/8/5P2/2B5/4K3 b - - 0 1");
    board.move("Re8+");
    const block = board.move("Be4");
    expect(immediate(board, block, "b").targets).toEqual([]);
  });

  it("is a check, not a fork, when the rook takes the queen", () => {
    const board = new Chess("4k3/8/8/8/8/2q5/3P4/R3K3 b Q - 0 1");
    const move = board.move("Qc1+");
    const cue = immediate(board, move, "w");
    expect(cue.text).toBe("You must get out of check.");
    expect(cue.targets).toEqual(["e1"]);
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

describe("a failed defense", () => {
  it("draws the verified fork after h1=N Nf6+ and says why the queen still falls", () => {
    const board = new Chess(forkFen);
    board.move("h2h1n");
    const reply = board.move("Nf6+");
    const why = explainReply(board, reply, "b");
    expect(why.cue).toMatchObject({ tone: "threat", from: "f6", targets: ["e8", "d7"] });
    expect(why.text).toBe("Nf6+ forks your king and queen. Whatever you play, the knight can still take your queen.");
  });

  it("names only the fork when one answer saves the other target", () => {
    // Rxf6 gives up the rook but saves the queen, so the board must not claim the queen falls.
    const board = new Chess("4kr2/3q4/8/4P3/4N3/8/8/4K3 w - - 0 1");
    const reply = board.move("Nf6+");
    const why = explainReply(board, reply, "b");
    expect(why.cue.targets).toEqual(["e8", "d7"]);
    expect(why.text).toBe("Nf6+ forks your king and queen.");
  });

  it("allows for a king escape that uncovers a countercheck", () => {
    const board = new Chess("8/3q4/8/K2k3r/4N3/8/8/8 w - - 0 1");
    const reply = board.move("Nf6+");
    expect(explainReply(board, reply, "b").text).toBe("Nf6+ forks your king and queen.");
    board.move("Kc6+");
    expect(board.moves({ square: "f6" })).not.toContain("Nxd7");
  });

  it("points at the knight threatened after Rd2 Bf6", () => {
    const board = new Chess("r4rk1/pb2ppbR/1p4p1/2p3N1/1n6/2NRP1P1/PPP1BPP1/2K5 w - - 0 15");
    board.move("Rd2");
    const reply = board.move("Bf6");
    const why = explainReply(board, reply, "w");
    expect(why.text).toBe("Their bishop on f6 threatens to take your knight on g5.");
    expect(why.cue).toMatchObject({ tone: "threat", from: "f6", targets: ["g5"] });
    expect(board.fen()).toBe(reply.after);
  });

  it("asks the player to look for an attack when none is verified", () => {
    const board = new Chess(forkFen);
    board.move("h2h1q");
    const reply = board.move("Ke2");
    expect(explainReply(board, reply, "b").text).toBe("What does their king attack from e2?");
  });
});

it("does not present a losing queen capture as the payoff of a fork", () => {
  for (const [fen, move] of [
    ["r4rk1/6pp/8/8/8/8/6PP/3Q2K1 w - - 0 1", "Qd5+"],
    ["k7/8/1r3r2/8/8/8/5PPP/3Q2K1 w - - 0 1", "Qd4"],
  ] as const) {
    const board = new Chess(fen);
    const queen = board.move(move);
    const result = explainReply(board, queen, "b");
    expect(result.text).not.toMatch(/fork|whatever you play/i);
    expect(result.cue.targets).toEqual(board.isCheck() ? ["g8"] : []);
  }
});
