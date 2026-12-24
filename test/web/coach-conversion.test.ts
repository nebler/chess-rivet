import { describe, it, expect } from "vitest";
import { Chess } from "chess.js";
import {
  answers,
  box,
  coachMove,
  defend,
  grade,
  judgeAim,
  kqk,
  kqkTable,
  mateIn,
  playable,
  starts,
  stops,
  traps,
} from "../../src/web/coach/conversion.ts";
import { stalemateCheck } from "../../src/web/coach/endgame-plans.ts";
import { judge, validate } from "../../src/web/coach/decision.ts";

const bare = (s: string) => s.replace(/[+#]+$/, "");
/** Legal for play: chess.js loads it and the side not to move is not in check. */
function legal(fen: string) {
  const b = new Chess(fen);
  const parts = fen.split(" ");
  parts[1] = parts[1] === "w" ? "b" : "w";
  expect(new Chess(parts.join(" ")).isCheck(), fen + ": side not to move is in check").toBe(false);
  return b;
}
function random(seed: number) {
  return () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
}

describe("the king and queen table", () => {
  it("agrees with chess.js on mate, stalemate and mate in one", () => {
    const t = kqkTable();
    expect(t.white.reduce((a, b) => Math.max(a, b), 0)).toBe(10); // The longest KQK win is a mate in ten.
    const r = random(7);
    const sq = () => "abcdefgh"[Math.floor(r() * 8)]! + (1 + Math.floor(r() * 8));
    let checked = 0;
    while (checked < 1500) {
      const [wk, wq, bk] = [sq(), sq(), sq()];
      const b = new Chess();
      b.clear();
      try {
        b.put({ type: "k", color: "w" }, wk as never);
        b.put({ type: "q", color: "w" }, wq as never);
        b.put({ type: "k", color: "b" }, bk as never);
      } catch {
        continue;
      }
      if (new Set([wk, wq, bk]).size < 3) continue;
      const turn = r() < 0.5 ? "w" : "b";
      const fen = b.fen().replace(" w ", " " + turn + " ");
      const g = new Chess(fen);
      const other = new Chess(fen.replace(" " + turn + " ", " " + (turn === "w" ? "b" : "w") + " "));
      if (other.isCheck()) continue;
      if (Math.max(Math.abs(wk.charCodeAt(0) - bk.charCodeAt(0)), Math.abs(+wk[1]! - +bk[1]!)) <= 1) continue;
      checked++;
      const v = mateIn(fen);
      if (turn === "b") {
        if (g.isCheckmate()) expect(v).toBe(0);
        if (g.isStalemate()) expect(v).toBeNull();
        // A lone king that can take an unguarded queen draws.
        if (g.moves({ verbose: true }).some((m) => m.captured)) expect(v).toBeNull();
      } else {
        expect(v === 1).toBe(g.moves().some((m) => m.endsWith("#")));
        expect(v).not.toBeNull();
      }
    }
  });
  it("is the same for the side with the queen as Black", () => {
    expect(mateIn("4k2q/8/8/8/8/8/8/K7 b - - 0 1")).toBe(mateIn("k7/8/8/8/8/8/8/4K2Q w - - 0 1"));
    expect(kqk("4k2q/8/8/8/8/8/8/K7 b - - 0 1")!.strong).toBe("b");
    expect(kqk("4k3/8/8/8/8/8/8/K2R4 w - - 0 1")).toBeNull();
  });
  it("mates in exactly the table's count with the fastest moves against the defence", () => {
    for (const fen of starts) {
      legal(fen);
      const n = mateIn(fen)!;
      expect(n).toBeGreaterThanOrEqual(8);
      let pos = fen;
      for (let i = 1; i <= n; i++) {
        const g = grade(pos).find((x) => x.grade === "best" || x.grade === "mate")!;
        if (i === n) {
          expect(g.grade).toBe("mate");
          break;
        }
        expect(g.mateIn).toBe(n - i);
        pos = defend(g.move.after)!.after;
        expect(mateIn(pos)).toBe(n - i);
      }
    }
  });
  it("can follow the suggested moves to mate from every practice start and as Black", () => {
    for (const start of [...starts, "4k2q/8/8/8/8/8/8/K7 b - - 0 1"]) {
      let fen = start;
      for (let remaining = mateIn(start)!; remaining > 0; remaining--) {
        const g = coachMove(fen);
        expect(g.mateIn).toBe(remaining - 1);
        if (remaining === 1) expect(new Chess(g.move.after).isCheckmate()).toBe(true);
        else fen = defend(g.move.after)!.after;
      }
    }
  });

  it("grades the traps", () => {
    const g = new Map(grade("7k/4Q3/5K2/8/8/8/8/8 w - - 0 1").map((x) => [bare(x.move.san), x]));
    expect(g.get("Qf7")!.grade).toBe("stalemate");
    expect(g.get("Qh7")!.grade).toBe("hangs");
    expect(g.get("Qg7")!.grade).toBe("mate");
    expect(g.get("Qe8")!.grade).toBe("winning");
    expect(traps("7k/4Q3/5K2/8/8/8/8/8 w - - 0 1")).toContain("f7");
  });
});

describe("the path", () => {
  // Every round of every stop: legal, at least one right answer and one tempting wrong one, every
  // wrong answer explained, and a right answer after every defence reply to every right answer.
  function walk(fen: string, s: (typeof stops)[number], round: number, seen = new Set<string>()) {
    if (seen.has(fen)) return;
    seen.add(fen);
    legal(fen);
    expect(playable(fen)).toBe(true);
    const all = grade(fen);
    const right = answers(fen, s.aim);
    expect(right.length, s.id + " round " + round + " " + fen).toBeGreaterThan(0);
    expect(right.length).toBeLessThan(all.length);
    const decision = { kind: "move" as const, question: s.question, cue: s.cue, answers: right.map((g) => g.move.san) };
    expect(validate(fen, decision)).toEqual([]);
    for (const g of all) {
      const v = judgeAim(fen, s.aim, g, all);
      expect(v.text.length).toBeGreaterThan(10);
      expect(judge(fen, decision, { kind: "move", from: g.move.from, to: g.move.to })!.correct).toBe(v.ok);
      // Never a right answer that draws or loses the queen.
      if (v.ok) expect(["best", "winning", "mate"]).toContain(g.grade);
    }
    if (round + 1 >= s.rounds) return;
    for (const g of right) {
      if (g.grade === "mate") continue;
      const reply = defend(g.move.after)!;
      walk(reply.after, s, round + 1, seen);
    }
  }
  for (const s of stops) it(s.id + " is fair in every round", () => walk(s.fen, s, 0));

  it("teaches each idea where it belongs", () => {
    const [shrink, spare, king, mate] = stops.map((s) => s.fen) as [string, string, string, string];
    // Shrink: the knight's jump from the king is the tightest box; a king move is not the lesson.
    const tight = answers(shrink, "shrink").map((g) => g.move.san);
    expect(tight).toContain("Qd3");
    expect(tight.every((san) => san.startsWith("Q"))).toBe(true);
    expect(box(shrink).length).toBeGreaterThan(30);
    // Spare: the same knight's jump in the corner is stalemate.
    expect(traps(spare)).toContain("f7");
    expect(answers(spare, "spare").map((g) => g.move.san)).not.toContain("Qf7");
    // King: only king steps toward theirs; a quiet queen move is explained, not accepted.
    expect(answers(king, "king").every((g) => g.move.piece === "k")).toBe(true);
    const all = grade(king);
    const queen = all.find((g) => g.move.san === "Qf6")!;
    expect(judgeAim(king, "king", queen, all).text).toMatch(/cannot mate alone/);
    // Mate: only mate counts, with stalemate on the board.
    expect(answers(mate, "mate").map((g) => g.move.san)).toEqual(["Qg7#"]);
    expect(judgeAim(mate, "mate", grade(mate).find((g) => g.move.san === "Qf7")!).text).toMatch(/stalemate/);
  });
});

describe("the stalemate drill", () => {
  function game(fen: string, sans: string) {
    const b = new Chess(fen);
    for (const san of sans.split(" ")) b.move(san);
    return b.history({ verbose: true });
  }
  it("accepts only mate when mate is on the board", () => {
    const fen = "7k/5Q2/5K2/8/8/8/8/8 w - - 0 1";
    const i = stalemateCheck(game(fen, "Qg6"), "w")!;
    const d = i.drill!.decision;
    expect(d.kind === "move" && d.answers).toEqual(["Qg7#"]);
    const qe8 = judge(fen, d, { kind: "move", from: "f7", to: "e8" })!;
    expect(qe8.correct).toBe(false);
    expect(qe8.note).toMatch(/checkmate on the board/);
    expect(d.question).toMatch(/Finish the game/);
  });
  it("names how fast a king and queen move wins", () => {
    const fen = "7k/5Q2/4K3/8/8/8/8/8 w - - 0 1";
    const i = stalemateCheck(game(fen, "Kf6"), "w")!;
    expect(i.drill!.explain["Qe7"]!.text).toMatch(/mate in \d+, the fastest/);
    expect(i.drill!.explain["Qe8"]!.text).toMatch(/still wins, but slower/);
    // The walkthrough's example is a fastest win.
    expect(i.steps[0]!.text).toMatch(/the fastest/);
  });
});
