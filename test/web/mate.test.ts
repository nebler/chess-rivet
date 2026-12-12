import { Chess } from "chess.js";
import { expect, it } from "vitest";
import { mateDiagram, stalemateDiagram } from "../../src/web/puzzles/mate.ts";

it("marks only the king's actual back-rank blockers for either colour", () => {
  for (const [fen, move, marked] of [
    ["6k1/5ppp/8/8/8/8/8/Rn4K1 w - - 0 1","Ra8#",["f7","g7","h7"]],
    ["2r3k1/8/8/8/8/8/5PPP/6K1 b - - 0 1","Rc1#",["f2","g2","h2"]],
  ] as const) {
    const board = new Chess(fen);
    expect(mateDiagram(board)).toBeNull();
    board.move(move);
    expect(mateDiagram(board)?.marked).toEqual(marked);
    expect(mateDiagram(board)?.coveredRank).toEqual(move === "Ra8#" ? ["f8", "h8"] : ["f1", "h1"]);
    expect(mateDiagram(board)?.text).toContain("Back-rank mate");
  }
});

it("distinguishes a stalemate from a queen supported by her king", () => {
  const board = new Chess("7k/5Q2/6K1/8/8/8/8/8 w - - 0 1");
  board.move("Qe6");
  expect(mateDiagram(board)).toBeNull();
  board.undo();
  board.move("Qe8");
  expect(mateDiagram(board)).toMatchObject({ king:"h8", checkers:["e8"], backRank:false, coveredRank:[], marked:["g7","h7"] });
});

it("shows guards only for escape squares they actually attack", () => {
  const board = new Chess("7k/5Q2/6K1/8/8/8/8/8 w - - 0 1");
  board.move("Qe6");
  const diagram = stalemateDiagram(board)!;
  expect(diagram.rays.map(r => r.to).sort()).toEqual(["g7", "g8", "h7"]);
  for (const ray of diagram.rays) expect(board.attackers(ray.to, "w")).toContain(ray.from);
  board.undo();
  board.move("Qe8");
  expect(stalemateDiagram(board)).toBeNull();
  expect(mateDiagram(board)?.text).toContain("rank 8");
});
