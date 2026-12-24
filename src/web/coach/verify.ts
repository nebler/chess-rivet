import { Chess } from "chess.js";
import { saveChecks } from "./check-store.ts";
export { loadChecks } from "./check-store.ts";
import { MARGIN, MAX_CLAIMS, claimKey, type ClaimCheck, type Score, type TacticClaim } from "../../domain/tactic-check.ts";
import type { Credentials } from "../games/api.ts";
import type { Occurrence } from "./insight.ts";
import type { Evidence } from "./scan.ts";
import { topic } from "./personal.ts";

// Concepts whose claim is about material won or lost. Mates, endings and
// plans make no material claim and are never re-graded here.
const GAIN = new Set(["free-piece", "forking-check"]);
const LOSS = new Set(["moved-into-attack", "abandoned-guard", "left-hanging"]);
const FOUND = new Set(["free-piece", "forking-check", "doubled-rooks", "rook-open-file", "create-passed-pawn", "seventh-rank"]);

const claims = new WeakMap<Occurrence, TacticClaim | null>();
/** The engine-testable statement behind a generated tactic, or null when it makes none. */
export function claimOf(item: Occurrence): TacticClaim | null {
  if (claims.has(item)) return claims.get(item)!;
  let claim: TacticClaim | null = null;
  try {
    const board = new Chess(item.fen);
    const played = board.move(item.played).lan;
    if (item.outcome === "missed" && GAIN.has(item.concept)) {
      const proposed = new Chess(item.fen).move(item.steps[0]!.san).lan;
      if (proposed !== played) claim = { kind: "gain", fen: item.fen, played, proposed };
    } else if (item.outcome === "missed" && LOSS.has(item.concept) && item.steps[0]?.san === item.played) {
      const after = new Chess(item.fen);
      after.move(item.played);
      claim = { kind: "loss", fen: item.fen, played, reply: after.move(item.steps[1]!.san).lan };
    } else if (item.outcome === "found" && FOUND.has(item.concept)) {
      claim = { kind: "found", fen: item.fen, played };
    }
  } catch {
    claim = null;
  }
  claims.set(item, claim);
  return claim;
}

export type EngineState = "checking" | "ready" | "unavailable";

function san(fen: string, uci: string | undefined) {
  if (!uci) return null;
  try {
    return new Chess(fen).move(uci).san;
  } catch {
    return null;
  }
}

function captureFact(item: Occurrence) {
  const pos = new Chess(item.fen);
  pos.move(item.played);
  const move = pos.move(item.steps[1]!.san);
  const names = { p: "pawn", n: "knight", b: "bishop", r: "rook", q: "queen", k: "king" };
  return move.captured ? move.san + " takes your " + names[move.captured] + "." : move.san + ".";
}

const mating = (s?: Score) => !!s?.mate && s.mate > 0;
const mated = (s?: Score) => !!s?.mate && s.mate < 0;

