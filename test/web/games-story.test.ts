import { Chess } from "chess.js";
import { describe as group, expect, it } from "vitest";
import type { MomentRecord } from "../../src/domain/types.ts";
import { describe, detail, headline, readStory } from "../../src/web/games/story.ts";

const step = (fen: string, uci: string) => {
  const move = new Chess(fen).move(uci);
  return { uci: move.lan, san: move.san, from: move.from, to: move.to, fen: move.after };
};

function moment(fen: string, playedUci: string, punish: string | null, extra: Partial<MomentRecord> = {}): MomentRecord {
  const played = new Chess(fen).move(playedUci);
  return {
    momentId: "m", revisionId: "r", gameId: "g", pgnHash: "h", profileId: "p", ply: 0, moveNumber: 1,
    kind: "blunder", tags: [], patternKey: "blunder", beforeWin: 60, afterWin: 20, drop: 40,
    fen, playedUci, playedSan: played.san, bestUci: null, bestSan: null,
    evidence: { bestLine: [], punishLine: punish ? [step(played.after, punish)] : [], cpBefore: 0, cpAfter: -300,
      mateBefore: null, mateAfter: null, classifierVersion: "test" },
    ...extra,
  } as MomentRecord;
}

// The smoke fixture: Black underpromotes and leaves Nf6+ forking king and queen.
const forkFen = "4k3/3q4/8/8/4N3/8/7p/4K3 b - - 0 14";
const gamePgn = (() => {
  const chess = new Chess(forkFen);
  chess.move("h2h1n");
  chess.move("e4d6");
  return chess.pgn();
})();

group("readStory", () => {
  it("names a fork for Black and keeps a missed-threat practice answer hidden", () => {
    const practice = moment(forkFen, "h2h1n", "e4f6", {
      kind: "missed-threat", motif: ["fork"], bestUci: "h2h1q", bestSan: "h1=Q+",
      evidence: { ...moment(forkFen, "h2h1n", "e4f6").evidence, bestLine: [step(forkFen, "h2h1q")], threat: { square: "f6", uci: "e4f6" } },
    });
    const story = readStory(practice, "black", gamePgn)!;
    expect(story.consequence).toBe("fork");
    expect(story.targets).toEqual([{ square: "e8", piece: "k" }, { square: "d7", piece: "q" }]);
    expect(story.guarded).toBe(true);
    expect(story.happened).toBe(false);
    expect(story.actual?.san).toBe("Nd6+");
    // Guarded: no reply named before the owner asks.
    expect(headline(story)).toBe("Your pawn moves to h1 and becomes a knight.");
    expect(detail(story)).not.toMatch(/Nf6|f6/);
    expect(describe(story, "played")).not.toMatch(/f6/);
    const shown = { ...story, guarded: false };
    expect(detail(shown)).toBe("Their knight could move from e4 to f6 with check, attacking your king on e8 and your queen on d7 at once (Nf6+). In the game they played Nd6+.");
    expect(describe(shown, "played")).toMatch(/Arrow: their Nf6\+ from e4 to f6, outlining your king on e8 and queen on d7/);
  });

  it("shows the fork straight away when the moment isn't a practice position", () => {
    const story = readStory(moment(forkFen, "h2h1n", "e4f6"), "black")!;
    expect(story.guarded).toBe(false);
    expect(story.happened).toBeUndefined();
    expect(headline(story)).toBe("That let their knight fork your king and queen.");
  });

  it("describes a capture for White and says when the game followed it", () => {
    const fen = "rnbqkbnr/ppp2ppp/3p4/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 0 3";
    const chess = new Chess(fen);
    chess.move("f3e5");
    chess.move("d6e5");
    const story = readStory(moment(fen, "f3e5", "d6e5", { ply: 4 }), "white", chess.pgn())!;
    expect(story.consequence).toBe("capture");
    expect(story.targets).toEqual([{ square: "e5", piece: "n" }]);
    expect(story.happened).toBe(true);
    expect(headline(story)).toBe("That let their pawn take your knight.");
    expect(detail(story)).toBe("Their pawn took your knight on e5 (dxe5).");
  });

  it("calls a mating reply checkmate", () => {
    const fen = "r1bqkbnr/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 3 3";
    const story = readStory(moment(fen, "g8f6", "h5f7"), "black")!;
    expect(story.consequence).toBe("mate");
    expect(headline(story)).toBe("That allowed checkmate: Qxf7#.");
    expect(detail(story)).toBe("Their queen could take your pawn on f7: checkmate (Qxf7#).");
  });

  it("falls back to the played move when the reply threatens nothing", () => {
    const story = readStory(moment(new Chess().fen(), "e2e4", "a7a6"), "white")!;
    expect(story.consequence).toBe("quiet");
    expect(story.targets).toEqual([]);
    expect(headline(story)).toBe("Your pawn moves to e4.");
    expect(detail(story)).toBe("The engine’s reply would be a6.");
  });

  it("degrades on missing or invalid evidence", () => {
    const start = new Chess().fen();
    expect(readStory({ ...moment(start, "e2e4", null), fen: "not a fen" }, "white")).toBeNull();
    expect(readStory({ ...moment(start, "e2e4", null), playedUci: "e2e5" }, "white")).toBeNull();
    // The played move must belong to the owner.
    expect(readStory(moment(start, "e2e4", null), "black")).toBeNull();
    const noReply = readStory(moment(start, "e2e4", null), "white")!;
    expect(noReply.reply).toBeUndefined();
    expect(detail(noReply)).toBe("");
    const illegal = moment(start, "e2e4", "a7a6");
    const broken = { ...illegal, evidence: { ...illegal.evidence, punishLine: [{ ...illegal.evidence.punishLine[0]!, uci: "a7a2" }] } };
    expect(readStory(broken, "white")!.reply).toBeUndefined();
    const noEvidence = { ...illegal, evidence: undefined } as unknown as MomentRecord;
    expect(readStory(noEvidence, "white")!.reply).toBeUndefined();
    // A PGN that doesn't contain the moment leaves the tense open.
    expect(readStory(moment(start, "e2e4", "a7a6"), "white", "1. d4 d5")!.happened).toBeUndefined();
    expect(readStory(moment(start, "e2e4", "a7a6"), "white", "garbage ((")!.happened).toBeUndefined();
  });
});
