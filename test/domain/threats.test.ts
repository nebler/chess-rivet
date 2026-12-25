import { Chess, type Move } from "chess.js";
import { describe, expect, it } from "vitest";
import { explainMove, lineMotifs } from "../../src/domain/motifs.ts";
import {
  CONFIRM_NODES, captureExchange, confirmThreat, copyPosition, passPosition, playLine, victimSquare,
  type ReviewSearch,
} from "../../src/domain/threats.ts";
import type { PositionEvaluation } from "../../src/domain/types.ts";

const evalLine = (cp: number, ...pv: string[]): PositionEvaluation => ({ cp, mate: false, pv });
const cpFor = (win: number) => Math.log(win / (100 - win)) / 0.00368208;
const moveAt = (board: Chess, uci: string): Move =>
  board.moves({ verbose: true }).find((move) => move.lan === uci)!;

describe("synthetic capture and exchange fixtures", () => {
  it.each([
    ["7k/8/8/8/8/8/r3Q3/4K3 w - - 0 1", 400],
    ["4k3/8/8/8/8/8/r3N3/4K3 w - - 0 1", -200],
  ])("prices an exchange with legal recaptures in %s", (fen, score) => {
    const passed = passPosition(new Chess(fen))!;
    const capture = moveAt(passed, "a2e2");
    expect(captureExchange(passed, capture)).toBe(score);
    expect(playLine(passed, [capture.lan, "e1e2"]).moves[1]?.san).toBe("Kxe2");
  });

  it.each([
    "4k3/8/8/8/8/8/4r3/4K3 w - - 0 1",
    "6k1/5ppp/8/8/8/8/6PP/r5K1 w - - 0 1",
    "7k/p7/8/8/8/8/r3Q3/4K3 w - - 99 1",
  ])("skips a check or draw-clock pass in %s", (fen) => {
    expect(passPosition(new Chess(fen))).toBeNull();
  });

  it("clears en passant during a pass but identifies the real captured pawn", () => {
    const before = new Chess("4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 2");
    const move = moveAt(before, "e5d6");
    expect(victimSquare(move)).toBe("d5");
    expect(playLine(before, [move.lan]).steps[0]?.to).toBe("d6");
    expect(passPosition(before)?.fen()).toBe("4k3/8/8/3pP3/8/8/8/4K3 b - - 1 2");
  });

  it("advances the fullmove number for a Black pass without changing castling rights", () => {
    const before = new Chess("r3k2r/8/8/8/8/8/8/R3K2R b KQkq - 7 12");
    expect(passPosition(before)?.fen()).toBe("r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 8 13");
  });

  it("ignores a quiet back-rank mate in the capture prompt but tags the legally replayed mate", async () => {
    const before = new Chess("6k1/5ppp/8/8/8/r7/5PPP/6K1 w - - 0 1");
    const passed = passPosition(before)!;
    const mate = playLine(passed, ["a3a1"]);
    expect(mate.steps[0]?.san).toBe("Ra1#");
    expect(lineMotifs(passed, mate.steps)).toEqual(["mateIn1", "backRankMate"]);
    const played = moveAt(before, "f2f3");
    const after = playLine(before, [played.lan]).end;
    const search: ReviewSearch = async () => { throw new Error("Quiet moves should stay out of capture searches"); };
    expect((await confirmThreat({
      before, after, played, best: evalLine(200, "h2h3"), strongestReply: evalLine(500, "a3a1"),
      nodes: CONFIRM_NODES, search,
    })).threat).toBeNull();
  });

  it("ignores a pass-score swing when no capture exists", async () => {
    const before = new Chess("8/8/8/8/4k3/4p3/8/4K3 w - - 0 1");
    const played = moveAt(before, "e1d1");
    const after = playLine(before, [played.lan]).end;
    expect((await confirmThreat({
      before, after, played, best: evalLine(0, "e1e2"), strongestReply: evalLine(700, "e3e2"),
      nodes: CONFIRM_NODES, search: async () => { throw new Error("No capture should be searched"); },
    })).threat).toBeNull();
  });
});