/** Plain-language engine evidence. Never shows raw engine scores. */
export function explain(item: Occurrence, claim: TacticClaim, check: ClaimCheck | undefined, state: EngineState) {
  const played = item.played;
  if (!check || check.holds === null)
    return claim.kind === "found"
      ? "This shows a pattern in your game. The engine hasn’t checked whether the move was good."
      : state === "unavailable"
        ? "The engine check isn’t available right now, so this isn’t counted as a miss yet."
        : "Not checked with the engine yet, so this isn’t counted as a miss yet.";
  if (claim.kind === "found" && check.holds)
    return check.reason === "best" ? "Stockfish also chose " + played + "." : "The engine found no clear improvement over " + played + ".";
  const better = san(item.fen, check.better) ?? "the engine’s move";
  const { alternative: a, played: p, cost = 0 } = check;
  const prefix = "Engine check: ";
  if (claim.kind === "found") {
    if (mating(a) && !mating(p)) return prefix + better + " had a forced checkmate instead, so " + played + " isn’t counted as a good move here.";
    if (mated(p)) return prefix + "after " + played + " the opponent had a forced checkmate, so it isn’t counted as a good move here.";
    return prefix + better + " left you in a much stronger position than " + played + ". Try comparing the replies.";
  }
  if (check.holds) {
    if (claim.kind === "gain") {
      if (mating(a) && !mating(p)) return prefix + better + " led to a forced checkmate. " + played + " did not.";
      if (mated(p)) return prefix + "after " + played + " the opponent could force checkmate. " + better + " avoided that.";
      const other = san(item.fen, check.other);
      return prefix + better + " left you in a much stronger position than " + played + "." +
        (other ? " " + other + " also worked better than " + played + "." : "");
    }
    const reply = item.steps[1]?.san ?? "the capture";
    if (mated(p)) return prefix + "after " + played + ", " + reply + " starts a line where you get checkmated. " + better + " avoided it.";
    const fact = "After " + played + ", " + captureFact(item);
    if (mating(a)) return fact + " You could have forced checkmate with " + better + " instead.";
    return fact + " Stockfish prefers " + better + " for the position overall.";
  }
  const verb = claim.kind === "gain" ? "a miss" : "a mistake";
  switch (check.reason) {
    case "same-won":
      return prefix + "you were clearly winning after either move, so this isn’t counted as " + verb + ".";
    case "same-lost":
      return prefix + "the position was already lost either way, so this isn’t counted as " + verb + ".";
    case "best":
      return prefix + played + " was the engine’s own choice, so this isn’t counted as " + verb + ".";
    case "unrelated": {
      const after = new Chess(item.fen);
      after.move(played);
      const response = san(after.fen(), check.engineReply);
      return prefix + played + " was worse than " + better + ", but not mainly because of " +
        (item.steps[1]?.san ?? "this capture") + "." +
        (response ? " Stockfish would reply " + response + " to " + played + "." : "");
    }
    default: {
      if (cost >= MARGIN) {
        // A real difference that did not change who was better: say so, not "nearly as good".
        const standing = (p?.cp ?? 0) >= 0 ? "you stayed ahead either way" : "you were in trouble either way";
        return prefix + "Stockfish prefers " + better + ", but " + standing + ", so this isn’t counted as " + verb + ".";
      }
      if (claim.kind === "gain")
        return cost === 0
          ? prefix + played + " was at least as good as " + better + ", so this isn’t counted as a miss."
          : prefix + played + " was nearly as good as " + better + " (about a pawn or less apart), so this isn’t counted as a miss.";
      return prefix + "the piece could be taken, but the engine found little difference between " + played + " and " + better + ". This isn’t counted as a mistake.";
    }
  }
}

/** Only an engine-confirmed tactical miss counts as missed. Harmful finds lose their praise. */
export function settleItem(item: Occurrence, checks: ReadonlyMap<string, ClaimCheck>, state: EngineState): Occurrence {
  const claim = claimOf(item);
  if (!claim) return item;
  const check = checks.get(claimKey(claim));
  const text = explain(item, claim, check, state);
  if (claim.kind === "found") {
    if (!check?.holds) return { ...item, outcome: "example", title: topic(item), check: { counted: false, text: text! } };
    return text ? { ...item, check: { counted: true, text } } : item;
  }
  if (check?.holds) return { ...item, check: { counted: true, text: text! } };
  return { ...item, outcome: "example", title: topic(item), check: { counted: false, text: text! } };
}

const settled = new WeakMap<Occurrence, { check: ClaimCheck | undefined; state: EngineState; item: Occurrence }>();
function cachedItem(item: Occurrence, checks: ReadonlyMap<string, ClaimCheck>, state: EngineState) {
  const claim = claimOf(item);
  if (!claim) return item;
  const check = checks.get(claimKey(claim));
  const cached = settled.get(item);
  if (cached && cached.check === check && (check || cached.state === state)) return cached.item;
  const result = settleItem(item, checks, state);
  settled.set(item, { check, state, item: result });
  return result;
}

export function settle(games: Evidence[], checks: ReadonlyMap<string, ClaimCheck>, state: EngineState): Evidence[] {
  return games.map((g) => {
    // A rejected claim must not reappear as a scored drill or a fallback
    // square quiz. Keep the original in raw history for engine coverage.
    const insights = g.insights.filter((i) => {
      if (!i.drill) return true;
      const claim = claimOf(i);
      return !claim || checks.get(claimKey(claim))?.holds !== false;
    }).map((i) => cachedItem(i, checks, state));
    if (insights.length !== g.insights.length) return { ...g, insights };
    return insights.some((i, n) => i !== g.insights[n]) ? { ...g, insights } : g;
  });
}

