import { createHash } from "node:crypto";
import {
  CHECK_NODES, checkClaim, claimKey, unavailable,
  type ClaimCheck, type Search, type TacticClaim,
} from "../../domain/tactic-check.ts";
import type { Line as EngineLine } from "./engine.ts";

export interface ClaimVerifierOptions {
  /** Bounded engine search. Defaults are wired in createBankHttpHandler. */
  readonly analyse: (fen: string, options: { nodes: number; searchMoves?: readonly string[]; background: () => boolean }) => Promise<readonly EngineLine[]>;
  /** Optional durable cache. Failures are ignored. */
  readonly read?: (key: string) => Promise<ClaimCheck | null>;
  readonly store?: (key: string, value: ClaimCheck) => Promise<unknown>;
  /** Stamp for the engine binary, part of the cache key. */
  readonly stamp?: unknown;
  readonly nodes?: number;
  /** Stop starting new claims after this long; the rest come back unchecked. */
  readonly budgetMs?: number;
  readonly memory?: number;
}

/**
 * Verify generated tactical claims with short Stockfish searches.
 * One request runs at a time, so a long history can never flood the engine;
 * identical claims share one search, and verdicts are cached in memory and on disk.
 * Engine failures come back as `unavailable` and are never cached.
 */
export function claimVerifier(options: ClaimVerifierOptions) {
  const memory = new Map<string, ClaimCheck>();
  const limit = options.memory ?? 4000;
  const nodes = options.nodes ?? CHECK_NODES;
  let queue: Promise<unknown> = Promise.resolve();
  const search: Search = async (fen, searchMoves) => {
    const [line] = await options.analyse(fen, { nodes, background: () => true, ...(searchMoves && { searchMoves }) });
    return line ? { move: line.move, cp: line.cp, mate: line.mate, pv: line.pv } : null;
  };
  const hash = (claim: TacticClaim) =>
    "claim-" + createHash("sha256").update(JSON.stringify([claimKey(claim), nodes, options.stamp ?? null])).digest("hex");
  function remember(key: string, value: ClaimCheck) {
    memory.delete(key);
    memory.set(key, value);
    if (memory.size > limit) memory.delete(memory.keys().next().value!);
  }
  async function one(claim: TacticClaim, deadline: number): Promise<ClaimCheck> {
    const key = hash(claim);
    const hit = memory.get(key);
    if (hit) return remember(key, hit), hit;
    const stored = await options.read?.(key).catch(() => null);
    if (stored && typeof stored.holds === "boolean") return remember(key, stored), stored;
    if (Date.now() > deadline) return unavailable;
    try {
      const result = await checkClaim(claim, search);
      remember(key, result);
      await options.store?.(key, result).catch(() => undefined);
      return result;
    } catch {
      return unavailable;
    }
  }
  return function verify(claims: readonly TacticClaim[]): Promise<ClaimCheck[]> {
    const run = queue.then(async () => {
      const deadline = Date.now() + (options.budgetMs ?? 20_000);
      const seen = new Map<string, Promise<ClaimCheck>>();
      const out: ClaimCheck[] = [];
      for (const claim of claims) {
        const key = claimKey(claim);
        let p = seen.get(key);
        if (!p) seen.set(key, (p = one(claim, deadline)));
        out.push(await p);
      }
      return out;
    });
    queue = run.catch(() => undefined);
    return run;
  };
}
