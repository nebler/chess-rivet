import { readFileSync } from "node:fs";
import { Chess } from "chess.js";
import { expect, it } from "vitest";
import { preparePuzzle } from "../../src/puzzles/catalog.ts";
import { buildDailySet, type OwnEntry } from "../../src/puzzles/daily.ts";
import { forLevel, momentFocus, rankPuzzles, type CatalogPuzzle } from "../../src/puzzles/match.ts";

const easy = { rating: 950, level: 0 } as const, beginner = { points: 1130, level: 0 } as const;
const [fixture] = JSON.parse(readFileSync(new URL("./fixtures/catalog.json", import.meta.url), "utf8")) as [CatalogPuzzle];

it("plays the export's initial opponent move before the player's multi-move solution", () => {
  const puzzle = preparePuzzle(fixture);
  expect(puzzle.trigger.uci).toBe("b8c7");
  expect(new Chess(puzzle.fen).turn()).toBe("w");
  expect(puzzle.line.map((move) => move.uci)).toEqual(["e1a5", "b7b6", "f1d1"]);
});

it("uses typed motifs, prefers defense and familiar openings, and falls back for older games", () => {
  const focus = momentFocus("missed-threat", { motif: ["fork"], side: "defend", phase: "middlegame" }, "Italian Game");
  const basic = { ...fixture, themes: ["fork", "middlegame"], rating: 950 };
  const ranked = rankPuzzles([
    { ...basic, id: "attack", openings: ["Italian_Game"] },
    { ...basic, id: "unfamiliar", themes: [...basic.themes, "defensiveMove"] },
    { ...basic, id: "match", themes: [...basic.themes, "defensiveMove"], openings: ["Italian_Game_Classical_Variation"] },
  ], focus, easy, [], "2026-12-02");
  expect(ranked.map(({ puzzle }) => puzzle.id)).toEqual(["match", "unfamiliar", "attack"]);
  expect(momentFocus("thrown-win", {}, "Unknown")).toMatchObject({ themes: ["endgame"], phase: "endgame", side: "attack" });
});

it("favors the matching endgame material", () => {
  const focus = momentFocus("thrown-win", { motif: ["rookEndgame"], side: "attack", phase: "endgame" }, "");
  const rook = { ...fixture, id: "rook", rating: 1400, themes: ["endgame", "rookEndgame"] };
  const pawns = { ...fixture, id: "pawn", rating: 1400, themes: ["endgame", "pawnEndgame"] };
  expect(rankPuzzles([pawns, rook], focus, { rating: 1250, level: 0 }, [], "today")[0]?.puzzle.id).toBe("rook");
});

it("interleaves two own reviews with six unseen catalog positions", () => {
  const own: OwnEntry[] = ["own1", "own2"].map((id) => ({
    source: "own", momentId: id, revisionId: "rev", fen: new Chess().fen(),
    focus: momentFocus("blunder", { motif: ["discoveredAttack"] }, ""),
  }));
  const catalog = Array.from({ length: 10 }, (_, index) => ({
    ...fixture, id: "lichess" + index, fen: fixture.fen.replace("1k1r4", ["1k1r4", "1k1r2n1"][index % 2]!)
      .replace("8/KPP2PN1", ["8/KPP2PN1", "5N2/KPP2P2", "7N/KPP2P2", "4N3/KPP2P2", "N7/KPP2P2"][Math.floor(index / 2)]!),
  }));
  const set = buildDailySet(catalog, own, [], beginner, [], "2026-12-02", new Set(["lichess0"]), new Set());
  expect(set.map(({ source }) => source)).toEqual(["own", "lichess", "own", "lichess", "lichess", "lichess", "lichess", "lichess"]);
  expect(set).not.toContainEqual(expect.objectContaining({ puzzleId: "lichess0" }));
  expect(new Set(set.flatMap((item) => item.source === "lichess" ? [item.fen] : [])).size).toBe(6);
});

