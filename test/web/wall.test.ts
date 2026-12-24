import { Chess } from "chess.js";
import { Effect } from "effect";
import { Locator, Story } from "effect/ui/testing";
import { HtmlScene } from "effect/ui/html/testing";
import { describe, expect, it, vi } from "vitest";
import { dangerCheck } from "../../src/server/analysis/wall.ts";
import type { WallCheck, WallGame } from "../../src/server/analysis/wall.ts";
import type { ReviewedMove } from "../../src/server/analysis/review-types.ts";
import { headline, MeasureWall, WallMessage, WallNoData } from "../../src/web/wall/App.ts";
import { Danger, DangerMessage, DealRound, StopClock } from "../../src/web/wall/Danger.ts";
import { squares } from "../../src/web/wall/draw.ts";
import { arrange, blunderCurve, checksReady, deal, finishChecks, fit, questionKey, Replay } from "../../src/web/wall/replay.ts";
import { Tile } from "../../src/web/wall/Tile.ts";

const start = new Chess().fen();
function game(id: string, sans: string, extra: Partial<WallGame> = {}): Replay {
  const chess = new Chess(extra.fen ?? start);
  const moves = sans.split(" ").map(san => chess.move(san));
  return new Replay({
    id, playedAt: 0, opponent: "rival-" + id, color: "white", result: "loss", timeClass: "blitz", fen: start,
    moves: moves.map(m => m.lan).join(" "), sans, win: Array.from({ length: moves.length + 1 }, () => 50),
    blunders: [], mistakes: [], checks: [], ...extra,
  });
}
/** The artwork as a FEN board, so it can be compared with chess.js. */
function drawn(replay: Replay, at: number) {
  const squares = new Array<string>(64).fill("");
  for (const p of replay.pieces(at)) if (!p.taken) {
    expect(squares[p.square]).toBe("");
    squares[p.square] = p.code[0] === "w" ? p.code[1]! : p.code[1]!.toLowerCase();
  }
  return Array.from({ length: 8 }, (_, y) => squares.slice(y * 8, y * 8 + 8).map(s => s || "1").join("").replace(/1+/g, m => String(m.length))).join("/");
}

describe("replay", () => {
  it("matches chess.js through castling, en passant and promotion", () => {
    const lines = [
      "e4 e5 Nf3 Nc6 Bc4 Bc5 O-O Nf6 d3 d6 Bg5 Qe7 Nc3 Bd7 Nd5 O-O-O",
      "e4 a6 e5 d5 exd6 cxd6 d4 b5 a4 bxa4 Rxa4 e5 dxe5 dxe5",
      "a4 b5 axb5 a6 bxa6 Nc6 a7 Nb8 axb8=Q Rxb8",
    ];
    for (const line of lines) {
      const replay = game("x", line), chess = new Chess();
      expect(drawn(replay, 0)).toBe(chess.fen().split(" ")[0]);
      line.split(" ").forEach((san, i) => {
        chess.move(san);
        expect(drawn(replay, i + 1), `${i + 1}. ${san}`).toBe(chess.fen().split(" ")[0]);
      });
    }
  });
  it("matches chess.js in 25 random games", () => {
    let seed = 7;
    const random = (n: number) => (seed = seed * 48271 % 2147483647) % n;
    for (let g = 0; g < 25; g++) {
      const chess = new Chess(), fens = [chess.fen()], sans: string[] = [];
      while (!chess.isGameOver() && sans.length < 120) {
        const moves = chess.moves();
        sans.push(chess.move(moves[random(moves.length)]!).san);
        fens.push(chess.fen());
      }
      const replay = game("r" + g, sans.join(" "));
      fens.forEach((fen, at) => expect(drawn(replay, at)).toBe(fen.split(" ")[0]));
    }
  });
  it("keeps every piece's id, so its element can travel", () => {
    const replay = game("x", "e4 d5 exd5 Qxd5");
    expect(replay.pieces(4)).toHaveLength(32);
    expect(replay.pieces(4).map(p => p.id)).toEqual(replay.pieces(0).map(p => p.id));
    expect(replay.pieces(4).filter(p => p.taken)).toHaveLength(2);
  });
  it("draws small boards from the owner's side, without taken pieces, and tints the last move", () => {
    const line = "e4 d5 exd5 Qxd5";
    // 1-6 are White's K Q R B N P, 7-12 Black's; 16 more on the last move.
    const white = squares({ replay: game("w", line), at: 4 }), black = squares({ replay: game("b", line, { color: "black" }), at: 4 });
    expect([...white].filter(v => v % 16)).toHaveLength(30);
    expect([white[27], white[3], white[60], white[28]]).toEqual([8 + 16, 16, 1, 0]);
    expect([...black]).toEqual([...white].reverse());
  });
});

