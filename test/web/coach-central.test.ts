import { it, expect } from "vitest";
import { Chess } from "chess.js";
import { scan } from "../../src/web/coach/scan.ts";
import { exchange, replies, strikes } from "../../src/web/coach/central.ts";
import { branchLine, judge, validate } from "../../src/web/coach/decision.ts";
import type { DrillStep, Occurrence } from "../../src/web/coach/insight.ts";

const game = {
  gameId: "london",
  color: "white",
  result: "win",
  timeClass: "blitz",
  opponent: "Example",
  rated: true,
  pgnHash: "c".repeat(64),
} as const;
const central = (pgn: string) =>
  scan({ ...game, pgn }).insights.find((i) => i.concept === "central-break") as Occurrence | undefined;

function walk(item: Occurrence, node: DrillStep, seen: DrillStep[] = []) {
  seen.push(node);
  for (const n of Object.values(node.next ?? {})) walk(item, n, seen);
  return seen;
}
const at = (item: Occurrence, node: DrillStep) => {
  const pos = new Chess(item.fen);
  for (const san of node.setup) pos.move(san);
  return pos;
};

it("finds the strike after a London wing push and accepts every sound reply", () => {
  const item = central("1. d4 d5 2. Bf4 Nc6 3. e3 f6 4. g4 *")!;
  expect(item).toMatchObject({ ply: 6, played: "g4", outcome: "example", recorded: 1 });
  const black = item.drill!;
  expect(black.decision).toMatchObject({ kind: "move", answers: ["e5"] });
  expect(black.source).toBe("game");
  // The strike was not played, so the White half is illustrative, not from the game.
  const white = black.next!["e5"]!;
  expect(white.source).toBe("possible");
  expect(white.decision.kind === "move" && [...white.decision.answers].sort()).toEqual(["Bg3", "dxe5"]);
  const pos = at(item, white);
  for (const san of ["Bg3", "dxe5"]) {
    const m = new Chess(pos.fen()).move(san);
    expect(judge(pos.fen(), white.decision, { kind: "move", from: m.from, to: m.to })?.correct).toBe(true);
  }
  // A wrong reply names the problem without giving away Black's capture, and offers it as a line.
  const wrong = new Chess(pos.fen()).move("a3");
  const v = judge(pos.fen(), white.decision, { kind: "move", from: wrong.from, to: wrong.to })!;
  expect(v.correct).toBe(false);
  expect(v.note).toBe("a3 leaves the bishop on f4 where the pawn can still take it.");
  const br = white.decision.branches!["a3"]!;
  expect(br.answers).toEqual(["exf4"]);
  const line = new Chess(pos.fen());
  for (const san of branchLine(br)) line.move(san);
  expect(line.get("f4")).toMatchObject({ type: "p", color: "b" });
});

it("labels the recorded moves as the game and the rest as possible", () => {
  const item = central("1. d4 d5 2. Bf4 Nc6 3. e3 f6 4. g4 e5 5. Bg3 *")!;
  expect(item.recorded).toBe(3);
  expect(item.drill!.next!["e5"]!.source).toBe("game");
  expect(item.steps[1]!.text).toMatch(/^In your game Black answered e5/);
  expect(item.drill!.next!["e5"]!.explain["Bg3"]!.text).toMatch(/You played it in the game\./);
  const other = central("1. d4 d5 2. Bf4 Nc6 3. e3 f6 4. g4 e5 5. a3 *")!;
  // a3 fails the count, so the shown reply is a possible one and the game move stays the alternative.
  expect(other.recorded).toBe(2);
  expect(other.alternative).toBe("a3");
  expect(other.steps[2]!.text).toMatch(/^Possible reply: dxe5\./);
  expect(other.drill!.next!["e5"]!.explain["Bg3"]!.text).toMatch(/In the game you played a3\./);
});

it("draws the pawn's attack and the guard links, including a knight guard", () => {
  const item = central("1. d4 d5 2. Bf4 Nc6 3. e3 f6 4. Ne2 a6 5. h3 a5 6. g4 *")!;
  const hit = item.drill!.explain["e5"]!;
  expect(hit.marks).toContain("!e5f4");
  // Guard links come from the board: the e3 pawn and the knight on e2 both guard f4.
  expect(hit.marks).toEqual(expect.arrayContaining(["e3f4", "e2f4"]));
  expect(hit.text).toMatch(/guarded, but worth more than a pawn/);
  const pos = at(item, item.drill!);
  pos.move("e5");
  expect(pos.get("e2")).toMatchObject({ type: "n", color: "w" });
  // Every mark is the answer's own move or starts on a piece in the position it is drawn on.
  for (const node of walk(item, item.drill!))
    for (const [key, e] of Object.entries(node.explain)) {
      const shown = at(item, node);
      const m = shown.move(key);
      for (const mark of e.marks)
        if (mark !== m.from + m.to)
          expect(shown.get(mark.replace("!", "").slice(0, 2) as never)).toBeTruthy();
    }
});

