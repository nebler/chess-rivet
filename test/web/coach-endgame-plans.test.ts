import { describe, it, expect } from "vitest";
import { Chess, type Color } from "chess.js";
import {
  checklist,
  endgamePlans,
  passerTiming,
  planConcepts,
  seventhRank,
  stalemateCheck,
} from "../../src/web/coach/endgame-plans.ts";
import { branchLine, judge, validate, type Decision } from "../../src/web/coach/decision.ts";
import type { DrillStep, Insight } from "../../src/web/coach/insight.ts";
import { scan } from "../../src/web/coach/scan.ts";
import { topic } from "../../src/web/coach/personal.ts";

function game(fen: string, sans: string) {
  const b = new Chess(fen);
  for (const san of sans.split(" ").filter(Boolean)) b.move(san);
  return b.history({ verbose: true });
}
const bare = (s: string) => s.replace(/[+#]+$/, "");
const keys = (d: Decision) =>
  d.kind === "choice" ? d.options.flatMap((o, i) => (o.correct ? [String(i)] : [])) : d.answers.map(bare);

// Every node must be a fair question in its own position, with an explanation for each answer and
// legal what-if lines. The replay steps must be legal from the insight position.
function valid(i: Insight, color: Color) {
  expect(planConcepts).toContain(i.concept);
  expect(new Chess(i.fen).turn()).toBe(color);
  expect(i.answers.length).toBeGreaterThan(0);
  const line = new Chess(i.fen);
  for (const s of i.steps) {
    expect(line.move(s.san).san).toBe(s.san);
    expect(s.text).toMatch(/^(In the game|Possible)/);
    for (const mark of s.marks) expect(mark).toMatch(/^(!?[a-h][1-8][a-h][1-8]|[a-h][1-8])$/);
  }
  const walk = (node: DrillStep) => {
    const pos = new Chess(i.fen);
    for (const san of node.setup) pos.move(san);
    expect(validate(pos.fen(), node.decision)).toEqual([]);
    for (const k of keys(node.decision)) expect(node.explain[k]?.text).toBeTruthy();
    for (const [k, b] of Object.entries(node.decision.branches ?? {})) {
      const l = new Chess(pos.fen());
      for (const san of branchLine(b)) l.move(san);
      expect(k).toBeTruthy();
    }
    for (const n of Object.values(node.next ?? {})) walk(n);
  };
  walk(i.drill!);
}
function tryMove(fen: string, d: Decision, san: string) {
  const m = new Chess(fen).move(san);
  return judge(fen, d, { kind: "move", from: m.from, to: m.to, promotion: m.promotion })!;
}
const choose = (d: Decision, label: RegExp) =>
  d.kind === "choice" ? d.options.findIndex((o) => label.test(o.label)) : -1;

describe("react or improve", () => {
  it("with nothing attacked and the pawns blocked, the free move goes to the king", () => {
    const fen = "8/8/4k3/1p6/1P6/8/8/6K1 w - - 0 1";
    const i = checklist(game(fen, "Kf2 Kd5"), "w")!;
    valid(i, "w");
    expect(i).toMatchObject({ concept: "endgame-checklist", outcome: "found" });
    const d = i.drill!.decision;
    expect(d.kind).toBe("choice");
    const improve = choose(d, /king closer/);
    expect(judge(fen, d, { kind: "choice", index: improve })!.correct).toBe(true);
    expect(judge(fen, d, { kind: "choice", index: choose(d, /anyway/) })!.correct).toBe(false);
    const play = i.drill!.next![String(improve)]!;
    expect(play.verifyReply).toBe(true);
    expect(play.decision.kind === "move" && [...play.decision.answers].sort()).toEqual(["Kf1", "Kf2"]);
    expect(play.explain["Kf2"]!.text).toContain("their pawn on b5");
    // A safe move that leaves the king at home is explained, not just marked wrong.
    expect(tryMove(fen, play.decision, "Kg2").note).toMatch(/doesn’t bring the king closer/);
  });

  it("when a piece hangs, reacting comes first and the losing move is a playable line", () => {
    const fen = "3r4/4k3/8/7p/7P/8/8/3R2K1 w - - 0 1";
    const i = checklist(game(fen, "Kf2 Rxd1"), "w")!;
    valid(i, "w");
    expect(i.outcome).toBe("missed");
    const d = i.drill!.decision;
    const react = choose(d, /Prevent a material loss/);
    expect(judge(fen, d, { kind: "choice", index: react })!.correct).toBe(true);
    expect(judge(fen, d, { kind: "choice", index: choose(d, /king closer/) })!.note).toMatch(/^Not yet/);
    const play = i.drill!.next![String(react)]!;
    expect(play.decision.kind === "move" && play.decision.answers).toContain("Rxd8");
    const miss = tryMove(fen, play.decision, "Kf2");
    expect(miss.correct).toBe(false);
    expect(miss.note).toContain("rook on d1");
    expect(play.decision.branches!["Kf2"]!.answers).toContain("Rxd1");
  });

  it("stays quiet when a pawn can still move safely or a capture is on", () => {
    expect(checklist(game("8/8/4k3/1p6/1P6/8/6P1/6K1 w - - 0 1", "Kf2"), "w")).toBeNull();
    expect(checklist(game("8/8/4k3/1p6/1P6/8/8/r5KR w - - 0 1", "Kf2"), "w")).toBeNull();
  });
});

describe("rook on their second rank", () => {
  it("is worth it when a loose pawn or the king is there", () => {
    const fen = "6k1/p7/8/8/8/8/P4PPP/1R4K1 w - - 0 1";
    const i = seventhRank(game(fen, "Rb7 a5"), "w")!;
    valid(i, "w");
    expect(i.outcome).toBe("found");
    const d = i.drill!.decision;
    expect(judge(fen, d, { kind: "choice", index: choose(d, /loose pawn/) })!.correct).toBe(true);
    expect(judge(fen, d, { kind: "choice", index: choose(d, /shuts their king/) })!.correct).toBe(true);
    expect(judge(fen, d, { kind: "choice", index: choose(d, /nothing to attack/) })!.correct).toBe(false);
    const go = i.drill!.next![String(choose(d, /loose pawn/))]!;
    expect(go.decision.kind === "move" && go.decision.answers).toEqual(["Rb7"]);
  });

  it("is not worth it when the rook covers the path of their passed pawn", () => {
    const fen = "8/8/6k1/8/p7/8/5PPP/1R4K1 w - - 0 1";
    const i = seventhRank(game(fen, "Rb7 a3"), "w")!;
    valid(i, "w");
    expect(i.outcome).toBe("missed");
    const d = i.drill!.decision;
    const stay = choose(d, /needed against/);
    expect(judge(fen, d, { kind: "choice", index: stay })!.correct).toBe(true);
    expect(d.kind === "choice" && d.options[stay]!.reason).toContain("covers a1");
    // The tempting answer comes with the pawn's reply to play out.
    const go = choose(d, /loose pawn/);
    expect(judge(fen, d, { kind: "choice", index: go })!.correct).toBe(false);
    expect(d.branches![String(go)]!.answers).toEqual(["a3"]);
    expect(i.steps.map((s) => s.san)).toEqual(["Rb7", "a3"]);
  });

  it("says when there is nothing to do there", () => {
    const fen = "8/2p5/3k4/8/8/8/2P2PPP/1R4K1 w - - 0 1";
    const i = seventhRank(game(fen, "Kf1"), "w")!;
    valid(i, "w");
    const d = i.drill!.decision;
    expect(judge(fen, d, { kind: "choice", index: choose(d, /nothing to attack/) })!.correct).toBe(true);
    expect(judge(fen, d, { kind: "choice", index: choose(d, /loose pawn/) })!.note).toContain("guarded");
  });
});

describe("push now or prepare", () => {
  it("pushes when the next square survives the count, double steps included", () => {
    const fen = "8/8/8/3k4/8/8/P7/6K1 w - - 0 1";
    const i = passerTiming(game(fen, "a4 Kc5"), "w")!;
    valid(i, "w");
    expect(i.outcome).toBe("found");
    const d = i.drill!.decision;
    expect(judge(fen, d, { kind: "choice", index: choose(d, /^Push now/) })!.correct).toBe(true);
    expect(judge(fen, d, { kind: "choice", index: choose(d, /Wait/) })!.correct).toBe(false);
    const play = Object.values(i.drill!.next!)[0]!;
    expect(play.decision.kind === "move" && [...play.decision.answers].sort()).toEqual(["a3", "a4"]);
  });

  it("hints the pawn named in the plan even when a second passer can advance", () => {
    const fen = "8/6b1/2p5/8/2p5/8/3K4/7k b - - 0 1";
    const i = passerTiming(game(fen, "c3+"), "b")!;
    expect(i.drill!.decision.question).toContain("c4 wants to go to c3");
    const play = i.drill!.next!["0"]!;
    expect(play.decision.kind === "move" && play.decision.answers).toEqual(["c3+", "c5"]);
    expect(play.explain["c5"]!.marks).toEqual(["c6c5"]);
  });

  it("guards the square first when the push would lose the pawn", () => {
    const fen = "8/8/8/8/2k5/1p6/8/2K5 b - - 0 1";
    const found = passerTiming(game(fen, "Kc3 Kb1 b2"), "b")!;
    valid(found, "b");
    expect(found.outcome).toBe("found");
    const d = found.drill!.decision;
    const prepare = choose(d, /^Prepare/);
    expect(judge(fen, d, { kind: "choice", index: prepare })!.correct).toBe(true);
    expect(d.branches![String(choose(d, /^Push now/))]!.answers).toEqual(["Kxb2"]);
    const play = found.drill!.next![String(prepare)]!;
    expect(play.decision.kind === "move" && play.decision.answers).toEqual(["Kc3"]);
    expect(play.explain["Kc3"]!.text).toContain("adds a guard to b2");
    expect(passerTiming(game(fen, "b2 Kxb2"), "b")!.outcome).toBe("missed");
  });
});

describe("stalemate when far ahead", () => {
  it("teaches the move that left no legal reply", () => {
    const fen = "7k/5Q2/4K3/8/8/8/8/8 w - - 0 1";
    const moves = game(fen, "Kf6");
    const i = stalemateCheck(moves, "w")!;
    valid(i, "w");
    expect(i.outcome).toBe("missed");
    const d = i.drill!.decision;
    expect(tryMove(fen, d, "Kf6").note).toMatch(/stalemate, a draw/);
    expect(tryMove(fen, d, "Qe8+").correct).toBe(true);
    // Never for the side that was behind: there a stalemate is a save.
    expect(stalemateCheck(game("7k/5Q2/4K3/8/8/8/8/8 w - - 0 1", "Kf6"), "b")).toBeNull();
    expect(stalemateCheck(game("7k/8/6KP/8/8/8/8/8 w - - 0 1", "h7"), "w")).toBeNull();
  });
});

it("is wired into the history scan with its own topic names", () => {
  const pgn = '[SetUp "1"]\n[FEN "7k/5Q2/4K3/8/8/8/8/8 w - - 0 1"]\n\n1. Kf6 1/2-1/2';
  const e = scan({
    pgn,
    color: "white",
    result: "draw",
    timeClass: "blitz",
    opponent: "Example",
    gameId: "x",
    rated: true,
    pgnHash: "d".repeat(64),
  });
  const item = e.insights.find((x) => x.concept === "stalemate-check")!;
  expect(item.played).toBe("Kf6");
  for (const c of planConcepts) expect(topic({ ...item, concept: c })).not.toBe("Read the position");
  expect(endgamePlans(game(new Chess().fen(), "e4 e5"), "w")).toEqual([]);
});

it("can cross an attacked square with a double pawn push", () => {
  const idea = passerTiming(game("7k/8/8/8/2n5/8/P1K5/8 w - - 0 1", "a4"), "w")!;
  expect(idea.drill!.next!["0"]!.decision).toMatchObject({answers: ["a4"]});
});
it("distinguishes a guarded pawn from an immediate material loss", () => {
  const idea = checklist(game("7k/8/8/1p1n4/1P6/8/8/1R4K1 w - - 0 1", "Kf2"), "w")!;
  expect(JSON.stringify(idea)).not.toMatch(/nothing (of yours )?(is|was) (under )?attack/i);
});
it("never recommends a claimable fifty-move draw as a way to keep playing", () => {
  const idea = stalemateCheck(game("7k/5Q2/4K3/8/8/8/8/8 w - - 99 68", "Kf6"), "w");
  expect(idea).toBeNull();
});

it("recognizes the other rook covering f1 and the bishop on d7", () => {
  const idea = seventhRank(game("r7/3b4/6k1/pp1P1p2/8/P7/1PP4P/2KRR3 w - - 0 29", "Re7"), "w")!;
  valid(idea, "w");
  expect(idea.drill!.next!["0"]!.explain.Re7!.text).toContain("bishop on d7");
});
it("offers an active rook move before prescribing a king walk", () => {
  const idea = checklist(game("6k1/6r1/5p2/1R6/5p2/1P3P2/P4K1P/8 b - - 0 35", "Ra7"), "b")!;
  valid(idea, "b");
  expect(idea.drill!.next!["2"]!.explain.Ra7!.text).toContain("pawn on a2");
});
it("does not grade a material drill when a sacrifice may be needed against mate", () => {
  expect(checklist(game("6N1/6R1/6p1/5p1p/6k1/6P1/5PKP/4r3 b - - 0 40", "g5"), "b")).toBeNull();
});
