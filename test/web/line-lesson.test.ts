import { Chess, type Move } from "chess.js";
import { expect, it } from "vitest";
import type { OpeningPosition, OpeningsReply } from "../../src/domain/opening.ts";
import { openingBook } from "../../src/domain/opening-book.ts";
import { mostPlayed } from "../../src/web/coach/openings-track.ts";
import { compareTry, expected, learnUrl, losesCastling, readLesson, reason, unsound } from "../../src/web/puzzles/line-lesson.ts";

const read = (query: string) => readLesson(new URLSearchParams(query));
const purpose = (move: Move) => reason(move).text;
const last = (...sans: string[]) => { const board = new Chess(); return sans.map(san => board.move(san)).at(-1)!; };

it("reads the longest line of every opening back from its own address, for both sides", () => {
  const longest = new Map<string, string[]>();
  for (const { family, moves } of openingBook().lines) if (moves.length > (longest.get(family)?.length ?? 0)) longest.set(family, moves);
  expect(longest.size).toBeGreaterThan(100);
  for (const moves of longest.values()) for (const color of ["white", "black"] as const) {
    const lesson = read(learnUrl(moves, color).split("?")[1]!);
    expect(lesson?.color).toBe(color);
    expect(lesson!.moves.map(move => move.lan)).toEqual(moves);
  }
});

it("refuses an address that is no line", () => {
  for (const query of ["", "learn=", "learn=e2e5", "learn=e4", "learn=e2e4.e2e4", "learn=e2e4&color=red", "learn=" + "g1f3.g8f6.f3g1.f6g8.".repeat(16) + "e2e4"]) {
    expect(read(query), query).toBeNull();
  }
  expect(read("learn=e2e4")?.color).toBe("white");
});

it("accepts a move that is as good, and says what another one costs, from the side of the player", () => {
  expect(compareTry(55, 53, "w")).toBe("equal");
  expect(compareTry(55, 60, "w")).toBe("equal");
  expect(compareTry(55, 48, "w")).toBe("worse");
  expect(compareTry(55, 40, "w")).toBe("mistake");
  // Black loses when White's chance grows.
  expect(compareTry(55, 60, "b")).toBe("worse");
  expect(compareTry(55, 40, "b")).toBe("equal");
  // Without a number nothing is claimed.
  expect(compareTry(55, null, "w")).toBe("unknown");
});

it("does not teach a move that loses the game, and does teach a gambit that keeps it open", () => {
  expect(unsound(53, 47, "w")).toBe(false);
  expect(unsound(65, 52, "w")).toBe(false);
  expect(unsound(53, 38, "w")).toBe(true);
  expect(unsound(90, 65, "w")).toBe(true);
  expect(unsound(47, 62, "b")).toBe(true);
  expect(unsound(47, null, "b")).toBe(false);
});

it("gives a reason only where the board has one", () => {
  expect(purpose(last("e4"))).toBe("A pawn in the middle takes space.");
  expect(purpose(last("e4", "e5", "Nf3"))).toBe("It attacks their pawn on e5.");
  expect(purpose(last("e4", "e5", "Nf3", "Nc6"))).toBe("It protects your pawn on e5.");
  expect(purpose(last("e4", "d5", "exd5"))).toBe("It takes their pawn.");
  expect(purpose(last("e4", "d5", "exd5", "Qxd5", "Nc3", "Qa5"))).toBe("Your queen was in danger. Now it is safe.");
  expect(purpose(last("e4", "e5", "Nf3", "Nc6", "Bc4", "Bc5", "O-O"))).toBe("Your king goes to safety, and the rook joins in.");
  expect(purpose(last("f3", "e5", "g4", "Qh4#"))).toBe("Checkmate.");
  expect(purpose(last("a3"))).toBe("");
  expect(losesCastling(last("e4", "e5", "Ke2"))).toBe(true);
  expect(losesCastling(last("e4", "e5", "Nf3", "Nc6", "Bc4", "Bc5", "O-O"))).toBe(false);
});

it("proves what a quiet move is for, from the board and the moves the line goes on with", () => {
  const why = (line: string, at: number) => { const board = new Chess(), moves = line.split(" ").map(san => board.move(san)); return reason(moves[at]!, moves[at - 1], moves.slice(at + 1)); };
  const caro = "e4 c6 d4 d5 e5 Bf5 Nf3 e6";
  expect(why(caro, 1)).toEqual({ text: "It guards d5, where your next pawn goes.", at: "d5" });
  expect(why(caro, 5)).toEqual({ text: "Your bishop comes out before your pawn on e6 shuts it in.", at: "e6" });
  // Without the moves that follow only the board speaks.
  expect(why("e4 c6", 1).text).toBe("It keeps their bishop off b5.");
  expect(why("e4 c5", 1).text).toBe("It guards d4, in the middle.");
  expect(why("e4 e5 Nf3 Nc6 Bc4", 4).text).toBe("Your bishop comes into the game and aims at f7. Only their king guards that pawn.");
  expect(why("d4 d5 c4", 2).text).toBe("It aims at their pawn on d5, and offers them a pawn.");
  expect(why("d4 d5 c4 e6 Nc3 Nf6 Bg5", 6).text).toBe("Your bishop comes into the game. It aims at their knight, with the queen behind it.");
  expect(why("e4 c6 d4 d5 Nc3 dxe4 Nxe4", 6).text).toBe("You take back.");
  expect(why("e4 e5 Nf3 Nc6 Bc4 Nf6 Ng5 d5 exd5 Nxd5 Nxf7", 10).text).toBe("You give your knight for this pawn.");
  expect(why("e4 g6 d4 Bg7", 1).text).toBe("It makes room for your bishop on g7.");
});

it("answers with what is expected near the player's level, or else with a good move", () => {
  const position = { human: [{ level: 800, moves: [{ uci: "a7a6" }] }, { level: 1600, moves: [{ uci: "e7e5" }] }], best: [{ uci: "c7c5" }] } as unknown as OpeningPosition;
  expect(expected(position, 900)).toBe("a7a6");
  expect(expected(position, 2300)).toBe("e7e5");
  expect(expected({ ...position, human: [] }, 900)).toBe("c7c5");
  expect(expected({ ...position, human: [], best: [] }, 900)).toBeNull();
});

it("lists what this player opens with, both colours first, and nothing without games", () => {
  const one = (name: string, color: string, games: number) => ({ name, color, games, moves: [{ san: "e4", uci: "e2e4" }] });
  const reply = { openings: [one("Scotch Game", "white", 9), one("Vienna Game", "white", 7), one("Caro-Kann Defense", "black", 3)] } as unknown as OpeningsReply;
  expect(mostPlayed(reply).map(played => played.name)).toEqual(["Scotch Game", "Caro-Kann Defense", "Vienna Game"]);
  expect(mostPlayed(reply, 1)[0]!.url).toBe("/drills?learn=e2e4&color=white");
  expect(mostPlayed(null)).toEqual([]);
  expect(mostPlayed({ pending: true, checked: 1, total: 2 })).toEqual([]);
});
