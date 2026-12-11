import { describe, expect, it } from "vitest";
import { capturesAlong, findingFor, threatOf } from "../../src/server/analysis/moment-story.ts";

describe("moment story", () => {
  it("names an unguarded piece their last move attacked", () => {
    const fenPrev = "rnbqkb1r/pppp1ppp/8/4p3/4n3/8/PPPPPPPP/RNBQKBNR w KQkq - 0 3";
    const fenBefore = "rnbqkb1r/pppp1ppp/8/4p3/4n3/2N5/PPPPPPPP/R1BQKBNR b KQkq - 1 3";
    const threat = threatOf(fenPrev, "b1c3", fenBefore);
    expect(threat.move?.san).toBe("Nc3");
    expect(threat.attacks[0]).toMatchObject({ by: { square: "c3", type: "n" }, target: { square: "e4", type: "n" }, guards: [], loose: true });
    expect(threat.text).toBe("Their knight on c3 attacked your knight on e4, and nothing guarded it.");
    const finding = findingFor({ fenBefore, moveNumber: 3, played: { uci: "h7h6", san: "h6" }, punish: ["c3e4"], mateIn: null, before: 50, after: 20, threat });
    expect(finding.kind).toBe("ignored-threat");
    expect(finding.headline).toBe("You lost a knight on move 3.");
    expect(finding.because).toBe("Their knight on c3 attacked it and nothing guarded it.");
    expect(finding.rule).toMatch(/what did their last move attack/);
  });

  it("says when you moved a piece where it could be taken", () => {
    const fenPrev = "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2";
    const fenBefore = "rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2";
    const threat = threatOf(fenPrev, "g1f3", fenBefore);
    expect(threat.attacks[0]?.target.square).toBe("e5");
    const finding = findingFor({ fenBefore, moveNumber: 2, played: { uci: "d8g5", san: "Qg5" }, punish: ["f3g5"], mateIn: null, before: 50, after: 2, threat });
    expect(finding.kind).toBe("moved-into");
    expect(finding.headline).toBe("You lost a queen on move 2.");
    expect(finding.because).toBe("You put it on g5, where their knight could take it.");
  });

  it("counts a recapture against the loss", () => {
    const fen = "rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2";
    const { captures } = capturesAlong(fen, ["d8g5", "f3g5", "h7h6"]);
    expect(captures).toHaveLength(1);
    expect(captures[0]).toMatchObject({ by: "w", type: "q", square: "g5" });
  });

  it("explains a big drop without material in plain words", () => {
    const fenBefore = "rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2";
    const threat = threatOf(null, null, fenBefore);
    const finding = findingFor({ fenBefore, moveNumber: 2, played: { uci: "f7f6", san: "f6" }, punish: ["f3e5"], mateIn: null, before: 48, after: 30, threat, best: { uci: "b8c6", san: "Nc6", win: 48 } });
    expect(finding.kind).toBe("drop");
    expect(finding.headline).toBe("On move 2, f6 turned an even game into a worse game.");
    expect(finding.because).toBe("Nc6 would have kept 48%. After f6, their best reply was Nxe5.");
  });
});

describe("moment story: a guard that walked away", () => {
  it("blames the move that took the guard away, not the guard count", () => {
    // White bishop f4 guarded only by the e3 pawn; Black's knight just landed on d5. White plays e4?? and Nxf4 wins it.
    const fenPrev = "r3k2r/p1pq1pb1/1pn1bnpp/1Q6/3P1B2/3BPN2/PP1N1PPP/R4RK1 b kq - 0 11";
    const fenBefore = "r3k2r/p1pq1pb1/1pn1b1pp/1Q1n4/3P1B2/3BPN2/PP1N1PPP/R4RK1 w kq - 1 12";
    const threat = threatOf(fenPrev, "f6d5", fenBefore);
    expect(threat.attacks.some((a) => a.target.square === "f4" && a.guards.includes("e3"))).toBe(true);
    const finding = findingFor({ fenBefore, moveNumber: 12, played: { uci: "e3e4", san: "e4" }, punish: ["d5f4", "d4d5"], mateIn: null, before: 60, after: 8, threat });
    expect(finding.kind).toBe("removed-guard");
    expect(finding.because).toBe("Their knight on d5 attacked it, and e4 moved your pawn on e3, its only guard.");
  });
});

describe("moment story: naming what was lost", () => {
  it("groups two pieces of a kind", () => {
    // White bishops on f4 and d3 both fall to a knight; Black's knight is taken back.
    const fenBefore = "4k3/8/8/3n4/5B2/3B4/8/4K3 w - - 0 1";
    const threat = threatOf(null, null, fenBefore);
    const finding = findingFor({ fenBefore, moveNumber: 1, played: { uci: "e1e2", san: "Ke2" }, punish: ["d5f4", "e2e3", "f4d3", "e3d3"], mateIn: null, before: 90, after: 20, threat });
    expect(finding.headline).toBe("You lost two bishops for a knight on move 1.");
  });
});

it("names the follow-up attack after a small material loss", () => {
  const fenBefore = "r1b2rk1/ppp2pbp/2nq1np1/1N1p2N1/3P4/1B6/PPP2PPP/R1BQ1RK1 b - - 5 11";
  const finding = findingFor({ fenBefore, moveNumber: 11, played: { uci: "d6b4", san: "Qb4" }, punish: ["b5c7", "a8b8"],
    actual: ["b5c7", "a8b8"], mateIn: null, before: 50, after: 28, threat: threatOf(null, null, fenBefore) });
  expect(finding.headline).toBe("Qb4 allowed Nxc7, attacking your rook on a8.");
});
