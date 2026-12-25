import { expect, it } from "vitest";
import { openingBook } from "../../src/domain/opening-book.ts";
import { ahead, branches, positionKeys, type FamilyBook } from "../../src/web/openings/book.ts";
import { missedOnly, risk, shareWords, standing } from "../../src/web/openings/words.ts";

const { families, grouped, lines } = openingBook();
const bookOf = (id: string): FamilyBook => {
  const family = families.get(id)!;
  return { family: { ...family, eval: null }, lines: grouped.get(family.name)!.map(({ name, moves }) => ({ name, moves, keys: positionKeys(moves), eval: null })) };
};
const at = (moves: string) => positionKeys(moves.split(" ")).at(-1)!;

it("reads the position after every line of the book as the book does", () => {
  for (const { moves, position } of lines) {
    const [board, turn] = position.split(" ");
    expect(positionKeys(moves).at(-1)).toBe(board!.replaceAll("/", "").replace(/\d/g, n => ".".repeat(Number(n))) + (turn === "w" ? 1 : 0));
  }
});

it("finds what is ahead by position, whatever the order of the moves", () => {
  const moves = "d2d4 e7e6 e2e4 d7d5 e4e5".split(" ");
  expect(ahead({ moves, keys: positionKeys(moves) }, at("e2e4 e7e6 d2d4"))).toEqual(["d7d5", "e4e5"]);
  expect(ahead({ moves, keys: positionKeys(moves) }, at("e2e4 c7c5"))).toBeNull();
  expect(ahead({ moves, keys: positionKeys(moves) }, "")).toEqual(moves);
});

it("lists variations once, and lines from another order of moves with their own moves", () => {
  const sicilian = branches(bookOf("sicilian-defense"), at("e2e4 c7c5"), "Sicilian Defense", true);
  const najdorf = sicilian.filter(b => b.label === "Najdorf Variation");
  expect(najdorf).toHaveLength(1);
  expect(najdorf[0]!.lines).toBeGreaterThan(10);
  const london = branches(bookOf("london-system"), positionKeys(families.get("london-system")!.moves).at(-1)!, "London System", true);
  expect(london.some(b => !b.rest)).toBe(true);
  // A position that only passes by shows what can still be reached, and nothing else.
  expect(branches(bookOf("sicilian-defense"), at("e2e4 c7c5 g1f3"), "Sicilian Defense", false).every(b => b.rest)).toBe(true);
});

it("calls a move a mistake only when whoever made it stands worse for it", () => {
  // 1.d4 e5 2.Nf3 lets the Englund off, and White is still fine. 2.Ke2 is not.
  expect([missedOnly(62, 50, "white"), missedOnly(53, 38, "white"), missedOnly(90, 60, "white"), missedOnly(45, 58, "black"), missedOnly(38, 50, "black")]).toEqual([true, false, false, false, true]);
});

it("says what an opening gives away", () => {
  expect([risk(39, "white"), risk(46, "white"), risk(62, "black"), risk(69, "black"), risk(55, "black"), risk(null, "white")]).toEqual(["risky", "loose", "risky", "bad", "sound", null]);
  expect([standing(52, "white"), standing(69, "black"), standing(90, "white")]).toEqual(["The game is about even.", "They are clearly better.", "You are winning."]);
  expect([shareWords(90), shareWords(50), shareWords(33), shareWords(4)]).toEqual(["nearly all", "half", "1 in 3", "1 in 25"]);
});