it("filters outside the 300-point band and chooses a short matching attack over a familiar opening", () => {
  const basic = { ...fixture, themes: ["fork"], rating: 950 };
  const ranked = rankPuzzles([
    { ...basic, id: "out", rating: 1251 },
    { ...basic, id: "wrong-intent", themes: ["fork", "defensiveMove"], moves: fixture.moves.slice(0, 2) },
    { ...basic, id: "long", openings: ["Italian_Game"] },
    { ...basic, id: "short", moves: fixture.moves.slice(0, 2) },
    { ...basic, id: "wrong-motif", themes: ["pin"], openings: ["Italian_Game"] },
  ], { themes: ["fork"], side: "attack", opening: "Italian Game" }, easy, [], "today");
  expect(ranked.map(({ puzzle }) => puzzle.id)).toEqual(["short", "long", "wrong-motif", "wrong-intent"]);
});

it("keeps all eight personal positions ahead of catalog filler and never drops the seventh", () => {
  const personal = Array.from({ length: 8 }, (_, i): OwnEntry => ({
    source: "own", momentId: String(i), revisionId: "v", fen: "board" + i,
    focus: momentFocus("missed-threat", {}, ""),
  }));
  const plan = (n: number) => buildDailySet([fixture], personal.slice(0,n), [], beginner, [], "today", new Set(), new Set());
  expect(plan(8)).toEqual(personal);
  expect(plan(7).filter(item => item.source === "own")).toEqual(personal.slice(0, 7));
});

it("gives a strong player longer lines and quieter moves, not harder ones", () => {
  const basic = { ...fixture, themes: ["fork"], rating: 1500 };
  const catalog = [
    { ...basic, id: "one-move", moves: fixture.moves.slice(0, 2) },
    { ...basic, id: "line", moves: fixture.moves },
    { ...basic, id: "quiet", moves: fixture.moves, rating: 1600, themes: ["fork", "quietMove"] },
  ];
  const first = (level: 0 | 2, quiet = false) =>
    rankPuzzles(catalog, { themes: ["fork"], side: "attack" }, { rating: 1500, level, quiet }, [], "today")[0]?.puzzle.id;
  expect(first(0)).toBe("one-move");
  expect(first(2)).toBe("line");
  expect(first(2, true)).toBe("quiet");
  expect(forLevel({ themes: ["hangingPiece", "mateIn1", "pin"], side: null }, 2).themes).toEqual(["pin"]);
  expect(forLevel({ themes: ["hangingPiece"], side: null }, 1).themes).toEqual(["hangingPiece"]);
});

it("picks puzzles near the skill and lets them get harder over the day", () => {
  const squares = ["1n6", "2n5", "3n4", "4n3", "5n2", "6n1", "7n"];
  const catalog = Array.from({ length: 49 }, (_, i) => ({ ...fixture, id: "p" + i, rating: 800 + i * 25, themes: ["pin"],
    fen: fixture.fen.replace("8/KPP2PN1", squares[i % 7]!.replace("n", "N") + "/KPP2PN1").replace("1k1r4", ["1k1r4", "1k1r3n", "1k1r2n1", "1k1r1n2", "1k1rn3", "1k1r2b1", "1k1r3b"][Math.floor(i / 7)]!) }));
  const day = (points: number) => buildDailySet(catalog, [], [{ themes: ["pin"], side: null }], { points, level: 0 }, [], "today", new Set(), new Set())
    .flatMap(item => item.source === "lichess" ? [item.rating!] : []);
  for (const points of [1200, 1500, 1900]) {
    const ratings = day(points);
    expect(ratings).toHaveLength(6);
    expect(ratings).toEqual([...ratings].sort((a, b) => a - b));
    expect(Math.abs(ratings.reduce((a, b) => a + b) / 6 - (points - 180))).toBeLessThan(60);
  }
});
