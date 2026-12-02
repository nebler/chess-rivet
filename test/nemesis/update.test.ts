import { describe, expect, it } from "vitest";
import type { MomentSummary } from "../../src/domain/types.ts";
import {
  type CurrentNemesisFiles,
  type NemesisOpenings,
  type NemesisStyle,
  type NemesisWeaknesses,
  computeNemesisUpdate,
} from "../../src/actors/nemesis/update.ts";

const EMPTY_FILES: CurrentNemesisFiles = {
  "weaknesses.json": null,
  "openings.json": null,
  "style.json": null,
  "README.md": null,
};

function makeMoment(overrides: Partial<MomentSummary> = {}): MomentSummary {
  return {
    momentId: overrides.momentId ?? "m-1",
    gameId: overrides.gameId ?? "game-1",
    ply: overrides.ply ?? 15,
    moveNumber: overrides.moveNumber ?? 8,
    kind: overrides.kind ?? "missed-threat",
    tags: overrides.tags ?? [overrides.kind ?? "missed-threat"],
    patternKey: overrides.patternKey ?? "knight-fork",
    beforeWin: overrides.beforeWin ?? 65,
    afterWin: overrides.afterWin ?? 25,
    drop: overrides.drop ?? 40,
    fen:
      overrides.fen ??
      "r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4",
    playedUci: overrides.playedUci ?? "d2d3",
    playedSan: overrides.playedSan ?? "d3",
    bestUci: overrides.bestUci ?? "b1c3",
    bestSan: overrides.bestSan ?? "Nc3",
    opening: overrides.opening ?? "Italian Game",
    color: overrides.color ?? "white",
    result: overrides.result ?? "loss",
    playedAt: overrides.playedAt ?? 1_700_000_000,
    opponent: overrides.opponent ?? "rival",
    ...overrides,
  };
}