describe("arrangement", () => {
  const won = game("won", "e4 e5", { result: "win", win: [50, 50, 90] });
  const good = game("good", "e4 e5 d4 d5", { win: [50, 80, 82, 84, 10] });
  const bad = game("bad", "e4 e5 d4 d5", { win: [50, 20, 18, 12, 10], blunders: [1] });
  it("sorts by the standing at this move, with finished games at the ends", () => {
    const lost = game("lost", "e4 e5", { win: [50, 60, 90] });
    expect(arrange([bad, lost, good, won], "standing", 3).map(r => r.id)).toEqual(["won", "good", "bad", "lost"]);
  });
  it("puts games without a blunder last", () => {
    expect(arrange([won, good, bad], "blunder", 0).map(r => r.id)).toEqual(["bad", "won", "good"]);
  });
  it("says how many games had a blunder by now", () => {
    expect(headline([won, good, bad], 1, 4)).toBe("By move 1 you’d blundered in 1 of 3 games.");
    expect(blunderCurve([won, good, bad], 2)).toEqual([0, 1, 0]);
  });
  it("picks the largest board that fits everything", () => {
    const size = fit(188, 1360, 518, 6, 5, 48, 220);
    const columns = Math.floor(1366 / (size + 6));
    expect(Math.ceil(188 / columns) * (size + 11) - 6).toBeLessThanOrEqual(518);
    expect(fit(5000, 300, 200, 6, 5, 48, 220)).toBe(48);
  });
});

const takes = { uci: "d8h4", san: "Qh4", square: "h4" };
const many = Array.from({ length: 30 }, (_, i) => game("g" + i, "e4 e5 f4 exf4", {
  checks: [{ at: 1, takes: null }, ...(i < 8 ? [{ at: 3, takes: { uci: "e5f4", san: "exf4", square: "f4" } }] : [])] as WallCheck[],
}));