describe("threat confirmation", () => {
  const confirm = (options?: { drop?: number; played?: string; poisoned?: boolean; ambiguous?: boolean; black?: boolean }) => {
    const black = options?.black ?? false;
    const mirror = (uci: string) => black ? uci.replace(/[1-8]/g, (rank) => String(9 - Number(rank))) : uci;
    const fen = options?.ambiguous ? "7k/p7/8/8/8/8/r3Q2r/4K2N w - - 0 1"
      : black ? "4k3/R3q3/8/8/8/8/P7/7K b - - 0 1" : "7k/p7/8/8/8/8/r3Q3/4K3 w - - 0 1";
    const before = new Chess(fen);
    const played = moveAt(before, mirror(options?.played ?? "e1f1"));
    const after = playLine(before, [played.lan]).end;
    const cp = -cpFor(62 - (options?.drop ?? 12));
    const capture = mirror("a2e2");
    const recapture = mirror("f1e2");
    const search: ReviewSearch = async (position, _nodes, uci) => {
      if (uci === capture) {
        const kingCapture = position.fen() === after.fen() ? recapture : mirror("e1e2");
        const line = [capture, kingCapture, mirror("a7a6"), mirror("e2d3")];
        if (options?.poisoned) return { cp: -9997, mate: true, mateIn: -3, pv: line };
        return evalLine(cp, ...line);
      }
      if (uci === "h2e2") return evalLine(cp, uci, "e1e2", "a7a6", "e2d3");
      if (uci === "h2h1") return evalLine(cp, uci, "e1f2", "a7a6", "f2e3");
      throw new Error(`Unexpected search: ${position.fen()} ${uci}`);
    };
    return confirmThreat({
      before, after, played, best: evalLine(cpFor(62), mirror("e2b5")),
      strongestReply: evalLine(cp, capture), search, nodes: CONFIRM_NODES,
    });
  };

  it.each([false, true])("confirms identity, material and defense from the correct POV (Black=%s)", async (black) => {
    const result = await confirm({ black });
    expect(result.threat?.square).toBe(black ? "e7" : "e2");
    expect(result.threat?.victim).toBe("q");
    expect(result.threat?.materialGain).toBe(400);
    expect(result.threat?.punishLine).toHaveLength(4);
    expect(result.threat?.defenseLine[0]?.san).toBe(black ? "Qb4" : "Qb5");
  });

  it("rejects a drop of 11.99 points", async () => {
    expect((await confirm({ drop: 11.99 })).threat).toBeNull();
  });

  it("rejects a different victim after a legal defense", async () => {
    expect((await confirm({ played: "e2b5" })).threat).toBeNull();
  });

  it("does not call an exchange a threat when the capture allows mate elsewhere", async () => {
    expect((await confirm({ poisoned: true })).threat).toBeNull();
  });

  it("declines the square prompt when two victims qualify", async () => {
    expect((await confirm({ ambiguous: true })).threat).toBeNull();
  });

  it("tags an absolute pin when the defender's recapture would expose its king", () => {
    const before = new Chess("4k3/4n3/8/5p2/8/8/2B5/4R1K1 w - - 0 1");
    const line = playLine(before, ["c2f5"]);
    expect(line.steps[0]?.san).toBe("Bxf5");
    expect(line.end.attackers("f5", "b")).toContain("e7");
    expect(line.end.moves({ verbose: true }).some((move) => move.lan === "e7f5")).toBe(false);
    expect(lineMotifs(before, line.steps)).toContain("pin");
  });

  it("describes a capture and defense without claiming the rook is won", () => {
    const before = new Chess("4k3/8/8/1b6/8/8/4R2P/4K3 w - - 0 1");
    const played = moveAt(before, "h2h3");
    const after = playLine(before, [played.lan]).end;
    const punish = playLine(after, ["b5e2"]).steps;
    const defense = playLine(before, ["e2e4"]).steps;
    expect(explainMove(played, after, defense, punish)).toEqual([
      "After h3+, Black can take your rook on e2.",
      "Re4+ moves your rook out of attack.",
    ]);
    expect(playLine(after, ["b5e2", "e1e2"]).steps[1]?.san).toBe("Kxe2");
  });
});

it("tags only a promotion by the side playing the line and only if it holds", () => {
  const board = new Chess("8/4P1k1/8/8/8/8/1p4K1/8 w - - 0 1");
  const opponentPromotes = playLine(board, ["g2g3", "b2b1q"]);
  expect(lineMotifs(board, opponentPromotes.steps)).not.toContain("promotion");
  expect(lineMotifs(board, playLine(board, ["e7e8q"]).steps)).toContain("promotion");
  const hanging = new Chess("r7/4P1k1/8/8/8/8/6K1/8 w - - 0 1");
  expect(lineMotifs(hanging, playLine(hanging, ["e7e8q", "a8e8"]).steps)).not.toContain("promotion");
});

it("omits a hanging-piece tag when the line gives back the material", () => {
  const board = new Chess("4k3/8/8/1q6/8/8/p3P3/R3K3 w - - 0 1");
  const profitable = playLine(board, ["a1a2"]);
  const punished = playLine(board, ["a1a2", "b5b1", "e1f2", "b1a2"]);
  expect(profitable.steps).toHaveLength(1);
  expect(punished.steps).toHaveLength(4);
  expect(lineMotifs(board, profitable.steps)).toContain("hangingPiece");
  expect(lineMotifs(board, punished.steps)).not.toContain("hangingPiece");
});

describe("copyPosition", () => {
  it("knows the same past as the board it copies and leaves that board alone", () => {
    const board = new Chess();
    for (const move of ["e4", "e5", "Nf3", "Nc6", "Ng1", "Nb8", "Nf3", "Nc6", "Ng1"]) board.move(move);
    const copy = copyPosition(board);
    expect(copy.fen()).toBe(board.fen());
    expect(copy.history()).toEqual(board.history());
    copy.move("Nb8");
    expect(copy.isThreefoldRepetition()).toBe(true);
    expect(board.isThreefoldRepetition()).toBe(false);
    expect(board.history()).toHaveLength(9);
    board.move("Nb8");
    expect(board.fen()).toBe(copy.fen());
    expect(board.isThreefoldRepetition()).toBe(true);
    board.undo();
    expect(copy.history()).toHaveLength(10);
  });
});
