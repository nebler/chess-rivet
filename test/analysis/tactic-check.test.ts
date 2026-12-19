import { describe, expect, it } from "vitest";
import {
  checkClaim, claimKey, gap, tacticClaim,
  type Line, type Search, type TacticClaim,
} from "../../src/domain/tactic-check.ts";
import { claimVerifier } from "../../src/server/analysis/claims.ts";
import { analysisEngine } from "../../src/server/analysis/engine.ts";

const FEN = "4k3/8/8/3q4/8/2N5/8/4K3 w - - 0 1";
const line = (move: string, cp: number, mate: number | null = null, pv: string[] = [move]): Line => ({ move, cp, mate, pv });
/** A scripted engine keyed by "fen|move" (or "fen|*" for an unrestricted search). */
function scripted(table: Record<string, Line>, calls: string[] = []): Search {
  return async (fen, moves) => {
    const key = (fen === FEN ? "" : fen + "|") + (moves?.[0] ?? "*");
    calls.push(key);
    return table[key] ?? null;
  };
}
const gain: TacticClaim = { kind: "gain", fen: FEN, played: "e1f2", proposed: "c3d5" };

describe("verdict rules", () => {
  it("needs a clear, game-changing difference", () => {
    expect(gap({ cp: 350, mate: null }, { cp: 0, mate: null })).toBe("clear");
    expect(gap({ cp: 150, mate: null }, { cp: 80, mate: null })).toBe("close");
    // Already winning or already lost either way is the same outcome, not a lesson.
    expect(gap({ cp: 1200, mate: null }, { cp: 700, mate: null })).toBe("same-won");
    expect(gap({ cp: -650, mate: null }, { cp: -1400, mate: null })).toBe("same-lost");
  });
  it("never compares mate distances or mates with material", () => {
    expect(gap({ cp: 9997, mate: 3 }, { cp: 9993, mate: 7 })).toBe("same-won");
    expect(gap({ cp: 900, mate: null }, { cp: 9999, mate: 1 })).toBe("same-won");
    expect(gap({ cp: 200, mate: null }, { cp: 9999, mate: 1 })).toBe("close");
    expect(gap({ cp: 9990, mate: 10 }, { cp: 300, mate: null })).toBe("clear");
    expect(gap({ cp: -100, mate: null }, { cp: -9996, mate: -4 })).toBe("clear");
    expect(gap({ cp: -9990, mate: -10 }, { cp: -9998, mate: -2 })).toBe("same-lost");
  });
});