describe("computeNemesisUpdate", () => {
  it("records counts per kind on first game without changing style.json (pattern seen in only 1 game)", () => {
    const res = computeNemesisUpdate({
      playerId: "alice",
      gameId: "game-1",
      profileVersion: "v1",
      momentSummaries: [
        makeMoment({ momentId: "m-1", gameId: "game-1", kind: "missed-threat", patternKey: "knight-fork" }),
        makeMoment({ momentId: "m-2", gameId: "game-1", ply: 21, kind: "missed-threat", patternKey: "knight-fork" }),
      ],
      current: EMPTY_FILES,
    });

    const weaknesses = JSON.parse(res.files["weaknesses.json"]) as NemesisWeaknesses;
    const openings = JSON.parse(res.files["openings.json"]) as NemesisOpenings;
    const style = JSON.parse(res.files["style.json"]) as NemesisStyle;

    expect(weaknesses.gamesAnalyzed).toBe(1);
    expect(weaknesses.countsByKind["missed-threat"]).toBe(2);
    expect(weaknesses.patterns["knight-fork"]?.count).toBe(2);
    expect(weaknesses.patterns["knight-fork"]?.gameCount).toBe(1);

    expect(openings.white["Italian Game"]?.games).toBe(1);
    expect(openings.white["Italian Game"]?.losses).toBe(1);
    expect(openings.white["Italian Game"]?.moments).toBe(2);

    // Two occurrences in the same game still count as 1 game -> style must not change.
    expect(res.styleChanged).toBe(false);
    expect(res.promotedPatterns).toEqual([]);
    expect(style.generation).toBe(0);
    expect(style.targetPatterns).toEqual([]);
    expect(res.message).toContain("observed once: knight fork");
  });

  it("leaves style.json byte-identical when a second game has only a new unseen pattern, then updates style once a pattern appears in >=2 games", () => {
    const first = computeNemesisUpdate({
      playerId: "alice",
      gameId: "game-1",
      profileVersion: "v1",
      momentSummaries: [
        makeMoment({ gameId: "game-1", kind: "missed-threat", patternKey: "knight-fork" }),
      ],
      current: EMPTY_FILES,
    });

    const second = computeNemesisUpdate({
      playerId: "alice",
      gameId: "game-2",
      profileVersion: "v1",
      momentSummaries: [
        makeMoment({
          momentId: "m-2",
          gameId: "game-2",
          kind: "thrown-win",
          patternKey: "rook-endgame",
          opening: "Sicilian Defense",
          color: "black",
          result: "draw",
        }),
      ],
      current: first.files,
    });

    expect(second.styleChanged).toBe(false);
    expect(second.files["style.json"]).toBe(first.files["style.json"]);
    expect(second.weaknesses.countsByKind).toEqual({
      "missed-threat": 1,
      "thrown-win": 1,
    });

    const third = computeNemesisUpdate({
      playerId: "alice",
      gameId: "game-3",
      profileVersion: "v1",
      momentSummaries: [
        makeMoment({
          momentId: "m-3",
          gameId: "game-3",
          kind: "missed-threat",
          patternKey: "knight-fork",
        }),
      ],
      current: second.files,
    });

    expect(third.styleChanged).toBe(true);
    expect(third.promotedPatterns).toEqual(["fork"]);
    expect(third.files["style.json"]).not.toBe(second.files["style.json"]);
    expect(third.style.generation).toBe(1);
    expect(third.style.targetPatterns).toHaveLength(1);
    expect(third.style.targetPatterns[0]?.patternKey).toBe("fork");
    expect(third.style.targetPatterns[0]?.gamesSeen).toBe(2);
    expect(third.message).toContain("style updated for fork");
    expect(third.files["README.md"]).toContain("knight fork");
  });

  it("handles a clean game with zero moments", () => {
    const res = computeNemesisUpdate({
      playerId: "alice",
      gameId: "game-clean",
      profileVersion: "v1",
      momentSummaries: [],
      gameMeta: {
        opening: "Queen's Gambit",
        color: "white",
        result: "win",
        playedAt: 1_700_001_000,
        opponent: "bob",
      },
      current: EMPTY_FILES,
    });

    expect(res.weaknesses.gamesAnalyzed).toBe(1);
    expect(res.openings.white["Queen's Gambit"]?.wins).toBe(1);
    expect(res.styleChanged).toBe(false);
    expect(res.message).toContain("clean game (0 moments)");
  });
  it("keeps all four files byte-identical when retrying old clean and reviewed games", () => {
    const base = { playerId: "alice", profileVersion: "v1" };
    const clean = {
      ...base, gameId: "clean", momentSummaries: [],
      gameMeta: { opening: "Italian Game", color: "white", result: "win" } as const,
    };
    const reviewed = {
      ...base, gameId: "reviewed",
      momentSummaries: [makeMoment({ gameId: "reviewed", patternKey: "missed-threat:fork" })],
    };
    const first = computeNemesisUpdate({ ...clean, current: EMPTY_FILES });
    const second = computeNemesisUpdate({ ...reviewed, current: first.files });
    const third = computeNemesisUpdate({ ...clean, gameId: "later", current: second.files });

    for (const game of [clean, reviewed]) {
      const retried = computeNemesisUpdate({ ...game, profileVersion: "v2", current: third.files });
      expect(retried.files).toEqual(third.files);
      expect(retried.styleChanged).toBe(false);
      expect(retried.weaknesses.gamesAnalyzed).toBe(3);
      expect(retried.openings.white["Italian Game"]?.games).toBe(3);
    }
    expect(second.message).toContain("game reviewed (v1) vs rival");
    expect(second.message).toContain("observed once: missed fork threat");
    expect(second.message).toContain("Move 8: d3");
    expect(second.message).toContain("Nc3");
  });

});

