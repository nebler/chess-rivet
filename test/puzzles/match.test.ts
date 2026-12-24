import { readFileSync } from "node:fs";
import { Chess } from "chess.js";
import { expect, it } from "vitest";
import { preparePuzzle } from "../../src/puzzles/catalog.ts";
import { buildDailySet, type OwnEntry } from "../../src/puzzles/daily.ts";
import { momentFocus, rankPuzzles, targetRating, type CatalogPuzzle } from "../../src/puzzles/match.ts";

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
  ], focus, new Map(), [], "2026-12-02");
  expect(ranked.map(({ puzzle }) => puzzle.id)).toEqual(["match", "unfamiliar", "attack"]);
  expect(momentFocus("thrown-win", {}, "Unknown")).toMatchObject({ themes: ["endgame"], phase: "endgame", side: "attack" });
});

it("adapts difficulty by theme and favors the matching endgame material", () => {
  const results = new Map([["rookEndgame", { attempts: 20, clean: 19 }], ["pawnEndgame", { attempts: 20, clean: 1 }]]);
  expect(targetRating("rookEndgame", results)).toBeGreaterThan(1150);
  expect(targetRating("pawnEndgame", results)).toBeLessThan(650);
  expect(targetRating("fork", results)).toBe(950);
  const focus = momentFocus("thrown-win", { motif: ["rookEndgame"], side: "attack", phase: "endgame" }, "");
  const rook = { ...fixture, id: "rook", rating: 1400, themes: ["endgame", "rookEndgame"] };
  const pawns = { ...fixture, id: "pawn", rating: 550, themes: ["endgame", "pawnEndgame"] };
  expect(rankPuzzles([pawns, rook], focus, results, [], "today")[0]?.puzzle.id).toBe("rook");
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
  const set = buildDailySet(catalog, own, [], new Map(), [], "2026-12-02", new Set(["lichess0"]), new Set());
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
  ], { themes: ["fork"], side: "attack", opening: "Italian Game" }, new Map(), [], "today");
  expect(ranked.map(({ puzzle }) => puzzle.id)).toEqual(["short", "long", "wrong-motif", "wrong-intent"]);
});

it("keeps all eight personal positions ahead of catalog filler and never drops the seventh", () => {
  const personal = Array.from({ length: 8 }, (_, i): OwnEntry => ({
    source: "own", momentId: String(i), revisionId: "v", fen: "board" + i,
    focus: momentFocus("missed-threat", {}, ""),
  }));
  const plan = (n: number) => buildDailySet([fixture], personal.slice(0,n), [], new Map(), [], "today", new Set(), new Set());
  expect(plan(8)).toEqual(personal);
  expect(plan(7).filter(item => item.source === "own")).toEqual(personal.slice(0, 7));
});