describe("checkClaim", () => {
  it("does not claim the engine picked a different move with a similar score", async () => {
    const r = await checkClaim({kind:"found", fen:FEN, played:"c3e4"}, scripted({
      c3e4: line("c3e4", 30), "*": line("c3d5", 28)
    }));
    expect(r).toMatchObject({ holds: true, reason: "sound", better: "c3d5" });
  });
  it("confirms a capture that was clearly better than the move played", async () => {
    const r = await checkClaim(gain, scripted({ c3d5: line("c3d5", 0), e1f2: line("e1f2", -900) }));
    expect(r).toMatchObject({ holds: true, reason: "gain", better: "c3d5", cost: 900 });
  });
  it("separates other improvements from the proposed capture", async () => {
    const result = await checkClaim(gain, async (_, moves) => {
      if (moves?.length === 1) return line(moves[0]!, moves[0] === gain.played ? -500 : 900);
      expect(moves).not.toContain(gain.proposed);
      expect(moves).not.toContain(gain.played);
      return line("e1f1", 300);
    });
    expect(result).toMatchObject({ holds: true, other: "e1f1" });
  });
  it("refuses a free-piece miss when the game move mated instead (the h7 counterexample)", async () => {
    const r = await checkClaim(gain, scripted({ c3d5: line("c3d5", 850), e1f2: line("e1f2", 9995, 3) }));
    expect(r).toMatchObject({ holds: false, reason: "same-won", cost: 0 });
  });
  it("refuses a miss when the game move was about as good (a fair trade or another plan)", async () => {
    const r = await checkClaim(gain, scripted({ c3d5: line("c3d5", 160), e1f2: line("e1f2", 90) }));
    expect(r).toMatchObject({ holds: false, reason: "close", cost: 70 });
  });
  it("confirms a loss only when the named capture is the punishment", async () => {
    const loss: TacticClaim = { kind: "loss", fen: FEN, played: "c3e4", reply: "d5e4" };
    const punished = await checkClaim(loss, scripted({
      c3e4: line("c3e4", -900, null, ["c3e4", "d5e4"]), "*": line("e1f2", -880),
    }));
    expect(punished).toMatchObject({ holds: false, reason: "same-lost" });
    const even = await checkClaim(loss, scripted({
      c3e4: line("c3e4", -300, null, ["c3e4", "d5e4"]), "*": line("e1d1", 20),
    }));
    expect(even).toMatchObject({ holds: true, reason: "punished", better: "e1d1", cost: 320 });
  });
  it("rejects an unrelated loss: the move was bad, but not because of the capture shown", async () => {
    const loss: TacticClaim = { kind: "loss", fen: FEN, played: "c3e4", reply: "d5e4" };
    const calls: string[] = [];
    const after = "4k3/8/8/3q4/4N3/8/8/4K3 b - - 1 1";
    const r = await checkClaim(loss, scripted({
      c3e4: line("c3e4", -400, null, ["c3e4", "d5a5"]), "*": line("e1d1", 30),
      [after + "|d5e4"]: line("d5e4", -10),
    }, calls));
    expect(calls).toContain(after + "|d5e4");
    expect(r).toMatchObject({ holds: false, reason: "unrelated", engineReply: "d5a5" });
  });
  it("does not call a sound sacrifice or the engine's own move a mistake", async () => {
    const loss: TacticClaim = { kind: "loss", fen: FEN, played: "c3e4", reply: "d5e4" };
    const sac = await checkClaim(loss, scripted({ c3e4: line("c3e4", 40, null, ["c3e4", "d5e4"]), "*": line("e1d1", 90) }));
    expect(sac).toMatchObject({ holds: false, reason: "close" });
    const best = await checkClaim(loss, scripted({ c3e4: line("c3e4", 40), "*": line("c3e4", 40) }));
    expect(best).toMatchObject({ holds: false, reason: "best" });
  });
  it("withdraws praise from a found move only when it clearly cost something", async () => {
    const found: TacticClaim = { kind: "found", fen: FEN, played: "c3e4" };
    const harmful = await checkClaim(found, scripted({ c3e4: line("c3e4", -250), "*": line("c3d5", 120) }));
    expect(harmful).toMatchObject({ holds: false, reason: "harmful", better: "c3d5", cost: 370 });
    const sound = await checkClaim(found, scripted({ c3e4: line("c3e4", 60), "*": line("c3d5", 120) }));
    expect(sound).toMatchObject({ holds: true, reason: "sound" });
  });
  it("throws rather than guessing when the engine answers a different move", async () => {
    await expect(checkClaim(gain, scripted({ c3d5: line("e1d1", 0), e1f2: line("e1f2", -900) }))).rejects.toThrow();
  });
});

describe("tacticClaim", () => {
  it("accepts only legal, well-formed claims", () => {
    expect(tacticClaim(gain)).toEqual(gain);
    expect(tacticClaim({ ...gain, proposed: "c3d4" })).toBeNull();
    expect(tacticClaim({ ...gain, proposed: undefined })).toBeNull();
    expect(tacticClaim({ ...gain, proposed: "e1f2" })).toBeNull();
    expect(tacticClaim({ kind: "loss", fen: FEN, played: "c3e4", reply: "d5e4" })).not.toBeNull();
    expect(tacticClaim({ kind: "loss", fen: FEN, played: "c3e4", reply: "d5a1" })).toBeNull();
    expect(tacticClaim({ kind: "found", fen: "not a fen", played: "e1f2" })).toBeNull();
    expect(tacticClaim({ kind: "found", fen: FEN, played: "e1f2", reply: "d5e4" })).toBeNull();
  });
});