it("keeps every generated decision valid, legal and free of unsupported verdicts", () => {
  const pgns = [
    "1. d4 d5 2. Bf4 Nc6 3. e3 f6 4. g4 *",
    "1. d4 Nf6 2. Bf4 d6 3. Nc3 Nbd7 4. e3 g6 5. h4 *",
    "1. d4 d5 2. Bf4 Nc6 3. e3 f6 4. g4 e5 5. dxe5 *",
  ];
  for (const pgn of pgns) {
    const item = central(pgn)!;
    const line = new Chess(item.fen);
    for (const s of item.steps) line.move(s.san);
    for (const node of walk(item, item.drill!)) {
      expect(validate(at(item, node).fen(), node.decision)).toEqual([]);
      if (node.decision.kind === "move")
        for (const a of node.decision.answers) expect(node.explain[a.replace(/[+#]+$/, "")]).toBeTruthy();
      const words = JSON.stringify(node);
      expect(words).not.toMatch(/\b(best|blunder|mistake|error)\b/i);
    }
  }
});

it("skips strikes that only hit pawns or simply lose the pushed pawn, and other people's pushes", () => {
  // e5 would hit the bishop, but d4 and the bishop both take it for free.
  expect(central("1. d4 d5 2. Bf4 Nf6 3. e3 e6 4. g4 *")).toBeUndefined();
  expect(central("1. e4 d5 2. exd5 Qxd5 3. g4 *")).toBeUndefined();
  // Black's own games are scanned the same way with colours mirrored, but here White pushed.
  expect(
    scan({ ...game, color: "black", pgn: "1. d4 d5 2. Bf4 Nc6 3. e3 f6 4. g4 *" }).insights.some(
      (i) => i.concept === "central-break",
    ),
  ).toBe(false);
});

it("finds it in any opening, not only in the London, and for Black", () => {
  const black = scan({ ...game, color: "black", pgn: "1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. c3 g5 *" }).insights.find((i) => i.concept === "central-break");
  expect(black?.drill?.decision).toMatchObject({ kind: "move", answers: ["d4"] });
});

it("counts exchanges and replies on the board, not by template", () => {
  const b = new Chess("4k3/8/8/3p4/4P3/8/8/4K3 w - - 0 1");
  expect(exchange(b, "d5")).toBe(1);
  const guarded = new Chess("4k3/8/2p5/3p4/4P3/8/8/4K3 w - - 0 1");
  expect(exchange(guarded, "d5")).toBe(0);
  const pos = new Chess("r1bqkbnr/ppp1p1pp/2n2p2/3p4/3P1BP1/4P3/PPP2P1P/RN1QKBNR b KQkq - 0 4");
  expect(strikes(pos).map((s) => s.move.san)).toEqual(["e5"]);
  pos.move("e5");
  const sound = replies(pos)
    .filter((r) => r.sound)
    .map((r) => r.move.san);
  expect(sound.sort()).toEqual(["Bg3", "dxe5"]);
});

it("does not point a pawn at a bishop's discovered target", () => {
  const item = central("1.d4 d5 2.Bf4 Nc6 3.e3 f6 4.Na3 a6 5.b3 a5 6.g4 *")!;
  expect(item).toBeUndefined();
});

it("accepts equally profitable attackers and counts only the exchange swing", () => {
  const item = central("1.d4 d5 2.Bf4 Nc6 3.e3 f6 4.g4 e5 5.Bh6 *")!;
  const branch = item.drill!.next!.e5!.decision.branches!.Bh6!;
  expect(branch.answers).toEqual(expect.arrayContaining(["gxh6", "Nxh6"]));
  const ahead = central("1.d4 d5 2.Bf4 Nc6 3.e3 f6 4.Bxc7 Qd7 5.Bf4 Qd8 6.g4 e5 7.a3 *")!;
  expect(ahead.drill!.next!.e5!.decision.branches!.a3!.explain).toContain("gains 2 points");
  expect(item.drill!.next!.e5!.explain.dxe5!.marks).toContain("!c6e5");
});

it("distinguishes existing pressure and teaches the second pawn attack", () => {
  const item = central("1.d4 d5 2.Bf4 Nc6 3.e3 f6 4.g4 e5 5.dxe5 *")!;
  expect(item.why).toContain("already there before g4");
  const again = item.drill!.next!.e5!.next!.dxe5!;
  expect(again.source).toBe("game");
  expect(again.decision).toMatchObject({ answers: ["fxe5"] });
  expect(again.explain.fxe5!.marks).toContain("!e5f4");
  expect(validate(at(item, again).fen(), again.decision)).toEqual([]);
});
