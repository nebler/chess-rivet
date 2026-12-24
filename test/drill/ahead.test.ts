import { Chess } from "chess.js";
import { expect, it, vi } from "vitest";
import { SearchAhead } from "../../src/drill/ahead.ts";
import { judgeMove, type DrillPosition } from "../../src/drill/judge.ts";
import type { EngineEvalRequest, PositionEvaluation } from "../../src/domain/types.ts";

function drill(pgn: string, best: string): DrillPosition {
  const game = new Chess();
  game.loadPgn(pgn);
  const played = game.undo()!;
  const fen = game.fen();
  const step = game.move(best);
  return {
    fen, pgn, ply: played.color === "w" ? (Number(fen.split(" ")[5]) - 1) * 2 : (Number(fen.split(" ")[5]) - 1) * 2 + 1,
    kind: "mistake", fingerprint: null,
    evidence: {
      bestLine: [{ san: step.san, uci: step.lan, from: step.from, to: step.to, fen: step.after }], punishLine: [],
      cpBefore: 50, cpAfter: -300, mateBefore: null, mateAfter: null, classifierVersion: "test",
    },
  };
}

const key = ({ fen, history, searchMove, searchNodes, multiPv }: EngineEvalRequest) =>
  JSON.stringify([fen, history ?? [], searchMove ?? null, searchNodes, multiPv ?? 1]);

/** Scores each position by a fixed rule, and remembers what was asked for. */
function fakeEngine() {
  const searched: string[] = [];
  let busy = 0, most = 0;
  const evaluate = vi.fn(async (request: EngineEvalRequest): Promise<PositionEvaluation> => {
    most = Math.max(most, ++busy);
    await new Promise(resolve => setImmediate(resolve));
    busy--;
    searched.push(key(request));
    const board = new Chess(request.fen);
    for (const uci of request.history ?? []) board.move(uci);
    const moves = board.moves({ verbose: true }).map(m => m.lan);
    const pv = [request.searchMove ?? moves[0]!];
    return { cp: 0, mate: false, mateIn: null, pv, ...(request.multiPv && { variations: moves.map((move, i) => ({ cp: -i, pv: [move] })) }) };
  });
  return { searched, evaluate, most: () => most };
}
const settle = async (until: () => boolean) => { for (let i = 0; i < 5_000 && !until(); i++) await new Promise(resolve => setImmediate(resolve)); };

it("runs the judge's own searches ahead of the answer, one at a time", async () => {
  const position = drill("1. e4 e5 2. Nf3 Nc6 3. Ng5", "Bb5");
  const spare = fakeEngine(), direct = fakeEngine();
  const ahead = new SearchAhead({ evaluate: direct.evaluate, evaluateAhead: spare.evaluate });
  ahead.add("me", "a", position);
  await settle(() => spare.searched.length > 12);
  expect(direct.evaluate).not.toHaveBeenCalled();
  expect(spare.most()).toBe(1);
  // A capture the judge has to search: every search it asks for has been made already.
  await judgeMove(position, { assignmentId: "x", attemptId: "y", move: "f3e5", square: null }, direct);
  expect(direct.searched.length).toBeGreaterThan(1);
  expect(spare.searched).toEqual(expect.arrayContaining(direct.searched));
});

it("keeps one board for each player, stops after the answer and ignores engine failures", async () => {
  const first = drill("1. e4 e5 2. Nf3 Nc6 3. Ng5", "Bb5"), second = drill("1. d4 d5 2. c4 e6 3. Qa4+", "Nc3");
  const spare = fakeEngine();
  const ahead = new SearchAhead({ evaluate: spare.evaluate, evaluateAhead: spare.evaluate });
  // Both games share a first position, so tell them apart by their moves.
  const after = second.evidence.bestLine[0]!.fen;
  const of = (k: string) => ["c2c4", second.fen, after].some(part => k.includes(part)) ? "second" : "first";
  ahead.add("me", "first", first);
  await settle(() => spare.searched.length >= 6);
  ahead.add("me", "second", second);
  let from = spare.searched.length;
  await settle(() => spare.searched.length >= from + 7);
  expect(spare.searched.slice(from + 2).map(of), "the board they left gets nothing more").not.toContain("first");
  // The board that got least goes first, then two players take turns. A third goes without.
  ahead.add("you", "first", first);
  ahead.add("third", "third", first);
  from = spare.searched.length;
  await settle(() => new Set(spare.searched.slice(from + 2).map(of)).size === 2);
  expect(of(spare.searched[from + 2]!)).toBe("first");
  expect(spare.searched.slice(from + 2).map(of)).toContain("second");
  expect(spare.evaluate.mock.calls.filter(([request]) => request.multiPv)).toHaveLength(3);
  ahead.drop("first");
  ahead.drop("second");
  const stopped = spare.searched.length;
  await new Promise(resolve => setTimeout(resolve, 60));
  expect(spare.searched.length).toBeLessThanOrEqual(stopped + 3);

  const broken = vi.fn(async () => { throw new Error("engine gone"); });
  const failing = new SearchAhead({ evaluate: broken, evaluateAhead: broken });
  failing.add("me", "a", first);
  failing.follow(first.evidence.bestLine);
  await new Promise(resolve => setTimeout(resolve, 30));
  expect(broken).toHaveBeenCalled();
  // Without a spare worker there is nothing to do.
  const plain = fakeEngine();
  new SearchAhead({ evaluate: plain.evaluate }).add("me", "a", first);
  await new Promise(resolve => setTimeout(resolve, 10));
  expect(plain.evaluate).not.toHaveBeenCalled();
});

it("keeps two spare workers busy, and asks for nothing more once the player has answered", async () => {
  const position = drill("1. e4 e5 2. Nf3 Nc6 3. Ng5", "Bb5");
  const spare = fakeEngine();
  const ahead = new SearchAhead({ evaluate: spare.evaluate, evaluateAhead: spare.evaluate, aheadConcurrency: 2 });
  ahead.add("me", "a", position);
  await settle(() => spare.searched.length > 12);
  expect(spare.most()).toBe(2);
  ahead.drop("a");
  const asked = spare.evaluate.mock.calls.length;
  await new Promise(resolve => setTimeout(resolve, 40));
  expect(spare.evaluate.mock.calls.length, "only searches under way finish").toBe(asked);
  // The workers are free again for the next board.
  ahead.add("me", "b", drill("1. d4 d5 2. c4 e6 3. Qa4+", "Nc3"));
  await settle(() => spare.evaluate.mock.calls.length > asked + 12);
  expect(spare.evaluate.mock.calls.length).toBeGreaterThan(asked + 12);
  expect(spare.most()).toBe(2);
});

it("waits while other work needs every processor", async () => {
  const spare = fakeEngine();
  let room = false;
  const ahead = new SearchAhead({ evaluate: spare.evaluate, evaluateAhead: spare.evaluate, hasRoom: () => room });
  ahead.add("me", "a", drill("1. e4 e5 2. Nf3 Nc6 3. Ng5", "Bb5"));
  await new Promise(resolve => setTimeout(resolve, 150));
  expect(spare.evaluate).not.toHaveBeenCalled();
  room = true;
  await expect.poll(() => spare.searched.length).toBeGreaterThan(6);
});