it("weights newer distinct games while keeping all motif counts", () => {
  let current = EMPTY_FILES;
  const apply = (index: number, kind: MomentSummary["kind"], patternKey: string, count = 1) => {
    const gameId = `game-${index}`;
    const result = computeNemesisUpdate({ playerId: "alice", gameId, profileVersion: "v1", current,
      momentSummaries: Array.from({ length: count }, (_, ply) => makeMoment({ gameId, playedAt: index, kind, patternKey, ply })),
    });
    current = result.files;
    return result;
  };
  apply(1, "thrown-win", "rook-endgame", 3);
  apply(2, "thrown-win", "rook-endgame", 3);
  apply(10, "missed-threat", "knight-fork");
  const latest = apply(11, "missed-threat", "knight-fork");
  expect(latest.style.targetPatterns).toMatchObject([
    { kind: "missed-threat", patternKey: "fork", weight: 0.548, gamesSeen: 2 },
    { kind: "thrown-win", patternKey: "rookEndgame", weight: 0.452, gamesSeen: 2, occurrences: 6 },
  ]);
  expect(latest.weaknesses.patterns["rook-endgame"]).toMatchObject({ gameCount: 2, count: 6 });
  for (let index = 12; index < 23; index++) apply(index, "missed-threat", "knight-fork");
  const aged = apply(23, "missed-threat", "knight-fork");
  expect(aged.style.targetPatterns).toEqual([
    expect.objectContaining({ kind: "missed-threat", weight: 1 }),
  ]);
  expect(aged.weaknesses.patterns["rook-endgame"]?.count).toBe(6);
});

it("publishes only scored behaviors from motifs, early losses and clock insights", () => {
  let current = EMPTY_FILES;
  for (const i of [1, 2]) {
    const gameId = `lesson-${i}`;
    const update = computeNemesisUpdate({
      playerId: "alice", gameId, profileVersion: "v1", current,
      momentSummaries: [
        makeMoment({ gameId, kind: "blunder", patternKey: "blunder:unrecognized" }),
        makeMoment({ gameId, ply: 17, patternKey: "missed-threat:fork", motif: ["fork"], side: "defend" }),
        makeMoment({ gameId, ply: 19, patternKey: "blunder:hangingPiece", motif: ["hangingPiece"], side: "attack" }),
      ],
      gameMeta: {
        pgn: "1. e4 e5 2. Nf3 Nc6 0-1",
        insights: [{ kind: "time-pressure", explanation: "Lost a piece with ten seconds left." }],
      },
    });
    current = update.files;
    if (i === 1) expect(update.styleChanged).toBe(false);
    else {
      expect(update.style.targetPatterns.map(({ exploit }) => exploit).sort())
        .toEqual(["blunder", "fork", "missed-capture", "time-pressure"]);
      expect(update.style.openingTargets).toMatchObject([{
        color: "white", name: "Italian Game", moves: ["e2e4", "e7e5", "g1f3", "b8c6"], gamesSeen: 2,
      }]);
      expect(update.files["README.md"]).toContain("How your nemesis will try to beat you");
      expect(update.files["README.md"]).toContain("Give forcing checks and create multiple capture threats");
      expect(update.files["README.md"]).toContain("Fork your king or pieces");
    }
  }
});

it("keeps a bounded profile with external receipts and counts each pattern's distinct games", () => {
  let current = EMPTY_FILES;
  let latest: ReturnType<typeof computeNemesisUpdate> | undefined;
  for (let i = 0; i < 1_000; i++) {
    const gameId = `chesscom:live/${(188_530_019_818 + i).toString()}`;
    latest = computeNemesisUpdate({
      playerId: "alice", gameId, profileVersion: "v1", current, durableGameReceipts: true,
      momentSummaries: [
        makeMoment({ gameId, playedAt: i }),
        makeMoment({ gameId, playedAt: i, ply: 19 }),
      ],
    });
    current = latest.files;
  }
  expect(latest?.weaknesses.appliedGameIds).toBeUndefined();
  expect(latest?.weaknesses.gamesAnalyzed).toBe(1_000);
  expect(latest?.weaknesses.recentGames).toHaveLength(12);
  expect(latest?.weaknesses.patterns["knight-fork"]).toMatchObject({
    count: 2_000, gameCount: 1_000,
    gameIds: expect.arrayContaining(["chesscom:live/188530020817"]),
  });
  expect(latest?.weaknesses.patterns["knight-fork"]?.gameIds).toHaveLength(12);
  expect(Buffer.byteLength(current["weaknesses.json"]!)).toBeLessThan(8_000);
  expect(latest?.style.targetPatterns).toMatchObject([{ exploit: "fork", gamesSeen: 12, occurrences: 24 }]);
}, 15_000);
