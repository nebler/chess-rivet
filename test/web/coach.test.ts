import { guides, frames, type Beat } from "../../src/web/coach/guides.ts";
import { describe, it, expect } from "vitest";
import { Chess } from "chess.js";
import { course, matches } from "../../src/web/coach/course.ts";
import { scan } from "../../src/web/coach/scan.ts";
import { coachResult } from "../../src/domain/coach.ts";

describe("Chess Sense", () => {
  it("replays the exercises and distinguishes game moves", () => {
    expect(new Set(course.map((l) => l.id)).size).toBe(10);
    for (const lesson of course) {
      const b = new Chess(lesson.fen);
      if (lesson.played)
        expect(matches(lesson, new Chess(lesson.fen).move(lesson.played[0]).san)).toBe(false);
      for (const [i, [san]] of lesson.line.entries()) {
        if (i === 1 && ["block", "clearance"].includes(lesson.id)) expect(b.moves()).toEqual([san]);
        const actual = b.move(san).san;
        expect(actual).toBe(san);
        if (!i) expect(matches(lesson, actual)).toBe(true);
      }
      if (lesson.mate || lesson.id === "block") expect(b.isCheckmate()).toBe(true);
      if (lesson.id === "race") expect(b.isDraw()).toBe(true);
    }
  });
  it("plays the accepted branches and the replies to tempting moves on the actual board", () => {
    for (const l of course) {
      for (const [san, line] of Object.entries(l.alternatives ?? {})) {
        expect(matches(l, san)).toBe(true);
        expect(line[0]?.[0]).toBe(san);
        const b = new Chess(l.fen);
        for (const [move] of line) expect(b.move(move).san).toBe(move);
        if (l.id === "race") expect(b.isDraw()).toBe(true);
      }
      for (const [san, [reply]] of Object.entries(l.replies ?? {})) {
        const b = new Chess(l.fen);
        b.move(san);
        expect(b.move(reply).san).toBe(reply);
      }
      for (const m of Object.keys(l.finishes ?? {})) {
        const b = new Chess(l.fen);
        for (const [san] of l.line.slice(0, 2)) b.move(san);
        expect(b.move(m).san).toBe(m);
      }
    }
    const race = course.find((l) => l.id === "race")!;
    expect(["Kf4", "Kf5", "Kf6", "Kg4"].map((m) => matches(race, m))).toEqual([true, true, true, false]);
  });
  const game = {
    result: "win",
    timeClass: "blitz",
    color: "black",
    gameId: "one",
    pgnHash: "hash",
    opponent: "rival",
    rated: true,
  } as const;
  it("finds missed mates even in wins and draws, counting the first opportunity only", () => {
    for (const result of ["win", "draw", "loss"] as const) {
      const report = scan({ ...game, result, pgn: "1. f3 e5 2. g4 Nc6 3. a3 Qh4#" });
      expect(report.mate).toMatchObject({ found: false, solution: "Qh4#", played: "Nc6", ply: 3 });
    }
    expect(scan({ ...game, pgn: "1. f3 e5 2. g4 Qh4#" }).mate?.found).toBe(true);
  });
  it("separates structural exposure from tactical errors", () => {
    const pgn = "1. g4 e5 2. h4 d5";
    expect(scan({ ...game, color: "white", pgn })).toMatchObject({ storm: 2, ending: null, mate: null });
    expect(scan({ ...game, pgn }).storm).toBeNull();
    expect(
      scan({ ...game, pgn: '[SetUp "1"]\n[FEN "8/2k2p1p/K5p1/8/8/8/P4P1P/8 b - - 1 44"]\n\n44... Kc6' })
        .ending,
    ).toBe(0);
  });
  it("rejects malformed or oversized practice results", () => {
    const r = {
      id: "entry",
      plan: true,
      move: true,
      finish: null,
      hint: false,
      revealed: false,
      seconds: 5,
      at: Date.now(),
    };
    expect(coachResult(r)).toEqual(r);
    expect(coachResult({ ...r, plan: "true" })).toBeNull();
    expect(coachResult({ ...r, id: "x".repeat(200) })).toBeNull();
    expect(coachResult({ ...r, at: Infinity })).toBeNull();
  });
});

