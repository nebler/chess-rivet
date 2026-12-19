import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { claimKey, type ClaimCheck } from "../../src/domain/tactic-check.ts";
import type { Occurrence } from "../../src/web/coach/insight.ts";
import type { Evidence } from "../../src/web/coach/scan.ts";
import { claimOf, coverage, loadChecks, settle, settleItem, verifyHistory } from "../../src/web/coach/verify.ts";
import { groupSpots } from "../../src/web/coach/personal.ts";

const FEN = "4k3/8/8/3q4/8/2N5/8/4K3 w - - 0 1";
function item(over: Partial<Occurrence>): Occurrence {
  return {
    concept: "free-piece", ply: 10, fen: FEN, title: "A free queen was there", question: "?", answers: ["d5"],
    hint: "", why: "Possible: Nxd5 was there.", habit: "", outcome: "missed", id: "spot:x:a:10",
    played: "Kf2", recorded: 0, alternative: "Kf2", steps: [{ san: "Nxd5", text: "", marks: [] }],
    ...over,
  };
}
const free = item({});
const landed = item({
  concept: "moved-into-attack", title: "The knight landed where it could be taken", played: "Ne4",
  steps: [{ san: "Ne4", text: "", marks: [] }, { san: "Qxe4", text: "", marks: [] }],
});
const rook = item({
  concept: "rook-open-file", outcome: "found", title: "The rook took a file with no pawns",
  fen: "6k1/5pp1/7p/8/4b3/8/5PPP/R5K1 w - - 0 1", played: "Rb1", steps: [{ san: "Rb1", text: "", marks: [] }],
});
const mate = item({ concept: "mate-in-one", title: "Close every escape" });
const ending = item({ concept: "unstoppable-pawn", title: "Race to promotion" });
const game = (insights: Occurrence[], gameId = "g1"): Evidence =>
  ({ insights, gameId, pgnHash: "a", timeClass: "blitz", result: "loss", opponent: "x", rated: true, storm: null, ending: null, mate: null });
const yes = (over: Partial<ClaimCheck> = {}): ClaimCheck => ({ holds: true, reason: "gain", better: "c3d5", cost: 900, played: { cp: -900, mate: null }, alternative: { cp: 0, mate: null }, ...over });

describe("claims from generated tactics", () => {
  it("builds the exact move comparison for each kind and none for mates, endings or plans", () => {
    expect(claimOf(free)).toEqual({ kind: "gain", fen: FEN, played: "e1f2", proposed: "c3d5" });
    expect(claimOf(landed)).toEqual({ kind: "loss", fen: FEN, played: "c3e4", reply: "d5e4" });
    expect(claimOf(rook)).toEqual({ kind: "found", fen: rook.fen, played: "a1b1" });
    expect(claimOf(mate)).toBeNull();
    expect(claimOf(ending)).toBeNull();
  });
});

