import { it, expect } from "vitest";
import {
  begin,
  choiceOrder,
  firstResult,
  headline,
  hint,
  judge,
  open,
  outcome,
  respond,
  reveal,
  unaided,
  validate,
  type ChoiceDecision,
  type MoveDecision,
  type SquareDecision,
  type Verdict,
} from "../../src/web/coach/decision.ts";

const race = "8/8/8/6k1/1P6/8/8/7K b - - 0 1";
const move: MoveDecision = {
  kind: "move",
  question: "Catch the pawn",
  cue: "Enter the square",
  answers: ["Kf4", "Kf5", "Kf6"],
  replies: { Kg6: "One step short", Kf4: "Also works" },
};
const square: SquareDecision = { kind: "square", question: "Which pawn?", cue: "Look", answers: ["g5"] };
const choice: ChoiceDecision = {
  kind: "choice",
  question: "Why?",
  cue: "Compare",
  options: [
    { label: "Right", correct: true, reason: "Because" },
    { label: "Wrong", correct: false, reason: "Not so" },
  ],
};

it("judges legal moves, accepts every listed alternative and rejects illegal input", () => {
  expect(judge(race, move, { kind: "move", from: "g5", to: "f4" })).toEqual({
    correct: true,
    key: "Kf4",
    label: "Kf4",
    note: "Also works",
  });
  expect(judge(race, move, { kind: "move", from: "g5", to: "f6" })?.correct).toBe(true);
  expect(judge(race, move, { kind: "move", from: "g5", to: "g6" })).toMatchObject({
    correct: false,
    note: "One step short",
  });
  expect(judge(race, move, { kind: "move", from: "g5", to: "e3" })).toBeNull();
  expect(judge(race, move, { kind: "square", square: "f4" })).toBeNull();
  // Check marks do not matter when matching an answer.
  const mate = "6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1";
  const m: MoveDecision = { kind: "move", question: "Mate", cue: "Back rank", answers: ["Ra8"] };
  expect(validate(mate, m)).toEqual([]);
  expect(judge(mate, m, { kind: "move", from: "a1", to: "a8" })).toMatchObject({
    correct: true,
    label: "Ra8#",
  });
});

it("judges squares and choices, giving each option its reason", () => {
  const fen = "8/8/8/6P1/8/8/8/k6K w - - 0 1";
  expect(judge(fen, square, { kind: "square", square: "g5" })?.correct).toBe(true);
  expect(judge(fen, square, { kind: "square", square: "z9" })).toBeNull();
  expect(judge(fen, choice, { kind: "choice", index: 1 })).toMatchObject({ correct: false, note: "Not so" });
  expect(judge(fen, choice, { kind: "choice", index: 2 })).toBeNull();
});

it("rejects decisions that cannot be answered in their position", () => {
  expect(validate(race, { ...move, answers: ["Kf4", "Ke3"] })).toContain("illegal answer: Ke3");
  expect(validate(race, { ...move, replies: { Kd4: "x" } })).toContain("reply for an illegal move: Kd4");
  expect(validate(race, { ...square, answers: [] })).toContain("no answer");
  expect(
    validate(race, { ...choice, options: choice.options.map((o) => ({ ...o, correct: true })) }),
  ).toContain("no wrong option");
  expect(
    validate(race, { ...choice, options: [{ ...choice.options[0]!, reason: " " }, choice.options[1]!] }),
  ).toContain("option without a reason");
});

const right: Verdict = { correct: true, key: "g5", label: "g5" };
const wrong: Verdict = { correct: false, key: "h6", label: "h6" };