describe("claimVerifier", () => {
  const engineLines = (cp: number) => (fen: string, o: { searchMoves?: readonly string[] }) =>
    Promise.resolve([{ move: o.searchMoves?.[0] ?? "c3d5", cp: o.searchMoves?.[0] === "e1f2" ? cp : 0, mate: null, pv: [] }]);

  it("dedupes, caches in memory and on disk, and serves stored verdicts without the engine", async () => {
    let searches = 0;
    const disk = new Map<string, unknown>();
    const verify = claimVerifier({
      analyse: (f, o) => (searches++, engineLines(-900)(f, o)),
      read: async (k) => (disk.get(k) as never) ?? null,
      store: async (k, v) => disk.set(k, v),
    });
    const [a, b] = await verify([gain, gain]);
    expect(a).toEqual(b);
    expect(a!.holds).toBe(true);
    expect(searches).toBe(3);
    await verify([gain]);
    expect(searches).toBe(3);
    expect(disk.size).toBe(1);
    // A new process reads the disk verdict instead of searching again.
    let cold = 0;
    const again = claimVerifier({
      analyse: (f, o) => (cold++, engineLines(-900)(f, o)),
      read: async (k) => (disk.get(k) as never) ?? null,
    });
    expect((await again([gain]))[0]).toEqual(a);
    expect(cold).toBe(0);
  });

  it("degrades to unchecked when the engine fails and retries next time", async () => {
    let fail = true;
    const verify = claimVerifier({
      analyse: (f, o) => (fail ? Promise.reject(Error("no engine")) : engineLines(-900)(f, o)),
    });
    expect(await verify([gain])).toEqual([{ holds: null, reason: "unavailable" }]);
    fail = false;
    expect((await verify([gain]))[0]!.holds).toBe(true);
  });

  it("stops starting new searches after its time budget", async () => {
    const verify = claimVerifier({ analyse: engineLines(-900), budgetMs: -1 });
    expect(await verify([gain])).toEqual([{ holds: null, reason: "unavailable" }]);
  });

  it("keys verdicts by the whole claim", () => {
    expect(claimKey(gain)).not.toBe(claimKey({ ...gain, played: "e1d1" }));
  });
});

// Real Stockfish, bounded. Positions are built so the answer is not in doubt.
describe("with the local engine", () => {
  const verify = claimVerifier({ analyse: (f, o) => analysisEngine.analyse(f, o), budgetMs: 60_000 });
  it("confirms a real miss, refuses a claim when mate was played, and withdraws praise from a rook move that hangs the rook", async () => {
    try {
      const [queen, mated, rook, winning] = await verify([
        gain,
        { kind: "gain", fen: "6k1/5ppp/8/8/8/2n5/1B3PPP/3R2K1 w - - 0 1", played: "d1d8", proposed: "b2c3" },
        { kind: "found", fen: "6k1/5pp1/7p/8/4b3/8/5PPP/R5K1 w - - 0 1", played: "a1b1" },
        { kind: "found", fen: "6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1", played: "a1b1" },
      ]);
      expect(queen).toMatchObject({ holds: true, reason: "gain" });
      expect(mated).toMatchObject({ holds: false, reason: "same-won" });
      expect(rook).toMatchObject({ holds: false, reason: "harmful" });
      // Skipping a mate while still a rook up is the same result, so the praise stays.
      expect(winning).toMatchObject({ holds: true, reason: "sound", better: "a1a8" });
    } finally {
      await analysisEngine.close();
    }
  }, 60_000);
});
