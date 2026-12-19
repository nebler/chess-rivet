import { Chess } from "chess.js";
import { describe as group, expect, it } from "vitest";
import type { MomentRecord } from "../../src/domain/types.ts";
import { describe, detail, gameMoves, headline, hypothetical, readStory, revealsReply, swingNote, threatNote } from "../../src/web/games/story.ts";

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
  it("counts a protected fork unless the pawn defending the knight is pinned", () => {
    const story = (fen: string) => readStory(moment(fen, "h8h7", "e4f6"), "black");
    expect(story("4kq1r/8/8/4P3/4N3/8/8/4K3 b - - 0 1")?.consequence).toBe("fork");
    expect(story("4kq1r/4r3/8/4P3/4N3/8/8/4K3 b - - 0 1")?.consequence).toBe("check");
  });

  it("shows the recorded threat even when the game and punishment use another check", () => {
    const other = moment(forkFen, "h2h1n", "e4d6");
    const story = readStory({ ...other, kind: "missed-threat", motif: ["fork"], beforeWin: 95, afterWin: 8, drop: 87,
      evidence: { ...other.evidence!, threat: { square: "f6", uci: "e4f6" } } }, "black", gamePgn);
    expect(story?.reply?.san).toBe("Nf6+");
    expect(story?.actual?.san).toBe("Nd6+");
    expect(story?.consequence).toBe("fork");
  });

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
    // Guarded: what's at stake (the targets, and that it's a fork) shows at once; the attacker,
    // its route and its notation wait.
    expect(headline(story)).toBe("That allowed a fork of your king and queen.");
    expect(detail(story)).toBe("Outlined: your king on e8 and queen on d7. Find the move that hits both, then show the threat.");
    for (const text of [headline(story), detail(story), describe(story, "played"), describe(story, "before")]) {
      expect(text).not.toMatch(/Nf6|f6|e4|h1=Q|knight/i);
    }
    expect(describe(story, "played")).toBe("After your h1=N, Black at the bottom. Outlined: your king on e8 and queen on d7.");
    // Revealed: Nf6+ was the threat, Nd6+ what was played, and every line says so the same way.
    const shown = { ...story, guarded: false };
    expect(hypothetical(shown)).toBe(true);
    expect(headline(shown)).toBe("That allowed Nf6+, a fork of your king and queen.");
    // What was played is checked too: Nd6+ gave check but left the queen alone.
    expect(detail(shown)).toBe("Nf6+ from e4 would fork your king on e8 and queen on d7. In the game they played Nd6+ instead, which checked your king but did not fork your queen.");
    expect(story.record).toBe("differs");
    expect(threatNote(shown)).toBe("not played in the game");
    expect(swingNote(shown)).toBe("The engine rates your move before your opponent replies.");
    expect(describe(shown, "played")).toMatch(/Arrow: the threat Nf6\+ from e4 to f6\. Outlined: your king on e8 and queen on d7/);
    expect(describe(shown, "reply")).toBe("After the threat Nf6+, not played in the game, Black at the bottom. Outlined: your king on e8 and queen on d7.");
  });

  it("holds back explanations that would name a guarded reply", () => {
    const practice = moment(forkFen, "h2h1n", "e4f6", {
      kind: "missed-threat", motif: ["fork"], bestUci: "h2h1q", bestSan: "h1=Q+",
      evidence: { ...moment(forkFen, "h2h1n", "e4f6").evidence, bestLine: [step(forkFen, "h2h1q")], threat: { square: "f6", uci: "e4f6" } },
    });
    const story = readStory(practice, "black", gamePgn)!;
    expect(story.guarded).toBe(true);
    for (const text of ["Their knight could jump in.", "Nf6 forks king and queen.", "Watch the f6 square.", "The piece on e4 was loose."]) {
      expect(revealsReply(story, text)).toBe(true);
    }
    // The attacker's side by colour, its kind in any form, and coordinate notation all count.
    for (const text of ["White’s knight was coming.", "Black's knight hops in.", "A knight-fork pattern.", "Knights love forks.", "e4f6 wins the queen."]) {
      expect(revealsReply(story, text)).toBe(true);
    }
    expect(revealsReply(story, "Your king and queen stood a short jump apart.")).toBe(false);
    expect(revealsReply(story, "Your knight on h1 was out of play.")).toBe(false);
    expect(revealsReply(story, "Promoting to a queen kept the extra material.")).toBe(false);
    expect(revealsReply({ ...story, guarded: false }, "Their knight could jump in.")).toBe(false);
  });

  it("reads a parsed game once and shares it across moments", () => {
    const moves = gameMoves(gamePgn)!;
    expect(moves.map(move => move.san)).toEqual(["h1=N", "Nd6+"]);
    const story = readStory(moment(forkFen, "h2h1n", "e4f6"), "black", moves)!;
    expect(story.actual?.san).toBe("Nd6+");
    expect(gameMoves("garbage ((")).toBeUndefined();
    expect(gameMoves(undefined)).toBeUndefined();
  });

  it("doesn't call it a fork when the forking piece can simply be taken", () => {
    // Same fork, but the g7 pawn can take the knight on f6.
    const fen = "4k3/3q2p1/8/8/4N3/8/7p/4K3 b - - 0 14";
    const story = readStory(moment(fen, "h2h1n", "e4f6", { motif: ["fork"] }), "black")!;
    expect(story.capturable).toBe(true);
    expect(story.consequence).toBe("check");
    expect(story.targets).toEqual([]);
    expect(headline(story)).toBe("That allowed Nf6+, checking your king.");
    expect(detail(story)).toBe("Nf6+ from e4 would check your king, though you could take that piece. Their actual reply couldn’t be checked against the game record.");
  });

  it("shows the fork straight away when the moment isn't a practice position, as a threat without a record", () => {
    const story = readStory(moment(forkFen, "h2h1n", "e4f6"), "black")!;
    expect(story.guarded).toBe(false);
    expect(story.happened).toBeUndefined();
    expect(story.record).toBe("unknown");
    expect(hypothetical(story)).toBe(true);
    // Nothing says it happened: no game record matched the moment.
    expect(headline(story)).toBe("That allowed Nf6+, a fork of your king and queen.");
    expect(detail(story)).toBe("Nf6+ from e4 would fork your king on e8 and queen on d7. Their actual reply couldn’t be checked against the game record.");
    expect(describe(story, "played")).toMatch(/Arrow: the threat Nf6\+/);
    expect(describe(story, "reply")).toMatch(/^After the threat Nf6\+, not checked against the game record,/);
    for (const text of [headline(story), detail(story), describe(story, "reply")]) expect(text).not.toMatch(/\b(?:forked|let their|played Nf6)/);
    // An unreadable PGN reads the same way.
    expect(readStory(moment(forkFen, "h2h1n", "e4f6"), "black", "garbage ((")!.record).toBe("unknown");
  });

  it("says when the game ended before any reply, apart from an unchecked record", () => {
    const ended = new Chess(forkFen);
    ended.move("h2h1n");
    const story = readStory(moment(forkFen, "h2h1n", "e4f6"), "black", ended.pgn())!;
    expect(story.record).toBe("ended");
    expect(story.actual).toBeUndefined();
    expect(headline(story)).toBe("That allowed Nf6+, a fork of your king and queen.");
    expect(detail(story)).toBe("Nf6+ from e4 would fork your king on e8 and queen on d7. The game ended before they replied.");
    expect(threatNote(story)).toBe("the game ended before any reply");
    expect(describe(story, "reply")).toMatch(/the game ended before any reply/);
  });

  it("doesn't call it a fork when the attacker is pinned to its own king", () => {
    // Re8+ forces Be4, which lines up with the queen on b7 and rook on h7 but is pinned on the e-file.
    const fen = "r5k1/1q5r/8/8/8/5P2/2B5/4K3 b - - 0 1";
    const story = readStory(moment(fen, "a8e8", "c2e4", { motif: ["fork"] }), "black")!;
    expect(story.reply?.san).toBe("Be4");
    expect(story.capturable).toBe(false);
    expect(story.consequence).toBe("quiet");
    expect(story.targets).toEqual([]);
    expect(headline(story)).not.toMatch(/fork|attack/);
    // Unpinned (no rook on the file), the same bishop does fork them.
    const free = readStory(moment("4r1k1/1q5r/8/8/8/5P2/2B5/K7 b - - 0 1", "g8f8", "c2e4"), "black")!;
    expect(free.consequence).toBe("fork");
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
    expect(story.record).toBe("followed");
    expect(headline(story)).toBe("That let their pawn take your knight.");
    expect(detail(story)).toBe("dxe5 took your knight on e5.");
    expect(swingNote(story)).toBeUndefined();
  });

  it("calls a mating reply checkmate", () => {
    const fen = "r1bqkbnr/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 3 3";
    const story = readStory(moment(fen, "g8f6", "h5f7"), "black")!;
    expect(story.consequence).toBe("mate");
    expect(headline(story)).toBe("That allowed checkmate: Qxf7#.");
    expect(detail(story)).toBe("Qxf7# from h5 would be checkmate. Their actual reply couldn’t be checked against the game record.");
    // A guarded mate keeps its notation back.
    expect(headline({ ...story, guarded: true })).toBe("That allowed checkmate in one.");
  });

  it("falls back to the played move when the reply threatens nothing", () => {
    const story = readStory(moment(new Chess().fen(), "e2e4", "a7a6"), "white")!;
    expect(story.consequence).toBe("quiet");
    expect(story.targets).toEqual([]);
    expect(headline(story)).toBe("Your pawn moves to e4.");
    expect(detail(story)).toBe("The engine’s reply would be a6. Their actual reply couldn’t be checked against the game record.");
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

group("defended pieces", () => {
  it("explains why a possible recapture still trades a rook for a bishop", () => {
    const fen = "r1bq2k1/ppp3p1/5r2/3p3Q/3R4/4P1P1/PPp2PP1/2K4R w - - 0 23";
    const story = readStory(moment(fen, "d4g4", "c8g4"), "white")!;
    expect(headline(story)).toContain("your rook for their bishop");
    expect(detail(story)).toContain("could take back with Qxg4");
    expect(headline({ ...story, guarded: true })).not.toMatch(/bishop|Qxg4/);
  });
  it("explains the check when the queen would lose material by taking the rook", () => {
    const fen = "r4r1k/6pp/8/8/8/8/6PP/3Q2K1 b - - 0 1";
    const story = readStory(moment(fen, "h8g8", "d1d5"), "black")!;
    expect(story.consequence).toBe("check");
    expect(headline(story)).not.toMatch(/fork/);
  });
  it("shows a legal recapture for an even bishop and knight trade", () => {
    const fen = "r1bqkbnr/pppp1ppp/2n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 0 3";
    const story = readStory(moment(fen, "g8f6", "b5c6"), "black")!;
    expect(headline(story)).toMatch(/trade/);
    expect(detail(story)).toMatch(/could take back with [bd]xc6/);
  });
});
