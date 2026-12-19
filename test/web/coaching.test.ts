import { Chess } from "chess.js";
import { describe, expect, it } from "vitest";
import type { MomentReplay } from "../../src/server/analysis/moment.ts";
import { playLine, threatOf } from "../../src/server/analysis/moment-story.ts";
import { forcedLine } from "../../src/web/analysis/shared/coaching.ts";
import { lesson } from "../../src/web/analysis/shared/lesson.ts";

function replay(
  fenPrev: string | null,
  fenBefore: string,
  playedUci: string,
  replies: string[],
  alternative: string,
): MomentReplay {
  const played = playLine(fenBefore, [playedUci])[0]!;
  const best = playLine(fenBefore, [alternative])[0]!;
  return {
    owner: new Chess(fenBefore).turn() === "w" ? "white" : "black",
    fenBefore,
    fenAfter: played.fen,
    played,
    source: "review",
    ply: 0,
    moveNumber: 1,
    before: 70,
    after: 20,
    fenPrev,
    threat: threatOf(null, null, fenBefore),
    best: { ...best, win: 70, band: "held" },
    punish: { line: playLine(played.fen, replies), mateIn: null },
    actual: playLine(played.fen, replies),
    finding: { kind: "drop", rule: "", because: "", headline: "" },
  };
}

// The 3+2 game in design/whole: White's attack on the castled king, moves 20 to 23.
const MOVE_19 = "r1bq1rk1/ppp3p1/5P2/3p3Q/8/4P1P1/PPp2PP1/2KR3R b - - 0 19";
const MOVE_20 = "r1bq1rk1/ppp3p1/5P2/3p3Q/8/4P1P1/PPp2PP1/2KR3R w - - 0 20";
const MOVE_21 = "r1bq1r2/ppp2kpQ/5P2/3p4/8/4P1P1/PPp2PP1/2KR3R w - - 2 21";
const BEFORE_RXF6 = "r1bq1rk1/ppp3p1/5P2/3p3Q/3R4/4P1P1/PPp2PP1/2K4R b - - 5 22";
const MOVE_23 = "r1bq2k1/ppp3p1/5r2/3p3Q/3R4/4P1P1/PPp2PP1/2K4R w - - 0 23";

describe("visual coaching from forced lines", () => {
  it("move 20: f7+ leaves only Rxf7, and that rook blocks the king's exit before Qh8#", () => {
    const { better, game } = lesson(replay(MOVE_19, MOVE_20, "h5h7", ["g8f7"], "f6f7"));
    expect(better?.cue.text).toBe(
      "Check. Their only legal reply is Rxf7. That puts their rook on f7, blocking the king’s exit, so Qh8# is checkmate.",
    );
    expect(better?.cue).toMatchObject({ tone: "good", from: "h5", via: "h8", targets: ["f7"] });
    // The game's Qh7+ also had one reply, and it was the escape.
    expect(game[1]?.cue.text).toBe("Check. Their only legal reply is Kf7.");
    expect(game[1]?.cue.targets).toEqual(["g8"]);
  });

  it("move 21: with several legal replies to Qh5+, nothing is called forced", () => {
    const { game } = lesson(replay(null, MOVE_21, "h7h5", ["g7g6"], "d1d4"));
    expect(game[1]?.cue.text).toBe("They must get out of check.");
    const board = new Chess(MOVE_21);
    const move = board.move("Qh5+");
    expect(forcedLine([MOVE_21], board, move)).toBeNull();
  });

  it("move 23: Rxf6 took the rook off f8, so Qh8+ Kf7 Qxd8 wins the queen along the eighth rank", () => {
    const { better } = lesson(replay(BEFORE_RXF6, MOVE_23, "d4g4", ["c8g4"], "h5h8"));
    expect(better?.cue.text).toBe(
      "Check. Their only legal reply is Kf7. Then Qxd8 takes their queen. The king has to leave g8, and their rook left f8 on the previous move, so the eighth rank is open.",
    );
    expect(better?.cue).toMatchObject({ from: "h8", via: "d8", targets: ["g8", "f8", "d8"] });
  });

  it("names only the squares the real positions show were cleared", () => {
    const board = new Chess(MOVE_23);
    const move = board.move("Qh8+");
    expect(forcedLine([MOVE_23], board, move)?.text).toBe(
      "Check. Their only legal reply is Kf7. Then Qxd8 takes their queen. The king has to leave g8, so the eighth rank is open.",
    );
    // A move earlier the rook still stood on f8: Kf7 is still the only reply, but the eighth rank stays shut.
    const closed = new Chess(BEFORE_RXF6.replace(" b ", " w "));
    expect(forcedLine([closed.fen()], closed, closed.move("Qh8+"))).toBeNull();
  });
});
