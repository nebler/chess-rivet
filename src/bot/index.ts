import { createHash } from "node:crypto";
import { Chess, type Move } from "chess.js";
import { Effect } from "effect";
import type { BotInput, BotMove } from "../domain/types.ts";
import { createEngineService, type EvaluateRequest } from "../engines/service.ts";
import { DEFAULT_PINNED_PROFILE } from "../engines/profile.ts";
import { maiaPolicy } from "../engines/maia.ts";
import { createExploitScorer } from "./exploit.ts";
import { openingPreferences } from "./strategy.ts";

export type { BotInput, BotMove } from "../domain/types.ts";

export class BotError extends Error {
  override readonly name = "BotError";
}

function positionRequest(input: BotInput, board: Chess) {
  const replay = new Chess();
  try {
    for (const uci of input.history) replay.move(uci);
    if (replay.fen() === board.fen()) {
      return { fen: "startpos", history: input.history };
    }
  } catch {
    // Custom starting positions use the supplied current FEN.
  }
  return { fen: board.fen(), history: [] };
}

function policyPrior(policy: Map<string, number>, move: Move): number {
  const rookSquare = move.isKingsideCastle() ? "h" : "a";
  const castlingUci = move.from + rookSquare + move.from[1];
  return policy.get(move.lan) ??
    ((move.isKingsideCastle() || move.isQueensideCastle()) ? policy.get(castlingUci) : undefined) ??
    0;
}

export function policyRank(seed: string, { uci, prior }: { uci: string; prior: number }): number {
  const noise = createHash("sha256").update(seed).update("\0").update(uci).digest().readUInt32BE() / 2 ** 32;
  return (prior > 0 ? 0.35 + Math.sqrt(prior) * 0.3 : 0) + 0.3 * noise;
}

interface BotEvaluator {
  evaluate(request: EvaluateRequest): Promise<{ pv: readonly string[]; cp: number }>;
}

