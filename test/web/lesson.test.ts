import { Chess } from "chess.js";
import { describe, expect, it } from "vitest";
import type { MomentReplay } from "../../src/server/analysis/moment.ts";
import { playLine, threatOf } from "../../src/server/analysis/moment-story.ts";
import { lesson } from "../../src/web/analysis/shared/lesson.ts";
import { moveCaption } from "../../src/web/moveCaption.ts";

function replay(fenBefore: string, playedUci: string, replies: string[], alternative?: string, actual = replies): MomentReplay {
  const played = playLine(fenBefore, [playedUci])[0]!;
  const best = alternative && playLine(fenBefore, [alternative])[0];
  return {
    owner: new Chess(fenBefore).turn() === "w" ? "white" : "black", fenBefore, fenAfter: played.fen, played,
    source: "review", ply: 0, moveNumber: 1, before: 70, after: 20, fenPrev: null, threat: threatOf(null, null, fenBefore),
    best: best ? { ...best, win: 70, band: "held" } : null,
    punish: { line: playLine(played.fen, replies), mateIn: null }, actual: playLine(played.fen, actual),
    finding: { kind: "drop", rule: "", because: "", headline: "" },
  };
}

describe("board lessons", () => {
  it("shows a disappearing guard and checks the actual recapture after the alternative", () => {
    const fen = "r3k2r/p1pq1pb1/1pn1b1pp/1Q1n4/3P1B2/3BPN2/PP1N1PPP/R4RK1 w kq - 1 12";
    const { game, better, separate } = lesson(replay(fen, "e3e4", ["d5f4"], "a1c1"));
    expect(game[0]?.cue).toMatchObject({ from: "e3", targets: ["f4"], tone: "good" });
    expect(game[1]?.cue).toMatchObject({ from: "d5", targets: ["f4"], tone: "threat" });
    expect(game[2]?.title).toBe("Their knight takes your bishop on f4");
    expect(game[2]?.cue.text).toContain("can’t take the knight back");
    expect(separate).toBe(false);
    expect(better?.cue).toMatchObject({ from: "e3", targets: ["f4"], tone: "good" });
    expect(better?.cue.text).toContain("can take back");
  });
  it("shows a fork in a possible reply without attributing it to the real game", () => {
    const fen = "4k3/3q4/8/8/4N3/8/7p/4K3 b - - 0 14";
    const { game, engine, better, separate } = lesson(replay(fen, "h2h1n", ["e4f6"], "d7d8", ["e4d6"]));
    expect(separate).toBe(true);
    expect(game[1]?.title).toContain("becomes a knight");
    expect(game[2]?.cue.targets).toEqual(["e8"]);
    expect(engine[2]?.cue.targets).toEqual(["e8", "d7"]);
    expect(better?.cue.text).toContain("no longer attack your queen");
    expect(better?.move?.before).toBe(fen);
    // d5 still lies in the reach of a knight on f6. Moving alone proves nothing.
    expect(lesson(replay(fen, "h2h1n", ["e4f6"], "d7d5")).better?.cue.text).not.toContain("no longer");
    const forcing = lesson(replay(fen, "h2h1n", ["e4f6"], "h2h1q"));
    expect(forcing.better?.cue.text).toContain("must answer the check");
  });
  it("distinguishes mate from the same check after a different move", () => {
    const fen = playLine(new Chess().fen(), ["f2f3", "e7e5"])[1]!.fen;
    const { engine, better, game, separate } = lesson(replay(fen, "g2g4", ["d8h4"], "e2e4", []));
    expect(engine[2]?.cue.text).toContain("Checkmate");
    expect(engine[2]?.cue.targets).toEqual(["e1"]);
    expect(better?.cue.text).toContain("no longer gives checkmate");
    expect(game).toHaveLength(2);
    expect(separate).toBe(true);
  });
  it("keeps a recapture visible as a separate step", () => {
    const fen = "4k3/p7/8/3n4/5B2/3B4/8/4K3 w - - 0 1";
    const { game } = lesson(replay(fen, "e1e2", ["d5f4", "e2e3", "f4d3", "e3d3"]));
    expect(game).toHaveLength(6);
    expect(game[4]?.cue.text).toContain("can take back");
    expect(game.at(-1)?.title).toBe("Your king takes their knight on d3");
  });
  it("avoids a comparison when the player found the suggested move", () => {
    const review = lesson(replay(new Chess().fen(), "e2e4", [], "e2e4"));
    expect(review.better).toBeNull();
    expect(review.separate).toBe(false);
    expect(review.game[1]?.cue.targets).toEqual([]);
  });
  it("names special moves from the player's side", () => {
    expect(moveCaption(new Chess("8/8/4k3/2pP4/8/8/8/K7 w - c6 0 2").move("d5c6"), "b"))
      .toBe("Their pawn takes your pawn on c6 en passant.");
    expect(moveCaption(new Chess("r3k2r/8/8/8/8/8/8/R3K2R b KQkq - 0 1").move("e8c8"), "b"))
      .toBe("You castle queenside.");
  });
});
