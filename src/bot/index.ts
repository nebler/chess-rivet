import { createHash } from "node:crypto";
import { Chess, type Move } from "chess.js";
import { Effect, Semaphore } from "effect";
import type { BotInput, BotMove } from "../domain/types.ts";
import { createEngineService, type EvaluateRequest } from "../engines/service.ts";
import { prioritizeInteractiveEngineTurn } from "../engines/lane.ts";
import { DEFAULT_PINNED_PROFILE } from "../engines/profile.ts";
import type { EngineVariation } from "../engines/worker.ts";
import { maiaPolicy } from "../engines/maia.ts";
import { createExploitScorer } from "./exploit.ts";
import { openingPreferences } from "./strategy.ts";

export type { BotInput, BotMove } from "../domain/types.ts";

export class BotError extends Error {
  override readonly name = "BotError";
}

const MATE_SCORE = 9_000;
const SAFETY_RECHECK_NODES = 300_000;
const TACTICAL_RECHECK_NODES = 100_000;
// Without the human model the reply comes from Stockfish, which never errs. On a busy computer the
// model needs longer to start, so wait for it rather than turn into another opponent mid-game.
const MAIA_BUDGET_MS = 4_000;
/** Chess.com rating of the weakest human model. */
const MODEL_FLOOR = 600;
const MATCH_CONCURRENCY = 2;
const MATCH_QUEUE_LIMIT = 8;

