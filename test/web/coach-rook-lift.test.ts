import { it, expect } from "vitest";
import { Chess } from "chess.js";
import { guides } from "../../src/web/coach/guides.ts";
import { walk } from "../../src/web/coach/walk.ts";
import { foundations } from "../../src/web/coach/foundations.ts";
import { prompts, promptAtStep, promptPosition, type GuidePrompt } from "../../src/web/coach/prompts.ts";
import { validate, judge, branchLine, branchStart, type Decision } from "../../src/web/coach/decision.ts";

const rook = guides.find((g) => g.id === "rook-lift")!;
const at = (moves: string) => prompts.find((p) => p.guide === "rook-lift" && p.at === moves)!;
const play = (fen: string, sans: string) => {
  const b = new Chess(fen);
  for (const san of sans.split(" ").filter(Boolean)) b.move(san);
  return b;
};
const correct = (fen: string, d: Decision, san: string) => {
  const m = new Chess(fen).move(san);
  return judge(fen, d, { kind: "move", from: m.from, to: m.to })!.correct;
};

it("makes the London lesson a journey of decisions, not Next taps", () => {
  // Main journey: overview, both game examples, then the main route to its summary.
  const screens: ("passive" | Decision["kind"])[] = ["passive"];
  for (const ex of foundations["rook-lift"]!) {
    const b = new Chess(ex.fen);
    for (const [moves, , , ask] of ex.steps) {
      for (const san of moves.split(" ").filter(Boolean)) b.move(san);
      if (ask) expect(validate(b.fen(), ask), ex.title).toEqual([]);
      screens.push(ask ? ask.kind : "passive");
    }
  }
  const steps = walk(rook, 0);
  steps.forEach((_, i) => {
    const p = promptAtStep("rook-lift", steps, i);
    screens.push(p ? p.kind : "passive");
  });
  const decisions = screens.filter((s) => s !== "passive");
  expect(decisions.length).toBeGreaterThanOrEqual(8);
  expect(decisions.filter((s) => s === "move").length).toBeGreaterThanOrEqual(3);
  expect(decisions).toContain("choice");
  expect(screens.filter((s) => s === "passive").length).toBeLessThanOrEqual(10);
  // One of the played moves is Black's.
  expect(
    prompts.some((p) => p.guide === "rook-lift" && p.kind === "move" && promptPosition(p).turn() === "b"),
  ).toBe(true);
});

it("accepts only the recapture that clears the h1 rook's file, and only g5 adds a second attacker", () => {
  const [opened, route] = foundations["rook-lift"]!;
  const ask1 = opened!.steps[0]![3]!;
  expect(correct(opened!.fen, ask1, "hxg3")).toBe(true);
  expect(correct(opened!.fen, ask1, "fxg3")).toBe(false);
  const after = play(opened!.fen, "hxg3");
  expect(["h2", "h3", "h4", "h5"].every((s) => !after.get(s as "h2"))).toBe(true);

  const ask2 = route!.steps[0]![3]!;
  const b = new Chess(route!.fen);
  const doubled = b.moves().filter((san) => play(route!.fen, san).attackers("h6", "w").length >= 2);
  expect(doubled).toEqual(["g5"]);
  for (const san of doubled) expect(correct(route!.fen, ask2, san)).toBe(true);
});

it("checks every claim about the captures on h6 and the king", () => {
  const start = promptPosition(at(""));
  // Only two pieces can take; the pawn capture blocks the rook's file.
  expect(start.moves().filter((m) => m.includes("xh6")).sort()).toEqual(["Rxh6", "gxh6"]);
  expect(play(start.fen(), "gxh6").get("h6")).toMatchObject({ type: "p", color: "w" });
  // No black piece defends h6 before the capture.
  expect(start.attackers("h6", "b")).toEqual([]);
  // The king can come next to the rook but not take it while g5 stands.
  expect(play(start.fen(), "Rxh6 Kg7").attackers("h6", "w")).toContain("g5");
  expect(play(start.fen(), "Rxh6 Kg7 Qh2").moves()).not.toContain("Kxh6");
  // A rook can take on the guarded square; the king could not.
  expect(play(start.fen(), "Rxh6 Kg7 Qh2 Rh8 a3").moves()).toContain("Rxh6");
  const queen = promptPosition(at("Rxh6 Kg7"));
  expect(queen.moves().filter((m) => m.startsWith("Qh")).sort()).toEqual(["Qh2", "Qh5"]);
  expect(play(queen.fen(), "Qh5").moves()).toContain("gxh5");
});

