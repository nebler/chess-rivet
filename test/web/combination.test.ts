import { Chess } from "chess.js";
import { expect, it } from "vitest";
import { captureIdea, checkingIdea, clearance, forkExample, lostGuard, tradeExample } from "../../src/web/puzzles/combination.ts";
import { playLine } from "../../src/domain/threats.ts";

const white = "4k3/5ppp/q7/8/8/8/4BPPP/4R1K1 w - - 0 1";
const black = "5bk1/5ppp/8/8/8/8/3K1PPP/4Q3 b - - 0 1";

it("keeps the fork target separate from the two actual checks", () => {
  const pos = new Chess(white);
  const { steps } = playLine(new Chess(white), ["e2b5", "e8d8", "b5a6"]);
  const move = pos.move("Bb5+");
  const idea = checkingIdea(pos, move, steps[1], steps[2]);
  expect(idea?.arrows.map(a => a.from).sort()).toEqual(["b5", "e1"]);
  expect(idea?.rays).toEqual([{ from: "b5", to: "a6" }]);
  expect(checkingIdea(pos, move)?.rays).toEqual([]);
  pos.move("Kd8");
  expect(captureIdea(steps[0], steps[1], pos.move("Bxa6"))?.title).toBe("Double check and a fork");
});

it("requires a real payoff beyond the king for a skewer", () => {
  const pos = new Chess(black);
  const { steps } = playLine(new Chess(black), ["f8b4", "d2c2", "b4e1"]);
  const move = pos.move("Bb4+");
  expect(checkingIdea(pos, move, steps[1])).toBeNull();
  expect(checkingIdea(pos, move, steps[1], steps[2])?.rays).toEqual([{ from: "d2", to: "e1" }]);
  pos.move("Kc2");
  expect(captureIdea(steps[0], steps[1], pos.move("Bxe1"))?.skewer).toBe(true);
});

it("does not call a captured blocking piece a skewer or a fork", () => {
  const fen = black.replace("4Q3", "2R1Q3");
  const pos = new Chess(fen);
  const { steps } = playLine(new Chess(fen), ["f8b4", "c1c3", "b4c3"]);
  const move = pos.move("Bb4+");
  expect(checkingIdea(pos, move, steps[1], steps[2])).toBeNull();
  pos.move("Rc3");
  expect(captureIdea(steps[0], steps[1], pos.move("Bxc3+"))).toBeNull();
});

it("only shows a vanished guard when the other side can take without a recapture", () => {
  for (const [fen, guarded] of [[white, false], [white.replace("4R1K1", "3QR1K1"), true]] as const) {
    const { steps } = playLine(new Chess(fen), ["e1f1", "a6e2"]);
    const guard = lostGuard(new Chess(fen), steps[0], steps[1]);
    if (guarded) expect(guard).toBeNull();
    else expect(guard).toMatchObject({ from: "e1", broken: true, to: "e2" });
  }
});

it("shows a legal fork example and skips immediate recaptures", () => {
  const position = "4r3/1k6/3p4/8/2N5/8/P4PPP/6K1 w - - 0 1";
  const game = new Chess(position);
  const example = forkExample(game.move("Nxd6+"))!;
  expect(game.move(example.reply.lan).piece).toBe("k");
  expect(game.move(example.take.lan).san).toBe("Nxe8");
  const defended = new Chess(position.replace("4r3", "4r2r"));
  expect(forkExample(defended.move("Nxd6+"))).toBeUndefined();
  expect(forkExample(new Chess().move("e4"))).toBeUndefined();
});

it("separates the checking clearance from an optional same-piece exchange", () => {
  const pos = new Chess("3r4/ppk2pp1/2p1p3/4b3/P3n1P1/8/KPP2PN1/3rBR1R w - - 1 32");
  const { steps } = playLine(pos, ["e1a5", "b7b6", "f1d1"]);
  expect(clearance(...steps)).toMatchObject({ block: true, slider: "rook", mover: "bishop" });
  expect(clearance(steps[0], steps[1])).toBeUndefined();
  const exchange = tradeExample(steps[2]!, steps[1]!.fen);
  expect([exchange?.reply.lan, exchange?.take.lan]).toEqual(["d8d1", "h1d1"]);
  expect(tradeExample(steps[2]!, steps[1]!.fen.replace("3r1R1R", "3b1R1R"))).toBeUndefined();
});