it("checks each lesson branch from the game position and every intermediate move", () => {
  expect(guides).toHaveLength(9);
  for (const guide of guides) {
    expect(guide.routes).toHaveLength(2);
    guide.routes.forEach((route, i) => {
      const path = frames(guide, i);
      for (const [j, frame] of path.entries()) {
        expect(frame.steps.map((m) => m.san).join(" ")).toBe(route.beats[j]![0]);
        for (const mark of frame.marks) expect(mark).toMatch(/^!?([a-h][1-8]){1,2}$/);
      }
    });
  }
  const end = guides.find((g) => g.id === "entry")!;
  expect(new Chess(frames(end, 1).at(-1)!.fen).get("h1")).toMatchObject({ color: "b", type: "q" });
  const center = guides.find((g) => g.id === "pause")!;
  const b = new Chess(frames(center, 0)[2]!.fen);
  expect(b.moves()).toEqual(expect.arrayContaining(["Nxe5", "fxe5"]));
  expect(b.attackers("e5", "w")).toContain("f3");
});

import { chapters, observations } from "../../src/web/coach/chapters.ts";
import { transfer, consequences, twin } from "../../src/web/coach/transfer.ts";
import { walk } from "../../src/web/coach/walk.ts";
import { prompts, promptAtStep, promptFor, promptKey, promptPosition } from "../../src/web/coach/prompts.ts";
import { validate } from "../../src/web/coach/decision.ts";

it("replays every chapter, recorded step and changed-position demonstration", () => {
  const asked = new Set<string>();
  for (const chapter of chapters) {
    const game = new Chess(course.find((l) => l.id === chapter.id)!.fen);
    const moves = chapter.game.split(" ").filter(Boolean);
    expect(observations[chapter.id]?.length ?? 0).toEqual(Math.max(0, moves.length - 1));
    for (const san of moves) expect(game.move(san).san).toBe(san);
    const guide = guides.find((g) => g.id === chapter.id)!;
    for (const j of [0, 1]) {
      const path = walk(guide, j);
      for (const [index, step] of path.entries()) {
        const prompt = promptAtStep(guide.id, path, index);
        if (prompt) {
          asked.add(promptKey(prompt));
          expect(promptPosition(prompt).fen(), promptKey(prompt)).toBe(step.fen);
        }
        expect(step.steps.length).toBe(index ? 1 : 0);
        if (index) expect(step.steps[0]!.before).toBe(path[index - 1]!.fen);
      }
    }
    expect([...asked].filter(key => key.startsWith(chapter.id + "@")).length, chapter.id).toBeGreaterThanOrEqual(3);
    const change = transfer[chapter.id]!;
    const changed = twin(chapter.id, true);
    expect(changed.get(change.to)).toEqual(twin(chapter.id, false).get(change.from));
    const line = change.proof.split(" ");
    expect(line).toHaveLength(consequences[chapter.id]!.length);
    for (const san of line) expect(changed.move(san).san).toBe(san);
  }
  // Every guide question is bound to a legal position, is valid there and is reached on some route.
  expect(new Set(prompts.map(promptKey)).size).toBe(prompts.length);
  for (const p of prompts) {
    const b = promptPosition(p);
    expect(validate(b.fen(), p), promptKey(p)).toEqual([]);
    for (const san of (p.then ?? "").split(" ").filter(Boolean)) expect(b.move(san).san).toBe(san);
    expect(asked.has(promptKey(p)), promptKey(p)).toBe(true);
  }
});

it("proves the forced escapes and finishes on the decision board", () => {
  for (const [guide, at, only] of [
    ["back-rank", "Kxf3 Rf7 Ra1+", "Kh2"],
    ["block", "f7+", "Rxf7"],
    ["clearance", "Qh8+", "Kf7"],
  ] as const) {
    const board = new Chess(course.find(l => l.id === guide)!.fen);
    for (const san of at.split(" ")) board.move(san);
    expect(board.moves(), guide).toEqual([only]);
  }
  for (const p of prompts) {
    if (p.kind !== "move") continue;
    for (const answer of p.answers) {
      const board = promptPosition(p);
      board.move(answer);
      if (answer.endsWith("#")) expect(board.isCheckmate()).toBe(true);
      if (p.guide === "race" && answer === "Kxb8") expect(board.isInsufficientMaterial()).toBe(true);
    }
  }
});