/** How many tactical claims exist, how many the engine has checked, and how many it confirmed as misses. */
export function coverage(games: Evidence[], checks: ReadonlyMap<string, ClaimCheck>) {
  let total = 0,
    checked = 0,
    misses = 0;
  const seen = new Set<string>();
  for (const g of games)
    for (const i of g.insights) {
      const c = claimOf(i);
      if (!c) continue;
      const key = claimKey(c);
      if (seen.has(key)) continue;
      seen.add(key);
      total++;
      const v = checks.get(key);
      if (v && v.holds !== null) {
        checked++;
        if (v.holds && c.kind !== "found") misses++;
      }
    }
  return { total, checked, misses };
}

export interface VerifyOptions {
  credentials: Credentials;
  games: Evidence[];
  checks: Map<string, ClaimCheck>;
  /** Claims checked per page visit. The rest wait for a later visit. */
  budget?: number;
  onUpdate?: () => void;
  fetcher?: typeof fetch;
}

/**
 * Check the most useful unverified claims in small batches, after the history
 * has rendered. Misses first, then Blitz, then newest. Stops quietly when the
 * engine or server is unavailable.
 */
export async function verifyHistory(o: VerifyOptions): Promise<EngineState> {
  const fetcher = o.fetcher ?? fetch;
  const pending = new Map<string, { claim: TacticClaim; miss: boolean; blitz: boolean; order: number }>();
  let order = 0;
  for (const g of o.games)
    for (const i of g.insights) {
      const claim = claimOf(i);
      if (!claim) continue;
      const key = claimKey(claim);
      if (o.checks.has(key) || pending.has(key)) continue;
      pending.set(key, { claim, miss: claim.kind !== "found", blitz: g.timeClass === "blitz", order: order++ });
    }
  const queue = [...pending.values()]
    .sort((a, b) => Number(b.miss) - Number(a.miss) || Number(b.blitz) - Number(a.blitz) || a.order - b.order)
    .slice(0, o.budget ?? 48)
    .map((p) => p.claim);
  const url = "/api/players/" + encodeURIComponent(o.credentials.player) + "/coach/verify";
  const size = Math.min(6, MAX_CLAIMS);
  for (let start = 0; start < queue.length; start += size) {
    const batch = queue.slice(start, start + size);
    let checks: ClaimCheck[];
    try {
      const response = await fetcher(url, {
        method: "POST",
        headers: { authorization: "Bearer " + o.credentials.token, "content-type": "application/json" },
        body: JSON.stringify({ claims: batch }),
        signal: AbortSignal.timeout(60_000),
      });
      if (!response.ok) return "unavailable";
      checks = ((await response.json()) as { checks: ClaimCheck[] }).checks;
      if (!Array.isArray(checks) || checks.length !== batch.length) return "unavailable";
    } catch {
      return "unavailable";
    }
    const fresh: [string, ClaimCheck][] = [];
    batch.forEach((claim, n) => {
      const c = checks[n];
      if (c && typeof c.holds === "boolean") {
        o.checks.set(claimKey(claim), c);
        fresh.push([claimKey(claim), c]);
      }
    });
    if (!fresh.length) return "unavailable";
    await saveChecks(o.credentials.player, fresh, o.checks);
    o.onUpdate?.();
  }
  return "ready";
}

/** A material exercise asks a narrower question than "is this a good move?". */
export async function checkPracticeMove(credentials: Credentials, fen: string, played: string) {
  const claim: TacticClaim = { kind: "found", fen, played };
  try {
    const response = await fetch("/api/players/" + encodeURIComponent(credentials.player) + "/coach/verify", {
      method: "POST",
      headers: { authorization: "Bearer " + credentials.token, "content-type": "application/json" },
      body: JSON.stringify({ claims: [claim] }),
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) return null;
    const [check] = (await response.json()).checks as ClaimCheck[];
    if (typeof check?.holds !== "boolean") return null;
    const board = new Chess(fen);
    board.move(played);
    const reply = san(board.fen(), check.engineReply);
    const better = san(fen, check.better);
    if (check.holds) return { text: "Stockfish found no clear improvement.", reply: null, harmful: false, better: null };
    if (!better) return null;
    return {
      harmful: true,
      better,
      text: (reply ? "Watch out for " + reply + ". " : "") + "Stockfish prefers " + better + ".",
      reply,
    };
  } catch {
    return null;
  }
}