describe("settling outcomes", () => {
  it("shows an unchecked tactical miss as a neutral example, and counts it only once the engine confirms it", () => {
    const pending = settleItem(free, new Map(), "checking");
    expect(pending).toMatchObject({ outcome: "example", title: "Spot a loose piece", check: { counted: false } });
    expect(pending.check!.text).toMatch(/Not checked with the engine yet/);
    expect(settleItem(free, new Map(), "unavailable").check!.text).toMatch(/isn’t available/);
    const confirmed = settleItem(free, new Map([[claimKey(claimOf(free)!), yes()]]), "ready");
    expect(confirmed).toMatchObject({ outcome: "missed", title: free.title, check: { counted: true } });
    expect(confirmed.check!.text).toBe("Engine check: Nxd5 left you in a much stronger position than Kf2.");
  });

  it("explains each refusal in plain words without engine scores", () => {
    const text = (c: ClaimCheck, i = free) => settleItem(i, new Map([[claimKey(claimOf(i)!), c]]), "ready");
    const won = text(yes({ holds: false, reason: "same-won", cost: 0, played: { cp: 9995, mate: 3 } }));
    expect(won.outcome).toBe("example");
    expect(won.check!.text).toMatch(/clearly winning after either move/);
    expect(text(yes({ holds: false, reason: "close", cost: 60 })).check!.text).toMatch(/nearly as good as Nxd5/);
    expect(text(yes({ holds: false, reason: "close", cost: 0 })).check!.text).toMatch(/at least as good/);
    // A large gap that left the same side ahead must not be described as "nearly as good".
    const ahead = text(yes({ holds: false, reason: "close", cost: 384, played: { cp: 574, mate: null } }));
    expect(ahead.check!.text).toBe("Engine check: Stockfish prefers Nxd5, but you stayed ahead either way, so this isn’t counted as a miss.");
    const behind = text(yes({ holds: false, reason: "close", better: "e1f1", cost: 301, played: { cp: -889, mate: null } }), landed);
    expect(behind.check!.text).not.toMatch(/enough back/);
    expect(behind.check!.text).toMatch(/in trouble either way/);
    expect(text(yes({ holds: false, reason: "same-lost" })).check!.text).toMatch(/already lost either way/);
    const unrelated = text(yes({ holds: false, reason: "unrelated", better: "e1d1", engineReply: "d5a5" }), landed);
    expect(unrelated.check!.text).toContain("Stockfish would reply Qa5");
    expect(text(yes({other:"e1f1"})).check!.text).toContain("Kf1 also worked");
    expect(unrelated.check!.text).toMatch(/not mainly because of Qxe4/);
    expect(text(yes({ holds: false, reason: "close", better: "e1f1", cost: 60 }), landed).check!.text).toMatch(/little difference/);
    const punished = text(yes({ reason: "punished", better: "e1f1", cost: 320 }), landed);
    expect(punished).toMatchObject({ outcome: "missed" });
    expect(punished.check!.text).toBe("After Ne4, Qxe4+ takes your knight. Stockfish prefers Kf1 for the position overall.");
    const mateMiss = text(yes({reason:"punished", better:"e1f1", alternative:{cp:9995,mate:5}}), landed);
    expect(mateMiss.check!.text).toContain("forced checkmate with Kf1");
    const mated = text(yes({ played: { cp: -9998, mate: -2 }, alternative: { cp: -50, mate: null } }));
    expect(mated.check!.text).toMatch(/could force checkmate/);
    for (const c of [won, punished, mated]) expect(c.check!.text).not.toMatch(/cp|centipawn|\d{3}/);
  });

  it("withdraws praise from a harmful found move, including rook files, and leaves unchecked finds neutral", () => {
    expect(settleItem(rook, new Map(), "checking").outcome).toBe("example");
    const harmful = settleItem(rook, new Map([[claimKey(claimOf(rook)!), yes({ holds: false, reason: "harmful", better: "a1a8", cost: 350 })]]), "ready");
    expect(harmful).toMatchObject({ outcome: "example", title: "Find an open file", check: { counted: false } });
    expect(harmful.check!.text).toBe("Engine check: Ra8+ left you in a much stronger position than Rb1. Try comparing the replies.");
    const sound = settleItem(rook, new Map([[claimKey(claimOf(rook)!), yes({ reason: "sound", better: "a1a8", cost: 40 })]]), "ready");
    expect(sound).toMatchObject({ outcome: "found", check: { counted: true } });
  });

  it("preserves mates and non-tactical examples and only counts confirmed misses on the shelf", () => {
    const games = [game([free, mate, ending]), game([{ ...free, id: "spot:x:b:10" }], "g2")];
    const settled = settle(games, new Map(), "checking");
    expect(settled[0]!.insights[1]).toBe(mate);
    expect(settled[0]!.insights[2]).toBe(ending);
    const freeGroup = groupSpots(settled, new Map()).find((g) => g[0]!.item.concept === "free-piece")!;
    expect(freeGroup.filter((s) => s.item.outcome === "missed")).toHaveLength(0);
    const checks = new Map([[claimKey(claimOf(free)!), yes()]]);
    expect(coverage(games, checks)).toEqual({ total: 1, checked: 1, misses: 1 });
    expect(settle(games, checks, "ready").flatMap((g) => g.insights).filter((i) => i.outcome === "missed")).toHaveLength(4);
  });
});