export function makeMoveChooser(engine?: BotEvaluator) {
  return (input: BotInput): Effect.Effect<BotMove, BotError> =>
    Effect.tryPromise({
      try: async (effectSignal) => {
        if (!Number.isFinite(input.deadlineMs) || input.deadlineMs <= Date.now()) {
          throw new BotError("Bot deadline expired");
        }
        const deadline = input.deadlineMs;
        const board = new Chess(input.fen);
        const legal = new Map(board.moves({ verbose: true }).map((move) => [move.lan, move]));
        if (board.isGameOver()) throw new BotError("Position is terminal");

        const position = positionRequest(input, board);
        const uciPosition = position.fen === "startpos" ? "startpos" : `fen ${position.fen}`;
        const history = position.history.length ? ` moves ${position.history.join(" ")}` : "";
        const ownedEngine = engine ? undefined : createEngineService();
        const controller = new AbortController();
        const signal = AbortSignal.any([effectSignal, controller.signal]);
        try {
          const evaluator = engine ?? ownedEngine!;
          const evaluate = (nodes: number, multiPv = 1, searchMove?: string, searchDeadline = deadline) =>
            evaluator.evaluate({
              ...position,
              lane: "judge",
              deadline: searchDeadline,
              signal,
              profile: { ...DEFAULT_PINNED_PROFILE, hashMb: 16, nodes, multiPv },
              searchMove,
            });

          const [policy, best] = await Promise.all([
            maiaPolicy(uciPosition + history, input.targetElo, Math.min(750, (deadline - Date.now()) / 3), signal),
            evaluate(24_000),
          ]);
          const bestUci = best.pv[0];
          if (!bestUci || !legal.has(bestUci) || !Number.isFinite(best.cp)) {
            throw new BotError("Stockfish returned no scored legal move");
          }

          const likely = [...legal.values()]
            .map((move) => ({ uci: move.lan, prior: policyPrior(policy, move) }))
            .filter(({ prior }) => prior > 0)
            .sort((a, b) => b.prior - a.prior || a.uci.localeCompare(b.uci))
            .slice(0, 5);
          const source = likely.length ? "maia" : "stockfish-limited";
          // Preserve time to return the verified best move if optional probes time out.
          const probeDeadline = Math.min(deadline - 150, Date.now() + 1_500);
          if (source === "stockfish-limited") {
            // The service exposes the last scored PV. Request each MultiPV width
            // separately to sample the other root moves without changing its API.
            const proposals = await Promise.allSettled(
              Array.from({ length: Math.min(5, legal.size) }, (_, rank) => evaluate(6_000, rank + 1, undefined, probeDeadline)),
            );
            proposals.forEach((result, rank) => {
              const uci = result.status === "fulfilled" ? result.value.pv[0] : undefined;
              if (uci && legal.has(uci) && !likely.some((entry) => entry.uci === uci)) {
                likely.push({ uci, prior: 1 / (rank + 1) });
              }
            });
          }
          const openingTargets = openingPreferences(input.style.openingTargets ?? [],
            board.turn() === "w" ? "black" : "white", position.fen === "startpos" ? position.history : null);
          const proposed = [...openingTargets.keys()].find((uci) =>
            legal.has(uci) && uci !== bestUci && !likely.some((entry) => entry.uci === uci));
          if (proposed) likely.push({ uci: proposed, prior: policyPrior(policy, legal.get(proposed)!) });
          if (!likely.some(({ uci }) => uci === bestUci)) likely.push({ uci: bestUci, prior: 0 });

          const probes = await Promise.allSettled(likely.map(async ({ uci, prior }) => {
            const result = uci === bestUci ? best : await evaluate(18_000, 1, uci, probeDeadline);
            if (result.pv[0] !== uci || !Number.isFinite(result.cp)) return [];
            return [{ uci, prior, safetyCp: result.cp, bestReply: result.pv[1] }];
          }));
          const scored = probes.flatMap((result) => result.status === "fulfilled" ? result.value : []);
          const bestCp = Math.max(...scored.map(({ safetyCp }) => safetyCp));
          const scoreExploit = createExploitScorer(board, input.style, openingTargets);
          const maxLoss = Math.max(35, Math.min(70, 70 - (input.targetElo - 1050) / 12));
          const safe = scored.filter(({ safetyCp }) => {
            if (bestCp >= 9_000 || bestCp <= -9_000) return bestCp - safetyCp <= 2;
            if (safetyCp <= -9_000) return false;
            // Keep a tighter margin around equal positions, where a pawn matters most.
            return bestCp - safetyCp <= maxLoss && !(bestCp >= 0 && safetyCp <= -60);
          });
          const candidates = safe.map(({ bestReply, ...candidate }) => ({
            ...candidate, ...scoreExploit(legal.get(candidate.uci)!, bestReply),
          }));
          // One point of exploit outweighs the full prior and seeded variation.
          const rank = (candidate: (typeof candidates)[number]) =>
            candidate.exploit + policyRank(input.seed, candidate);
          candidates.sort((a, b) => rank(b) - rank(a) || a.uci.localeCompare(b.uci));
          const chosen = candidates[0]!;
          if (Date.now() >= deadline) throw new BotError("Bot deadline expired");
          return {
            uci: chosen.uci,
            san: legal.get(chosen.uci)!.san,
            source,
            ...(chosen.reason && { reason: chosen.reason }),
            candidates: candidates.map(({ reason: _reason, ...candidate }) => candidate),
          };
        } finally {
          controller.abort();
          await ownedEngine?.close();
        }
      },
      catch: (cause) => cause instanceof BotError ? cause : new BotError("Unable to choose a bot move", { cause }),
    });
}

export const chooseMove = makeMoveChooser();

/** Reuses the Stockfish process across turns, with cold hash for each probe. */
export function createBotSession() {
  const engine = createEngineService();
  const pick = makeMoveChooser(engine);
  return {
    choose: (input: BotInput) => Effect.runPromise(pick(input)),
    close: () => engine.close(),
  };
}
