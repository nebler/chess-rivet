import { bestCapture, counted, keepText } from "../../src/web/coach/tactic-drills.ts";
import { describe, it, expect } from "vitest";
import { Chess, type Color } from "chess.js";
import { tactics } from "../../src/web/coach/tactics.ts";
import { branchLine, judge, validate, type Decision } from "../../src/web/coach/decision.ts";
import type { DrillStep, Insight } from "../../src/web/coach/insight.ts";

const game = (fen: string, sans: string[]) => {
  const b = new Chess(fen);
  for (const s of sans) b.move(s);
  return b.history({ verbose: true });
};
const bare = (s: string) => s.replace(/[+#]+$/, "");
const keys = (d: Decision) =>
  d.kind === "choice" ? d.options.flatMap((o, i) => (o.correct ? [String(i)] : [])) : d.answers.map(bare);

// Every question is fair in its own position: legal answers, an explanation for each, legal
// what-if lines, and a "game" label only where the setup moves are the recorded ones.
function walk(i: Insight, sans: string[], node: DrillStep, seen: DrillStep[] = []) {
  seen.push(node);
  const pos = new Chess(i.fen);
  for (const san of node.setup) pos.move(san);
  expect(validate(pos.fen(), node.decision)).toEqual([]);
  for (const k of keys(node.decision)) expect(node.explain[k]?.text).toBeTruthy();
  for (const v of Object.values(node.explain))
    for (const mark of v.marks) expect(mark).toMatch(/^!?[a-h][1-8]([a-h][1-8])?$/);
  for (const b of Object.values(node.decision.branches ?? {})) {
    const l = new Chess(pos.fen());
    for (const san of branchLine(b)) l.move(san);
  }
  const recorded = node.setup.every((san, k) => sans[i.ply + k] === san);
  expect(node.source).toBe(recorded ? "game" : "possible");
  expect(JSON.stringify(node)).not.toMatch(/\bbest\b|blunder/i);
  for (const [k, n] of Object.entries(node.next ?? {})) {
    expect(keys(node.decision)).toContain(k);
    walk(i, sans, n, seen);
  }
  return seen;
}
function lesson(fen: string, sans: string[], concept: string, color: Color = "w") {
  const i = tactics(game(fen, sans), color).find((x) => x.concept === concept)!;
  expect(i).toBeTruthy();
  expect(i.drill).toBeTruthy();
  return { i, nodes: walk(i, sans, i.drill!) };
}
function play(fen: string, node: DrillStep, san: string) {
  const pos = new Chess(fen);
  for (const s of node.setup) pos.move(s);
  const m = new Chess(pos.fen()).move(san);
  return judge(pos.fen(), node.decision, { kind: "move", from: m.from, to: m.to, promotion: m.promotion })!;
}
const answers = (n: DrillStep) => (n.decision.kind === "choice" ? [] : n.decision.answers);

describe("playable tactic lessons", () => {
  it("a forking check: find the check, see their reply from the game, then collect", () => {
    const fen = "q3k3/8/8/3N3n/8/8/8/4K2R w - - 0 30";
    const sans = ["Nc7+", "Kd7", "Nxa8"];
    const { i } = lesson(fen, sans, "forking-check");
    const first = i.drill!;
    expect(first.source).toBe("game");
    expect(answers(first)).toContain("Nc7+");
    expect(first.explain["Nc7"]!.text).toMatch(/checks the king on e8 and attacks the queen on a8/);
    expect(first.explain["Nc7"]!.marks).toEqual(["c7e8", "c7a8"]);
    expect(play(fen, first, "Nc7+").correct).toBe(true);
    const collect = first.next!["Nc7"]!;
    expect(collect).toMatchObject({ setup: ["Nc7+", "Kd7"], source: "game", verifyReply: true });
    expect(collect.decision.question).toMatch(/answered the check with Kd7/);
    expect(play(fen, collect, "Nxa8").correct).toBe(true);
    expect(collect.explain["Nxa8"]!.text).toMatch(/takes the queen.*You played it in the game/);
    // The claim fields the engine check reads are unchanged.
    expect([i.steps[0]!.san, i.steps[2]!.san]).toEqual(["Nc7+", "Nxa8"]);
  });

  it("a missed forking check continues as a possible line, never as the game", () => {
    const fen = "q3k3/8/8/3N4/8/8/8/4K3 w - - 0 30";
    const { i } = lesson(fen, ["Ke2"], "forking-check");
    expect(i.outcome).toBe("missed");
    const first = i.drill!;
    const v = play(fen, first, "Ke2");
    expect(v.correct).toBe(false);
    expect(v.note).toMatch(/It was your move in the game/);
    const collect = first.next!["Nc7"]!;
    expect(collect.source).toBe("possible");
    expect(collect.decision.question).toMatch(/^Suppose Black answers/);
  });

  it("a free piece: every capture that wins as much counts, the game move is explained", () => {
    const fen = "4k3/8/8/n7/8/8/8/R3K3 w - - 0 30";
    const { i } = lesson(fen, ["Kf2"], "free-piece");
    const first = i.drill!;
    expect(answers(first)).toEqual(["Rxa5"]);
    expect(first.explain["Rxa5"]!.text).toMatch(/Nothing of Black’s can take back on a5/);
    const miss = play(fen, first, "Kf2");
    expect(miss.correct).toBe(false);
    expect(miss.note).toMatch(/wins nothing in a short count.*It was your move in the game/);
    expect(miss.note).not.toMatch(/Rxa5/);
  });

  it("after the capture, their threatening reply must be met to keep the material", () => {
    const fen = "4k2r/8/8/n7/8/8/8/R3K3 w - - 0 30";
    // In the game: the rook takes and Black attacks it at once.
    const found = lesson(fen, ["Rxa5", "Rh5"], "free-piece").i.drill!;
    const keep = found.next!["Rxa5"]!;
    expect(keep).toMatchObject({ setup: ["Rxa5", "Rh5"], source: "game", verifyReply: true });
    expect(keep.decision.question).toMatch(/Black answered Rh5\. Keep the extra material/);
    expect(keep.decision.cue).toMatch(/rook on a5 can be won/);
    expect(answers(keep)[0]).toBe("Rxh5");
    expect(play(fen, keep, "Rxh5").correct).toBe(true);
    const leave = play(fen, keep, "Kd2");
    expect(leave.correct).toBe(false);
    expect(leave.note).toMatch(/leaves White’s rook on a5 to be won/);
    // Missed in the game: the same follow-up is offered, labelled as a possible line.
    const missed = lesson(fen, ["Kf2"], "free-piece").i.drill!;
    expect(missed.next!["Rxa5"]).toMatchObject({ setup: ["Rxa5", "Rh5"], source: "possible" });
  });

  it("a piece moved into attack: name the attacker, take it as Black, then find a safe move", () => {
    const fen = "4k3/8/2p5/8/8/8/8/4KB2 w - - 0 30";
    const { i } = lesson(fen, ["Bb5", "cxb5"], "moved-into-attack");
    const notice = i.drill!;
    expect(notice.decision).toMatchObject({ kind: "square", answers: ["c6"] });
    expect(notice.explain["c6"]).toMatchObject({ marks: ["!c6b5"] });
    const take = notice.next!["c6"]!;
    expect(take).toMatchObject({ setup: ["Bb5"], source: "game" });
    expect(take.decision.question).toBe("Play as Black. What does Bb5 allow?");
    expect(play(fen, take, "cxb5").correct).toBe(true);
    expect(take.explain["cxb5"]!.text).toMatch(/Black played it in the game/);
    const fix = take.next!["cxb5"]!;
    expect(fix).toMatchObject({ setup: [], source: "game", verifyReply: true });
    expect(play(fen, fix, "Bc4").correct).toBe(true);
    const again = play(fen, fix, "Bb5");
    expect(again.correct).toBe(false);
    expect(again.note).toMatch(/bishop on b5 to be won\. It was your move in the game/);
    // The game move is a playable line: the reader takes as Black.
    expect(fix.decision.branches!["Bb5"]).toMatchObject({ answers: ["cxb5"] });
  });

  it("a piece left hanging: saving it is the decision, and moving it away counts", () => {
    const fen = "4k3/8/1b6/8/3N4/8/8/4K3 w - - 0 30";
    const { i } = lesson(fen, ["Kf2", "Bxd4+"], "left-hanging");
    const fix = i.drill!.next!["d4"]!.next!["Bxd4"]!;
    expect(fix.decision.question).toBe("Back to your move. Keep the knight on d4.");
    const safe = answers(fix);
    expect(safe).toContain("Nf5");
    expect(safe.every((s) => s.startsWith("N"))).toBe(true);
    expect(fix.explain["Nf5"]!.text).toMatch(/moves the knight out of the attack/);
    expect(play(fen, fix, "Kf2").note).toMatch(/knight on d4 to be won/);
  });

  it("an abandoned guard: name what the piece guards before moving it", () => {
    const fen = "3rk3/8/8/8/3B4/1N6/8/4K3 w - - 0 30";
    const { i } = lesson(fen, ["Na5", "Rxd4"], "abandoned-guard");
    const notice = i.drill!;
    expect(notice.decision).toMatchObject({ kind: "square", answers: ["d4"] });
    expect(notice.explain["d4"]!.text).toMatch(/knight on b3 guards your bishop on d4\. After Na5, nothing else guards it/);
    expect(notice.explain["d4"]!.marks).toEqual(["b3d4"]);
    const take = notice.next!["d4"]!;
    expect(play(fen, take, "Rxd4").correct).toBe(true);
    const fix = take.next!["Rxd4"]!;
    expect(play(fen, fix, "Na5").correct).toBe(false);
    expect(play(fen, fix, "Kd2").correct).toBe(true);
  });

  it("never offers a capture that allows mate in one or stalemates as an answer", () => {
    // Taking the queen on h1 stalemates; the lesson must not accept a drawn position as winning.
    const fen = "8/3R4/7P/1NB3R1/P7/6Pk/5P2/6Kb w - - 3 40";
    for (const i of tactics(game(fen, ["h7"]), "w"))
      if (i.drill) for (const n of walk(i, ["h7"], i.drill)) expect(answers(n)).not.toContain("Kxh1");
  });
});

it("counts the legal en passant reply even though its destination is empty", () => {
  const b = new Chess("4k3/8/8/8/3p4/8/4P3/4K3 w - - 0 1");
  const push = counted(b).find((c) => c.move.san === "e4")!;
  expect(push.net).toBe(-1);
  expect(bestCapture(push.after).gain).toBe(1);
  expect(push.firsts.map((m) => m.san)).toEqual(["dxe3"]);
});

it("names the recapture and the net gain of a queen for a rook", () => {
  const b = new Chess("3qk3/8/8/8/8/8/8/3RK3 w - - 0 1");
  const take = counted(b).find((c) => c.move.san === "Rxd8+")!;
  expect(keepText(take, b, null, "Black")).toMatch(/Kxd8.*gain 4 points/);
});

it("accepts either profitable capture and explains a second target after recapture", () => {
  const black = lesson("r1bq1rk1/ppp2pbp/2n1p1p1/3p4/3PN2N/1P1BP3/PBP2PPP/R2QK2R b KQ - 0 10", ["Qxh4"], "free-piece", "b");
  expect(answers(black.i.drill!)).toContain("dxe4");
  const white = lesson("r5n1/1pNbk3/p1n5/1Bp1rp1p/Q5pq/4P3/PP1N1PPP/R3K2R w Q - 2 22", ["Nxa8"], "free-piece");
  expect(answers(white.i.drill!)).toContain("Bxc6");
  expect(white.i.drill!.explain.Bxc6!.text).toContain("Nxa8");
});

it("doesn't prescribe saving a rook when it has to stop promotion", () => {
  const moves = game("8/PKP2p1p/3k2p1/8/r7/8/P4P1P/8 b - - 0 42", ["Rxa7+"]);
  expect(tactics(moves, "b").some((i) => i.concept === "moved-into-attack")).toBe(false);
});