it("keeps the first response apart from a retry and never reveals on a wrong answer", () => {
  let a = respond(begin(), wrong);
  expect(open(a)).toBe(true);
  expect(a.revealed).toBe(false);
  expect(outcome(a)).toBe("pending");
  expect(firstResult(a)).toEqual({ correct: false, hint: false, revealed: false });
  a = respond(hint(a), wrong);
  a = respond(a, right);
  expect(outcome(a)).toBe("retried");
  expect(headline(a)).toBe("Found on try 3");
  expect(unaided(a)).toBe(false);
  // A hint taken after the first miss does not change what the first response was.
  expect(firstResult(a)).toEqual({ correct: false, hint: false, revealed: false });
  // Once solved, further taps and reveals are ignored.
  expect(respond(a, wrong)).toBe(a);
  expect(reveal(a)).toBe(a);
});

it("credits only a first correct response without a hint", () => {
  expect(unaided(respond(begin(), right))).toBe(true);
  const hinted = respond(hint(begin()), right);
  expect(outcome(hinted)).toBe("hinted");
  expect(firstResult(hinted)).toEqual({ correct: true, hint: true, revealed: false });
});

it("records a deliberate reveal as studied, but keeps a prior miss as the first response", () => {
  const studied = reveal(begin());
  expect(outcome(studied)).toBe("revealed");
  expect(firstResult(studied)).toEqual({ correct: false, hint: false, revealed: true });
  const after = reveal(respond(begin(), wrong));
  expect(outcome(after)).toBe("revealed");
  expect(firstResult(after)).toEqual({ correct: false, hint: false, revealed: false });
  expect(respond(after, right)).toBe(after);
  expect(firstResult(begin())).toBeNull();
});

it("a check on h7 leaves three king replies and the rear rook can take over", async () => {
  const { Chess } = await import("chess.js");
  const { course } = await import("../../src/web/coach/course.ts");
  const game = new Chess(course.find((l) => l.id === "push")!.fen);
  game.move("h7+");
  expect(game.moves().sort()).toEqual(["Kf7", "Kg7", "Kh8"]);
  game.move("Kh8");
  game.move("Rd4");
  expect(game.attackers("h7", "w")).toContain("h1");
  expect(game.moves()).not.toContain("Kxh7");
});

it("varies the correct option’s position without changing grading keys", () => {
  expect(choiceOrder(3, () => 0)).toEqual([1, 2, 0]);
  expect(choiceOrder(3, () => 0.99)).toEqual([0, 1, 2]);
});

it("plays a race branch: the late king arrives one step short", async () => {
  const { Chess } = await import("chess.js");
  const { prompts, promptPosition } = await import("../../src/web/coach/prompts.ts");
  const { branchLine, branchStart, chaseSteps } = await import("../../src/web/coach/decision.ts");
  const p = prompts.find((x) => x.guide === "race" && x.kind === "move")!;
  const fen = promptPosition(p).fen();
  expect(validate(fen, p)).toEqual([]);
  const b = new Chess(fen);
  for (const san of branchLine(p.branches!.Kg6!)) b.move(san);
  expect(b.get("b8")).toMatchObject({ type: "q", color: "w" });
  expect(b.moves({ verbose: true }).some((m) => m.to === "b8")).toBe(false);
  // Every shortest route must accept the pawn's scripted pushes and arrive too late.
  const chase = p.branches!.Kg6!;
  const start = branchStart(fen, chase);
  const target = chase.chase!;
  expect(new Set(chaseSteps(start, target).answers)).toEqual(new Set(chase.answers));
  const pushes = branchLine(chase).slice(start.history().length).filter((_, i) => i % 2);
  function visit(position: typeof start, i: number) {
    const { answers, remaining } = chaseSteps(position, target);
    expect(remaining).toBe(5 - i);
    for (const move of answers) {
      const next = new Chess(position.fen());
      next.move(move);
      const pawn = next.move(pushes[i]!);
      if (i + 1 < pushes.length) visit(next, i + 1);
      else {
        expect(pawn.promotion).toBe("q");
        expect(pawn.to).toBe(target);
        expect(next.moves({ verbose: true }).some(m => m.to === target)).toBe(false);
      }
    }
  }
  visit(start, 0);
  // Every guide prompt with branches stays valid.
  for (const q of prompts) expect(validate(promptPosition(q).fen(), q), q.guide + "@" + q.at).toEqual([]);
});
