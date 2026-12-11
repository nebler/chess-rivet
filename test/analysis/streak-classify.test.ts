import { describe, expect, it } from "vitest";
import { classify, type ClassifyInput } from "../../src/server/analysis/streak-classify.ts";

const base: Omit<ClassifyInput, "fenBefore" | "playedUci" | "replyPv" | "owner"> = {
  fenPrev: null, prevSan: null, replyMate: null, beforeMate: null,
  winBefore: 52, winAfter: 8, fullMove: 5, termination: "resigned", finalWin: 0,
};

describe("streak classify", () => {
  it("names a threat their last move created (5.Ng5 hits f7, 5...e5 ignores it)", () => {
    const c = classify({
      ...base, owner: "b",
      fenPrev: "rnbqk2r/ppp1ppbp/3p1np1/8/2B1P3/2N2N2/PPPP1PPP/R1BQK2R w KQkq - 2 5",
      prevSan: "Ng5",
      fenBefore: "rnbqk2r/ppp1ppbp/3p1np1/6N1/2B1P3/2N5/PPPP1PPP/R1BQK2R b KQkq - 3 5",
      playedUci: "e7e5", replyPv: ["g5f7", "d8e7", "f7h8"],
    });
    expect(c.cause).toBe("threat");
    expect(c.threat?.target).toEqual({ square: "f7", type: "p" });
    expect(c.threat?.createdBy).toBe("Ng5");
    expect(c.confidence).toBe("clear");
  });

  it("calls a move that removes a guard a hung piece (12.e4 leaves Bf4 to Nd5)", () => {
    const c = classify({
      ...base, owner: "w", fullMove: 12, winBefore: 58, winAfter: 9,
      fenBefore: "r3k2r/p1pqpb2/1pn1b1pp/1Q1n4/3P1B2/3BPN2/PP1N1PPP/R4RK1 w kq - 0 12",
      playedUci: "e3e4", replyPv: ["d5f4"],
    });
    expect(c.cause).toBe("hung");
    expect(c.threat?.target).toEqual({ square: "f4", type: "b" });
    expect(c.threat?.defenders).toBe(0);
  });

  it("says when no single move decided it", () => {
    const c = classify({
      ...base, owner: "w", fullMove: 30, winBefore: 40, winAfter: 33,
      fenBefore: "r3k2r/p1pqpb2/1pn1b1pp/1Q1n4/3P1B2/3BPN2/PP1N1PPP/R4RK1 w kq - 0 12",
      playedUci: "h2h3", replyPv: ["a7a6"],
    });
    expect(c.cause).toBe("other");
    expect(c.noSingleMove).toBe(true);
  });
});
