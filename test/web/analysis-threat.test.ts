import { Chess } from "chess.js";
import { describe, expect, it } from "vitest";
import type { MomentReplay } from "../../src/server/analysis/moment.ts";
import { playLine, threatOf } from "../../src/server/analysis/moment-story.ts";
import { defenseStory, explainReply, immediate, judgeAttempt, lesson, threatBefore, threatStands } from "../../src/web/analysis/shared/lesson.ts";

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
  it("agrees with Games when a bishop blocking check is pinned to its king", () => {
    const board = new Chess("r5k1/1q5r/8/8/8/5P2/2B5/4K3 b - - 0 1");
    board.move("Re8+");
    const block = board.move("Be4");
    expect(immediate(board, block, "b").targets).toEqual([]);
  });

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

describe("a drill that keeps the threat hidden", () => {
  it("has a heading that names the targets but not the attacker, its route or its square", () => {
    const { danger } = lesson(replay(forkFen, "h2h1n", ["e4f6"], "h2h1q"));
    expect(danger!.concealed).toBe("They had a fork ready against your king and queen.");
    expect(danger!.concealed).not.toMatch(/knight|Nf6|f6|e4/);
    const mate = lesson(replay("4r1k1/8/8/8/8/8/P4PPP/6K1 w - - 0 1", "a2a3", ["e8e1"], "h2h3")).danger!;
    expect(mate.concealed).toBe("They had checkmate ready against your king.");
    expect(mate.concealed).not.toMatch(/rook|Re1|e1|e8/);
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

describe("the verdict for a first practice move", () => {
  const d = { before: 90, best: { uci: "h2h1q" } } as const;
  const judge = (uci: string, reply: string | null, win: number, ended?: boolean, fen = forkFen) =>
    judgeAttempt(d, fen, uci, { reply: reply ? { san: reply } : null, win, ...(ended ? { ended } : {}) });

  it("fails the game move when the fork follows, matching what the board says", () => {
    expect(judge("h2h1n", "Nf6+", 37)).toBe("failed");
  });

  it("keeps an engine match apart from an alternative that holds, whatever the estimate", () => {
    // h1=Q gives check, so White's king answers; an engine match still is not proof the position is safe.
    expect(judge("h2h1q", "Ke2", 30)).toBe("matched");
    expect(judge("d7d8", "Kf2", 88)).toBe("held");
  });

  it("is unclear when the estimate stays low without a clear drop", () => {
    expect(judgeAttempt({ before: 12, best: { uci: "h2h1q" } }, forkFen, "d7d8", { reply: { san: "Kf2" }, win: 8 })).toBe("unclear");
  });

  it("decides on the game's end first, even for the engine's move", () => {
    expect(judgeAttempt({ before: 50, best: { uci: "h4f5" } }, "r5k1/8/8/8/7N/8/5PPP/6K1 w - - 0 1", "h4f5",
      { reply: { san: "Ra1#" }, win: 0, ended: true })).toBe("lost");
    // No reply and no finished game means the engine didn't answer, not a draw.
    expect(judgeAttempt({ before: 50, best: null }, "6k1/8/8/8/8/8/1r3PPP/6K1 b - - 0 1", "b2b3",
      { reply: null, win: 50 })).toBe("unclear");
    // Black mates with the engine's move: a win, not a match.
    expect(judgeAttempt({ before: 50, best: { uci: "a2a1" } }, "6k1/8/8/8/8/8/r4PPP/6K1 b - - 0 1", "a2a1",
      { reply: null, win: 100, ended: true })).toBe("won");
    // Stalemate: White has no legal move after Qg3.
    expect(judgeAttempt({ before: 50, best: null }, "7K/8/5q2/8/8/8/8/k7 b - - 0 1", "f6g6",
      { reply: null, win: 50, ended: true })).toBe("draw");
  });
});

describe("a practice defense that worked", () => {
  it("rechecks the exact underpromotion when only a knight can fork", () => {
    const fen = "k7/8/8/8/8/3K1R2/4p2P/8 w - - 0 1";
    const { danger } = lesson(replay(fen, "h2h3", ["e2e1n"]));
    expect(danger?.headline).toContain("promote to a knight");
    expect(threatStands(fen, danger!, "w")).toEqual(["d3", "f3"]);
  });

  const danger = () => lesson(replay(forkFen, "h2h1n", ["e4f6"], "h2h1q")).danger!;
  const play = (...moves: string[]) => {
    const board = new Chess(forkFen);
    return moves.map(m => board.move(m));
  };

  it("says the check forced an answer before the fork, checked against their legal moves", () => {
    const [made, response] = play("h2h1q", "Ke2");
    const story = defenseStory(danger(), made!, response, "b", true)!;
    expect(story.heading).toBe("Your check bought time. Stop the fork.");
    expect(story.heading).not.toMatch(/danger|ready/);
    expect(story.lead).toBe("h1=Q+ gave check, so they had to answer it instead of playing Nf6+.");
    // After Ke2 the knight still forks from f6, so the board says so instead of calling the position safe.
    expect(story.follow).toBe("Nf6+ is still possible. Play your defense on the board.");
    expect(story.cue).toEqual({ good: "h1", route: { from: "e4", to: "f6" }, targets: ["e8", "d7"] });
    expect(new Chess(response!.after).get("e4")).toMatchObject({ type: "n", color: "w" });
  });

  it("names neither the attacker nor its move while the drill keeps the threat hidden", () => {
    const [made, response] = play("h2h1q", "Ke2");
    const story = defenseStory(danger(), made!, response, "b", false)!;
    const words = story.heading + " " + story.lead + " " + story.follow;
    expect(words).not.toMatch(/knight|Nf6|f6|e4/);
    expect(story.lead).toBe("h1=Q+ gave check, so they had to answer it instead of playing their fork.");
    expect(story.cue.route).toBeNull();
    expect(story.cue.targets).toEqual(["e8", "d7"]);
  });

  it("credits no check that the threat move itself survives", () => {
    // Kd2 checks nothing; a check from h1=Q+ is credited only because Nf6 is illegal while in check.
    const board = new Chess(forkFen);
    board.move("h2h1q");
    expect(board.isCheck()).toBe(true);
    expect(board.moves({ verbose: true }).some(m => m.from === "e4" && m.to === "f6")).toBe(false);
  });

  it("credits a quiet move only when the fork no longer works after the reply", () => {
    const [made, response] = play("Qd8", "Kf2");
    const story = defenseStory(danger(), made!, response, "b", true)!;
    expect(story.heading).toBe("Your move stopped their fork.");
    expect(story.lead).toBe("After Qd8, Nf6+ no longer forks two pieces.");
    expect(story.cue).toEqual({ good: "d8", route: null, targets: [] });
    expect(threatStands(response!.after, danger(), "b")).toBeNull();
    // A move that leaves the fork in place gets no credit.
    const [pawn, king] = play("h2h1q", "Ke2");
    expect(threatStands(king!.after, danger(), "b")).toEqual(["e8", "d7"]);
    // An underpromotion without check leaves the fork where it was.
    const [stay, wait] = play("h1=B", "Kf1");
    expect(defenseStory(danger(), stay!, wait, "b", true)).toBeNull();
    expect(pawn).toBeTruthy();
  });

  it("does not credit a defense when the reply leaves you in check", () => {
    const [made, response] = play("Qd8", "Nf6+");
    expect(defenseStory(danger(), made!, response, "b", true)).toBeNull();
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
