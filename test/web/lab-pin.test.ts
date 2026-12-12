import { Chess, type Square } from "chess.js";
import { expect, it } from "vitest";
import { positions, replay } from "../../src/web/lab/pin.ts";

it("replays the same bishop capture after Ke8 and Kg8", () => {
  const first = positions[0]!;
  const pinned = replay(first);
  const free = replay(first, "g8");
  expect([pinned.king.san, pinned.capture.san, pinned.reply]).toEqual(["Ke8", "Bxf5", undefined]);
  expect([free.king.san, free.capture.san, free.reply?.san]).toEqual(["Kg8", "Bxf5", "Nxf5"]);
  expect(new Chess(pinned.capture.after).get("e7")).toEqual({ color: "b", type: "n" });
});

it("starts with a real pin and offers a legal recapture for each side", () => {
  const sides = new Set<string>();
  for (const position of positions) {
    const { knight, attacker, king } = position;
    const original = replay(position);
    sides.add(original.king.color);
    const pinned = new Chess(original.capture.after);
    expect(pinned.inCheck()).toBe(false);
    expect(pinned.attackers(knight, original.capture.color)).toContain(attacker);
    expect(pinned.moves({ square: knight })).toEqual([]);
    expect(original.reply).toBeUndefined();

    let solutions = 0;
    for (const choice of new Chess(position.fen).moves({ piece: "k", verbose: true })) {
      const { capture, reply } = replay(position, choice.to);
      expect(capture.lan).toBe(position.capture);
      expect(capture.captured).toBe("p");
      if (reply) {
        expect(reply).toMatchObject({ piece: "n", from: knight, to: capture.to, captured: capture.piece });
        expect(new Chess(reply.after).isAttacked(choice.to, capture.color)).toBe(false);
        solutions++;
      } else {
        // Every failed branch needs either the displayed check or the same pin ray.
        const between = (from: Square, to: Square) => Math.hypot(
          from.charCodeAt(0) - to.charCodeAt(0), Number(from[1]) - Number(to[1]));
        expect(between(attacker, knight) + between(knight, choice.to)).toBeCloseTo(between(attacker, choice.to));
        if (capture.san.endsWith("+")) expect(new Chess(capture.after).attackers(choice.to, capture.color)).toContain(capture.to);
      }
    }
    expect(original.king.to).toBe(king);
    expect(solutions).toBeGreaterThan(0);
  }
  expect(sides).toEqual(new Set(["w", "b"]));
});

it("recognizes a second pinned square and a checking capture on retries", () => {
  expect(replay(positions[3]!, "c2").reply).toBeUndefined();
  const check = replay(positions[2]!, "a8");
  expect(check.capture.san).toBe("Bxc6+");
  expect(check.reply).toBeUndefined();
});