describe("verifyHistory", () => {
  const store = new Map<string, string>();
  beforeEach(() => {
    store.clear();
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    };
  });
  afterEach(() => {
    delete (globalThis as { localStorage?: unknown }).localStorage;
  });
  const credentials = { player: "me", token: "t" };
  const many = Array.from({ length: 20 }, (_, n) =>
    game([item({ id: "spot:x:" + n + ":1", fen: `4k3/8/8/3q4/8/2N5/8/4K3 w - - 0 ${n + 1}` })], "g" + n));

  it("sends small batches up to a budget, caches verdicts and skips them next visit", async () => {
    const sizes: number[] = [];
    const fetcher = (async (_url: string, init: RequestInit) => {
      const { claims } = JSON.parse(init.body as string);
      sizes.push(claims.length);
      return new Response(JSON.stringify({ checks: claims.map(() => yes()) }));
    }) as typeof fetch;
    const checks = new Map<string, ClaimCheck>();
    let updates = 0;
    expect(await verifyHistory({ credentials, games: many, checks, budget: 14, fetcher, onUpdate: () => updates++ })).toBe("ready");
    expect(sizes).toEqual([6, 6, 2]);
    expect(updates).toBe(3);
    const reloaded = await loadChecks("me");
    expect(reloaded.size).toBe(14);
    sizes.length = 0;
    await verifyHistory({ credentials, games: many, checks: reloaded, budget: 100, fetcher });
    expect(sizes).toEqual([6]);
  });

  it("keeps earlier checks after the old 1500-verdict cutoff", async () => {
    const checks = new Map(Array.from({length: 1600}, (_, n) => [String(n), yes()] as const));
    const fetcher = (async () => new Response(JSON.stringify({checks:[yes()]}))) as typeof fetch;
    await verifyHistory({credentials, games: many, checks, budget: 1, fetcher});
    expect((await loadChecks("me")).size).toBe(1601);
  });

  it("stops quietly and caches nothing when the server or engine is unavailable", async () => {
    const down = (async () => { throw Error("offline"); }) as typeof fetch;
    const checks = new Map<string, ClaimCheck>();
    expect(await verifyHistory({ credentials, games: many, checks, fetcher: down })).toBe("unavailable");
    let calls = 0;
    const noEngine = (async (_u: string, init: RequestInit) => {
      calls++;
      const { claims } = JSON.parse(init.body as string);
      return new Response(JSON.stringify({ checks: claims.map(() => ({ holds: null, reason: "unavailable" })) }));
    }) as typeof fetch;
    expect(await verifyHistory({ credentials, games: many, checks, fetcher: noEngine })).toBe("unavailable");
    expect(calls).toBe(1);
    expect(checks.size).toBe(0);
    expect(store.size).toBe(0);
  });
});

it("removes refuted tactical drills without turning them into scored square quizzes", () => {
  const drill = {setup: [], source: "game", title: "Win material", explain: {},
    decision: {kind: "move", question: "Capture", cue: "Look", answers: ["Nxd5"]}} satisfies NonNullable<Occurrence["drill"]>;
  const source = game([{...free, drill}, mate]);
  for (const reason of ["same-won", "best", "unrelated"] as const) {
    const checks = new Map([[claimKey(claimOf(free)!), yes({holds: false, reason})]]);
    expect(settle([source], checks, "ready")[0]!.insights).toEqual([mate]);
    expect(coverage([source], checks).checked).toBe(1);
  }
});