it("asks guide questions by position, so editing beat boundaries cannot move them", () => {
  const rook = guides.find((g) => g.id === "rook-lift")!;
  const before = walk(rook, 0);
  const at = before.findIndex((s) => s.steps[0]?.san === "Rxh6");
  const question = promptAtStep("rook-lift", before, at)!.question;
  // Insert a commentary beat before the capture. Every later step index shifts, the questions do not.
  const [first, ...rest] = rook.routes[0]!.beats;
  const edited = {
    ...rook,
    routes: [{ ...rook.routes[0]!, beats: [first!, ["", "A pause", "Look first."] as Beat, ...rest] }, rook.routes[1]!],
  };
  const after = walk(edited, 0);
  const shifted = after.findIndex((s) => s.steps[0]?.san === "Rxh6");
  expect(shifted).toBe(at + 1);
  expect(promptAtStep("rook-lift", after, shifted)?.question).toBe(question);
  // A commentary step without a move shares its position's question, so count questions, not steps.
  const keys = (s: typeof before) =>
    new Set(s.map((_, i) => promptAtStep("rook-lift", s, i)).filter(Boolean).map((p) => promptKey(p!)));
  expect(keys(after)).toEqual(keys(before));
  // A shared position asks only on the route that continues with the bound line.
  expect(promptFor("entry", ["Kc6", "Ka5"], ["Kc5", "Ka4"])).toBeDefined();
  expect(promptFor("entry", ["Kc6", "Ka5"], ["Kc5", "h3"])).toBeUndefined();
  // The race question takes any of the three king moves that enter the square.
  const race = prompts.find((p) => p.guide === "race")!;
  expect(race.kind).toBe("move");
  if (race.kind === "move") expect(race.answers).toEqual(["Kf4", "Kf5", "Kf6"]);
});

it("changes the defensive job in each twin, including king captures and blocks", () => {
  for (const [id, setup, reply] of [
    ["rook-lift", "b3", "Kxh6"],
    ["push", "Rd4", "Kxh7"],
    ["back-rank", "Ra1", "Re1"],
    ["block", "Qh8", "Kxh8"],
  ] as const) {
    const allowed = (changed: boolean) => {
      const b = twin(id, changed);
      b.move(setup);
      return b.moves().includes(reply);
    };
    expect(allowed(false), id).toBe(false);
    expect(allowed(true), id).toBe(true);
  }
  const b = twin("pause", false);
  b.move("Bh2");
  b.move("b5");
  b.move("dxe5");
  expect(b.moves()).toEqual(expect.arrayContaining(["Nxe5", "fxe5", "Rxe5"]));
  expect(b.attackers("e5", "w")).toEqual(expect.arrayContaining(["f3", "h2"]));
  const ending = guides.find((g) => g.id === "race")!;
  expect(new Chess(walk(ending, 1).at(-1)!.fen).moves()).not.toContain("Kc7");
});

it("shows why pushing instead of matching the king leaves b3 available", () => {
  for (const san of ["Kc4", "h5"]) {
    const b = twin("entry", true);
    b.move(san);
    expect(b.moves().includes("Kb3")).toBe(san === "h5");
  }
});

import { foundations } from "../../src/web/coach/foundations.ts";
it("replays the London buildup and both simplified pawn endings", () => {
  for (const [id, examples] of Object.entries(foundations)) {
    for (const [i, example] of examples.entries()) {
      const b = new Chess(example.fen);
      for (const [moves] of example.steps.slice(1))
        for (const san of moves.split(" ")) expect(b.move(san).san).toBe(san);
      if (id === "entry") expect(b.history().at(-1)).toMatch(/=Q/);
      if (id === "rook-lift" && i === 1) expect(b.fen()).toBe(course.find((l) => l.id === id)!.fen);
    }
  }
});
it("follows the only block all the way to mate", () => {
  const b = twin("back-rank", true);
  const line = transfer["back-rank"]!.proof.split(" ");
  b.move(line[0]!);
  expect(b.moves()).toEqual(["Re1"]);
  for (const m of line.slice(1)) b.move(m);
  expect(b.isCheckmate()).toBe(true);
});
it("checks the alternative guard, skewer blocker and pawn blockade", () => {
  for (const changed of [false, true]) {
    const b = twin("tempo", changed);
    b.move("e4");
    b.move("Rxf4");
    expect(b.moves().includes("Rxf4")).toBe(changed);
    const c = twin("clearance", changed);
    expect(c.attackers("g4", "b")).toContain("c8");
    c.move("Qh8+");
    expect(c.moves()).toEqual(["Kf7"]);
    c.move("Kf7");
    expect(c.moves().includes("Qxd8")).toBe(!changed);
  }
  const p = new Chess(course.find((l) => l.id === "push")!.fen);
  p.move("exf6");
  p.move("Kh7");
  expect(p.moves()).not.toContain("h7+");
});