it("keeps Black's defence, the plan and the mate threat honest", () => {
  // Black's only defence: Rh8 is the one move that covers h7 with a rook.
  const black = promptPosition(at("Rxh6 Kg7 Qh2"));
  expect(black.turn()).toBe("b");
  expect(play(black.fen(), "Kg8 Rh8+ Kg7 Qh6").isCheckmate()).toBe(true);
  expect(play(black.fen(), "Qf6 gxf6+ Kg8 Rh8").isCheckmate()).toBe(true);
  // Plan: moving the d4 rook to b4 or e4 allows …Rd1 mate.
  const plan = promptPosition(at("Rxh6 Kg7 Qh2 Rh8"));
  for (const san of ["Rb4", "Re4"]) expect(play(plan.fen(), san + " Rd1").isCheckmate()).toBe(true);
  expect(play(plan.fen(), "Rxh8 Rxh8").get("h8")).toMatchObject({ type: "r", color: "b" });
  // The mate threat: every accepted answer stops …Qd1#, and every reply that promises mate delivers it.
  const p = at("Rxh6 Kg7 Qh2 Rh8 Rxd8 Qxd8") as GuidePrompt & { kind: "move" };
  const threat = promptPosition(p);
  expect(play(threat.fen(), "a3 Qd1").isCheckmate()).toBe(true);
  for (const san of p.answers) expect(play(threat.fen(), san).moves()).not.toContain("Qd1#");
  // Every move that allows mate offers the mate as a playable branch, and the note doesn't give it away.
  for (const [san, text] of Object.entries(p.replies!))
    if (text.includes("mate in one")) {
      expect(play(threat.fen(), san + " Qd1").isCheckmate(), san).toBe(true);
      expect(p.branches![san]).toMatchObject({ setup: san, answers: ["Qd1#"] });
      expect(text).not.toMatch(/Qd1/);
    }
  expect(Object.keys(p.branches!)).toContain("c4");
  for (const san of ["b4", "Qd2"]) expect(play(threat.fen(), san).moves()).not.toContain("Qd1#");
  expect(p.replies!.b4).toBeDefined();
  expect(p.replies!.Qd2).toBeDefined();
});

it("accepts both checking recaptures and shows the bishop is still loose afterwards", () => {
  const p = at("Rxh6 Kg7 Qh2 Rh8 Rxd8 Qxd8 b3 Rxh6") as GuidePrompt & { kind: "move" };
  const b = promptPosition(p);
  for (const san of ["gxh6", "Qxh6"]) {
    expect(correct(b.fen(), p, san)).toBe(true);
    const after = play(b.fen(), san);
    expect(after.inCheck()).toBe(true);
    for (const reply of after.moves()) expect(play(after.fen(), reply).moves(), reply).toContain("bxa4");
  }
  // Grabbing the bishop first leaves the queen hanging to the h6 rook.
  expect(play(b.fen(), "bxa4").moves()).toContain("Rxh2");
});

it("lets each tempting London mistake be played out by the opponent, legally and without spoilers", () => {
  const line = (p: GuidePrompt, key: string) => {
    const b = p.branches![key]!;
    return play(promptPosition(p).fen(), branchLine(b).join(" "));
  };
  const capture = at("");
  expect(validate(promptPosition(capture).fen(), capture)).toEqual([]);
  // gxh6 lets …b4 hit c3 while the h1 rook is blocked by its own pawn.
  expect(capture.replies!.gxh6).not.toMatch(/b4/);
  const b4 = line(capture, "gxh6");
  expect(b4.attackers("c3", "b")).toContain("b4");
  expect(b4.get("h6")).toMatchObject({ type: "p", color: "w" });
  expect(b4.moves({ square: "h1", verbose: true }).some((m) => m.to === "h6")).toBe(false);
  // The optional defence after Rxh6 is marked as such and both recaptures count.
  const side = capture.branches!.Rxh6!;
  expect(side.optional).toBe(true);
  expect(branchStart(promptPosition(capture).fen(), side).moves().filter((m) => m.endsWith("xd4")).sort()).toEqual(
    [...side.answers].sort(),
  );
  expect(line(capture, "Rxh6").attackers("h6", "w")).toContain("g5");
  // Qh5 loses the queen to …gxh5.
  const queen = at("Rxh6 Kg7");
  expect(queen.replies!.Qh5).not.toMatch(/gxh5/);
  expect(line(queen, "Qh5").get("h5")).toMatchObject({ type: "p", color: "b" });
  // c4 allows …Qd1#.
  const threat = at("Rxh6 Kg7 Qh2 Rh8 Rxd8 Qxd8");
  expect(line(threat, "c4").isCheckmate()).toBe(true);
  // A king that walked away from d1 is not told it could have taken the queen.
  expect(threat.branches!.Kb1!.explain).not.toMatch(/king can’t take/);
  expect(threat.branches!.c4!.explain).toMatch(/king can’t take/);
});

it("rejects a branch that is illegal, starts with another move or is spoiled by its reply", () => {
  const p = at("Rxh6 Kg7") as GuidePrompt & { kind: "move" };
  const fen = promptPosition(p).fen();
  const branch = p.branches!.Qh5!;
  expect(validate(fen, { ...p, branches: { Qh5: { ...branch, answers: ["Kxh5"] } } })).toContain(
    "branch Qh5: illegal answer Kxh5",
  );
  expect(validate(fen, { ...p, branches: { Qh5: { ...branch, setup: "Qh2" } } })).toContain(
    "branch Qh5: setup must start with Qh5",
  );
  expect(validate(fen, { ...p, replies: { ...p.replies, Qh5: "…gxh5 wins it." } })).toContain(
    "branch Qh5: reply reveals gxh5",
  );
});