function withinSafetyMargin(cp: number, bestCp: number, maxLoss: number): boolean {
  if (Math.abs(bestCp) >= MATE_SCORE) return bestCp - cp <= 2;
  return cp > -MATE_SCORE && bestCp - cp <= maxLoss && !(bestCp >= 0 && cp <= -60);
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

/**
 * The move a player of this strength makes here, drawn with the model's own chances. Everything
 * after it looks for a safe move that suits the owner; a safe move alone never blunders, and
 * then there is nothing to punish.
 *
 * The weakest model plays like about 600 on Chess.com. Below that `targetElo` spreads its choice over more
 * of the moves it considers, up to the ones it gives one chance in a hundred: weaker, but never senseless.
 */
export function humanMove(seed: string, moves: readonly { uci: string; prior: number }[], targetElo = MODEL_FLOOR): string | undefined {
  const spread = 1 + Math.max(0, MODEL_FLOOR - targetElo) / 500;
  const chances = moves.map(({ uci, prior }) => ({ uci, chance: spread > 1 && prior < 0.01 ? 0 : prior ** (1 / spread) }));
  const total = chances.reduce((sum, { chance }) => sum + chance, 0);
  if (!(total > 0)) return undefined;
  let left = total * createHash("sha256").update(seed).update("\0human").digest().readUInt32BE() / 2 ** 32;
  return chances.find(({ chance }) => (left -= chance) < 0)?.uci ?? chances.findLast(({ chance }) => chance > 0)?.uci;
}

interface BotEvaluator {
  evaluate(request: EvaluateRequest): Promise<Pick<EngineVariation, "cp" | "pv"> & { variations?: readonly EngineVariation[] }>;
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
          const evaluate = (
            searchNodes: number, options?: Pick<EvaluateRequest, "multiPv" | "searchMove" | "searchMoves" | "deadline">,
          ) => evaluator.evaluate({
            ...position,
            lane: "judge",
            deadline,
            signal,
            profile: { ...DEFAULT_PINNED_PROFILE, hashMb: 16 },
            searchNodes,
            ...options,
          });

          const [policy, best] = await Promise.all([
            maiaPolicy(uciPosition + history, input.targetElo, Math.min(MAIA_BUDGET_MS, (deadline - Date.now()) / 2), signal),
            evaluate(24_000),
          ]);
          const bestUci = best.pv[0];
          if (!bestUci || !legal.has(bestUci) || !Number.isFinite(best.cp)) {
            throw new BotError("Stockfish returned no scored legal move");
          }

          const human = [...legal.values()].map((move) => ({ uci: move.lan, prior: policyPrior(policy, move) }));
          const drawn = humanMove(input.seed, human, input.targetElo);
          const likely = human
            .filter(({ prior }) => prior > 0)
            .sort((a, b) => b.prior - a.prior || a.uci.localeCompare(b.uci))
            .slice(0, 5);
          const source = likely.length ? "maia" : "stockfish-limited";
          // Preserve time to return the verified best move if optional probes time out.
          const probeDeadline = Math.min(deadline - 150, Date.now() + 1_500);
          if (source === "stockfish-limited") {
            const proposals = await evaluate(18_000, {
              multiPv: Math.min(5, legal.size), deadline: probeDeadline,
            }).catch(() => undefined);
            (proposals?.variations ?? [proposals ?? best]).forEach(({ pv: [uci] }, rank) => {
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
          if (drawn && !likely.some(({ uci }) => uci === drawn)) likely.push(human.find(({ uci }) => uci === drawn)!);

          const scoreExploit = createExploitScorer(board, input.style, openingTargets);
          const ranked = likely.map((candidate) => ({
            ...candidate,
            policy: policyRank(input.seed, candidate),
            ...scoreExploit(legal.get(candidate.uci)!, candidate.uci === bestUci ? best.pv[1] : undefined),
          })).sort((a, b) => b.exploit + b.policy - a.exploit - a.policy || a.uci.localeCompare(b.uci));
          // Probe the front-runners first. Keep the strongest Stockfish move as an
          // anchor and the top policy move as a safe alternative when it qualifies.
          const neutral = ranked.reduce((above, next) => next.policy > above.policy ? next : above);
          const frontRunners = new Set([bestUci, neutral.uci, drawn, ...ranked.slice(0, 2).map(({ uci }) => uci)]);
          const needsReply = input.style.targetPatterns.some(({ exploit }) => exploit === "missed-fork");
          const shortlist = needsReply ? ranked : ranked.filter(({ uci }) => frontRunners.has(uci));

          const searchMoves = shortlist.filter(({ uci }) => uci !== bestUci).map(({ uci }) => uci);
          const probe = searchMoves.length
            ? await evaluate(15_000 * searchMoves.length, {
              searchMoves, multiPv: searchMoves.length, deadline: probeDeadline,
            }).catch(() => undefined)
            : undefined;
          const byMove = new Map((probe?.variations ?? (probe ? [probe] : []))
            .map((variation) => [variation.pv[0], variation]));
          const scored = shortlist.flatMap(({ uci, prior, exploit, reason, planId }) => {
            const result = uci === bestUci ? best : byMove.get(uci);
            if (!result || !Number.isFinite(result.cp)) return [];
            const strategy = needsReply ? scoreExploit(legal.get(uci)!, result.pv[1]) : { exploit, reason, planId };
            return [{ uci, prior, safetyCp: result.cp, ...strategy }];
          });
          const bestCp = Math.max(...scored.map(({ safetyCp }) => safetyCp));
          const maxLoss = Math.max(35, Math.min(70, 70 - (input.targetElo - 1050) / 12));
          // The human move is a mistake: play it, as that player would have.
          const slip = scored.find(({ uci }) => uci === drawn);
          if (slip && !withinSafetyMargin(slip.safetyCp, bestCp, maxLoss)) {
            if (Date.now() >= deadline) throw new BotError("Bot deadline expired");
            const { reason: _reason, planId: _planId, ...candidate } = slip;
            return { uci: slip.uci, san: legal.get(slip.uci)!.san, source, candidates: [candidate] };
          }
          let candidates = scored.filter(({ safetyCp }) => withinSafetyMargin(safetyCp, bestCp, maxLoss));
          // One point of exploit outweighs the full prior and seeded variation.
          const rank = (candidate: (typeof candidates)[number]) =>
            candidate.exploit + policyRank(input.seed, candidate);
          candidates.sort((a, b) => rank(b) - rank(a) || a.uci.localeCompare(b.uci));
          const anchor = scored.find(({ uci }) => uci === bestUci)!;
          let chosen = candidates[0]!;
          const move = legal.get(chosen.uci)!;
          const losing = Math.min(chosen.safetyCp, anchor.safetyCp) <= -300;
          const mate = Math.max(Math.abs(chosen.safetyCp), Math.abs(anchor.safetyCp)) >= MATE_SCORE;
          const nearCutoff = bestCp - chosen.safetyCp >= maxLoss - 15 || bestCp >= 0 && chosen.safetyCp <= -45;
          const tactical = board.isCheck() || move.captured || move.promotion || move.san.endsWith("+");
          if (chosen !== anchor && (losing || mate || tactical || nearCutoff)) {
            // MultiPV is a shortlist probe. Compare the selected move with the anchor
            // using two single-PV root searches with the same node budget.
            const safetyDeadline = Math.min(deadline - 150, Date.now() + 1_500);
            const nodes = losing || mate ? SAFETY_RECHECK_NODES : TACTICAL_RECHECK_NODES;
            const recheck = async (searchMove: string) => {
              const result = await evaluate(nodes, { searchMove, deadline: safetyDeadline })
                .catch(() => undefined);
              return result?.pv[0] === searchMove && Number.isFinite(result.cp) ? result.cp : undefined;
            };
            const [anchorCp, chosenCp] = await Promise.all([recheck(bestUci), recheck(chosen.uci)]);
            if (anchorCp !== undefined) anchor.safetyCp = anchorCp;
            let rejected: typeof chosen | undefined;
            if (chosenCp === undefined || anchorCp === undefined || !withinSafetyMargin(chosenCp, anchorCp, maxLoss)) {
              rejected = chosen;
              chosen = anchor;
            } else {
              chosen.safetyCp = chosenCp;
            }
            const limit = Math.max(anchor.safetyCp, chosen.safetyCp);
            candidates = [chosen, ...candidates.filter((candidate) =>
              candidate !== chosen && candidate !== rejected && withinSafetyMargin(candidate.safetyCp, limit, maxLoss))];
          }
          if (Date.now() >= deadline) throw new BotError("Bot deadline expired");
          return {
            uci: chosen.uci,
            san: legal.get(chosen.uci)!.san,
            source,
            ...(chosen.reason && chosen.planId && { reason: chosen.reason, planId: chosen.planId }),
            candidates: candidates.map(({ reason: _reason, planId: _planId, ...candidate }) => candidate),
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

/** Bounds whole move selections so both Stockfish and Maia share the same admission limit. */
export function createBotSession() {
  const engine = createEngineService({ lanes: { judge: { concurrency: MATCH_CONCURRENCY } } });
  const pick = makeMoveChooser(engine);
  const slots = Semaphore.makeUnsafe(MATCH_CONCURRENCY);
  const shutdown = new AbortController();
  let pending = 0;
  return {
    async choose(input: BotInput) {
      const remaining = Math.ceil(input.deadlineMs - Date.now());
      if (!Number.isFinite(remaining) || remaining <= 0) throw new BotError("Bot deadline expired");
      if (shutdown.signal.aborted) throw new BotError("Bot session closed");
      if (pending >= MATCH_CONCURRENCY + MATCH_QUEUE_LIMIT) throw new BotError("Bot move queue is full");
      pending++;
      const releasePriority = prioritizeInteractiveEngineTurn(input.deadlineMs);
      try {
        const signal = AbortSignal.any([shutdown.signal, AbortSignal.timeout(remaining)]);
        return await Effect.runPromise(slots.withPermits(1)(pick(input)), { signal });
      } finally {
        releasePriority();
        pending--;
      }
    },
    close() {
      shutdown.abort();
      return engine.close();
    },
  };
}
