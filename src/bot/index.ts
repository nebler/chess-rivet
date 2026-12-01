import { createHash } from "node:crypto";
import { Chess, type Move, type PieceSymbol } from "chess.js";
import { Effect } from "effect";
import type { NemesisWeaknesses } from "../actors/nemesis/update.ts";
import type { BotInput, BotMove } from "../domain/types.ts";
import { createEngineService, type EvaluateRequest } from "../engines/service.ts";
import { DEFAULT_PINNED_PROFILE } from "../engines/profile.ts";
import { maiaPolicy } from "../engines/maia.ts";

export type { BotInput, BotMove } from "../domain/types.ts";

export class BotError extends Error {
  override readonly name = "BotError";
}

const pieceValue: Record<PieceSymbol, number> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 100 };

type BotStyle = BotInput["style"] & {
  weaknesses?: Pick<NemesisWeaknesses, "patterns">;
};

function exploitScore(move: Move, style: BotStyle): number {
  const board = new Chess(move.after);
  const opponent = board.turn();
  const pieces = board.board().flat().filter((piece) => piece !== null);
  const threats = pieces.filter((piece) =>
    piece.color === opponent && piece.type !== "k" &&
    board.attackers(piece.square, move.color).some((square) => {
      const attacker = board.get(square);
      return attacker && (
        pieceValue[attacker.type] < pieceValue[piece.type] ||
        !board.isAttacked(piece.square, opponent)
      );
    }),
  );
  const check = board.isCheck();
  const simplified = pieces.filter(({ type }) => type !== "k" && type !== "p").length <= 6;

  let score = (style.aggression ?? 0) * (check ? 0.1 : 0) + (style.aggression ?? 0) * Math.min(threats.length, 2) * 0.05;
  const targets = style.targetPatterns ?? Object.values(style.weaknesses?.patterns ?? {})
    .filter(({ gameCount }) => gameCount >= (style.minGamesForStyleChange ?? 2))
    .map(({ kind, gameCount }) => ({ kind, weight: Math.min(1, gameCount / 4) }));
  for (const target of targets) {
    switch (target.kind) {
      case "blunder":
      case "mistake":
        if (check || threats.length >= 2) score += target.weight / 2;
        break;
      case "missed-threat":
        if (check || threats.length > 0) score += target.weight;
        break;
      case "hung-material":
        if (threats.some(({ type }) => type !== "p")) score += target.weight;
        break;
      case "allowed-mate":
        if (check && board.moves().length <= 2) score += target.weight;
        break;
      case "thrown-win":
        if (simplified && move.isCapture()) score += target.weight;
        break;
    }
  }
  return score;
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

function seededNoise(seed: string, uci: string): number {
  return createHash("sha256").update(seed).update("\0").update(uci).digest().readUInt32BE() / 2 ** 32;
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
          const evaluate = (nodes: number, multiPv = 1, searchMove?: string) =>
            evaluator.evaluate({
              ...position,
              lane: "judge",
              deadline,
              signal,
              profile: { ...DEFAULT_PINNED_PROFILE, nodes, multiPv },
              searchMove,
            });

          const [policy, best] = await Promise.all([
            maiaPolicy(uciPosition + history, input.targetElo, Math.min(750, (deadline - Date.now()) / 3), signal),
            evaluate(24_000),
          ]);
          const bestUci = best.pv[0];
          if (!bestUci || !legal.has(bestUci)) throw new BotError("Stockfish returned no legal move");

          const likely = [...legal.values()]
            .map((move) => ({ uci: move.lan, prior: policyPrior(policy, move) }))
            .filter(({ prior }) => prior > 0)
            .sort((a, b) => b.prior - a.prior || a.uci.localeCompare(b.uci))
            .slice(0, 5);
          const source = likely.length ? "maia" : "stockfish-limited";
          if (source === "stockfish-limited") {
            // The service exposes the last scored PV. Request each MultiPV width
            // separately to sample the other root moves without changing its API.
            const proposals = await Promise.all(
              Array.from({ length: Math.min(5, legal.size) }, (_, rank) => evaluate(6_000, rank + 1)),
            );
            proposals.forEach(({ pv }, rank) => {
              const uci = pv[0];
              if (uci && legal.has(uci) && !likely.some((entry) => entry.uci === uci)) {
                likely.push({ uci, prior: 1 / (rank + 1) });
              }
            });
          }
          if (!likely.some(({ uci }) => uci === bestUci)) likely.push({ uci: bestUci, prior: 0 });

          const scored = await Promise.all(likely.map(async ({ uci, prior }) => ({
            uci,
            prior,
            safetyCp: uci === bestUci ? best.cp : (await evaluate(12_000, 1, uci)).cp,
            exploit: exploitScore(legal.get(uci)!, input.style),
          })));
          const bestCp = Math.max(...scored.map(({ safetyCp }) => safetyCp));
          const candidates = scored.filter(({ safetyCp }) =>
            bestCp - safetyCp <= 100 && (bestCp < -9_000 || safetyCp > -9_000),
          );
          // One point of exploit outweighs the full prior and seeded variation.
          const rank = ({ prior, uci, exploit }: (typeof candidates)[number]) =>
            exploit + (prior > 0 ? 0.35 + Math.sqrt(prior) * 0.3 : 0) +
            0.3 * seededNoise(input.seed, uci);
          candidates.sort((a, b) => rank(b) - rank(a) || a.uci.localeCompare(b.uci));
          const chosen = candidates[0]!;
          if (Date.now() >= deadline) throw new BotError("Bot deadline expired");
          return {
            uci: chosen.uci,
            san: legal.get(chosen.uci)!.san,
            source,
            candidates,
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