describe("danger check", () => {
  it("deals nine different games with two to five in danger, new ones first", () => {
    let seed = 3;
    const random = () => (seed = seed * 48271 % 2147483647) / 2147483647;
    const counts = new Set<number>();
    for (let i = 0; i < 200; i++) {
      const round = deal(many, new Set(), random);
      expect(new Set(round.map(q => q.id)).size).toBe(9);
      counts.add(round.filter(q => q.check.takes).length);
    }
    expect([...counts].sort()).toEqual([2, 3, 4, 5]);
    const seen = new Set(many.slice(0, 5).map(r => r.id + "@3"));
    const next = deal(many, seen, () => 0);
    expect(next.filter(q => q.check.takes).every(q => !seen.has(questionKey(q)))).toBe(true);
  });

  it("shows boards at once and deals only when every check has arrived", async () => {
    vi.useFakeTimers();
    try {
      const late = many.map(r => new Replay({ ...r.game, checks: [] }));
      let asked = 0;
      void finishChecks(late, async () => ({
        games: many.slice(0, ++asked * 15).map(r => r.game), ...(asked < 2 && { checking: 15 }),
      }));
      let dealt = false;
      void checksReady().then(() => { dealt = true; });
      await vi.advanceTimersByTimeAsync(1000);
      expect([asked, dealt, deal(late, new Set(), () => 0).length]).toEqual([1, false, 9]);
      await vi.advanceTimersByTimeAsync(2000);
      expect([asked, dealt]).toEqual([2, true]);
      expect(late.map(r => r.checks)).toEqual(many.map(r => r.game.checks));
    } finally { vi.useRealTimers(); }
  });

  const move = (extra: Partial<ReviewedMove>, moves: string): ReviewedMove => {
    const chess = new Chess();
    const played = moves.split(" ").map(san => chess.move(san)).at(-1)!;
    return { ply: 9, moveNumber: 5, color: "white", san: played.san, uci: played.lan, from: played.from, to: played.to, fenBefore: played.before,
      fenAfter: played.after, whiteBefore: 50, whiteAfter: 50, evalAfter: "0.0", loss: 0, grade: "good", best: null, bestLine: [], reply: null,
      replyLine: [], note: null, clock: null, ...extra };
  };
  const reply = (san: string, uci: string) => ({ san, uci, from: uci.slice(0, 2), to: uci.slice(2, 4) });
  const material = { lost: [{ type: "b", count: 1 }], won: [], net: 3 } as unknown as NonNullable<ReviewedMove["material"]>;
  it("needs the review and the board to agree that a piece is free", () => {
    // 3. Ba6 puts the bishop where the b-pawn simply takes it.
    const hung = move({ grade: "blunder", loss: 30, reply: reply("bxa6", "b7a6"), material }, "e4 e5 Nf3 d6 Ba6");
    expect(dangerCheck(hung)).toEqual({ at: 10, takes: { uci: "b7a6", san: "bxa6", square: "a6" } });
    expect(dangerCheck({ ...hung, material: null })).toBeNull();
    // The reply takes a bishop, but the line gives most of it back.
    expect(dangerCheck({ ...hung, material: { ...material, net: 1 } })).toBeNull();
    // The review calls it fine, but the board shows a free bishop: use it as neither.
    expect(dangerCheck({ ...hung, grade: "good", loss: 0, reply: null })).toBeNull();
  });
  it("offers a safe board only when something can be captured", () => {
    expect(dangerCheck(move({}, "e4 e5 Nf3 Nc6 Bb5"))).toBeNull();
    // Nxe4 loses a knight to the d3 pawn, so there is a capture to consider and nothing free.
    expect(dangerCheck(move({}, "e4 e5 Nf3 Nf6 d3"))).toEqual({ at: 10, takes: null });
  });

  it("scores a round and clears it for the next", () => Effect.gen(function*() {
    const s = yield* Story.make(Danger, { replays: many });
    const questions = [{ id: "g0", check: { at: 3, takes } }, { id: "g1", check: { at: 1, takes: null } }];
    s.resolve(DealRound, DangerMessage.DealtRound({ questions, now: 1000 }));
    s.send(DangerMessage.PickedBoard({ index: 1 })).send(DangerMessage.PickedBoard({ index: 0 })).send(DangerMessage.PickedBoard({ index: 1 }));
    expect(s.model.picked).toEqual([0]);
    s.send(DangerMessage.ClickedCheck()).resolve(StopClock, DangerMessage.StoppedClock({ now: 9000 }));
    expect(s.model).toMatchObject({ shown: true, ms: 8000, total: { rounds: 1, danger: 1, found: 1, wrong: 0 } });
    // The answers are up: another tap changes nothing.
    s.send(DangerMessage.PickedBoard({ index: 1 }));
    expect(s.model.picked).toEqual([0]);
    s.send(DangerMessage.ClickedNext()).expectExact(DealRound);
    s.resolve(DealRound, DangerMessage.DealtRound({ questions, now: 0 }));
    expect(s.model.seen).toHaveLength(4);
  }).pipe(Effect.scoped, Effect.runPromise));
});

describe("the wall", () => {
  const replays = [game("a", "e4 e5 Nf3 Nc6", { blunders: [1], result: "win" }), game("b", "d4 d5", { timeClass: "rapid" })];
  const loaded = { wall: { replays, total: 2 } };
  it("plays to the end, stops, and starts over", () => Effect.gen(function*() {
    const s = yield* Story.make(WallNoData, {});
    s.given(model => model, loaded).send(WallMessage.ToggledPlay());
    expect(s.subscriptions.some(key => key.startsWith("play"))).toBe(true);
    for (let i = 0; i < 4; i++) s.send(WallMessage.Ticked());
    expect(s.model).toMatchObject({ at: 4, playing: false });
    s.send(WallMessage.ToggledPlay());
    expect(s.model).toMatchObject({ at: 0, playing: true });
  }).pipe(Effect.scoped, Effect.runPromise));
  it("says how the shown games stand, and opens one", () => Effect.gen(function*() {
    const s = yield* HtmlScene.make(WallNoData, {});
    s.given(model => ({ ...model, at: 1 }), loaded).mounted(MeasureWall, { width: 800, room: 700, from: -200, to: 1400 });
    s.expect(Locator.text("By move 1 you’d blundered in 1 of 2 games.")).toExist();
    s.childEmit(Tile, "a", { _tag: "Opened" });
    s.expect(Locator.text("Won against rival-a")).toExist();
  }).pipe(Effect.scoped, Effect.runPromise));
});
