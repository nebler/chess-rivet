import { Chess, type Move, type PieceSymbol } from "chess.js";
import { behaviors } from "../../bot/strategy.ts";
import { captureExchange } from "../../domain/threats.ts";
import type { MatchState } from "../../domain/types.ts";
import type { Arrow } from "../Board.ts";

const pieceName = { p: "pawn", n: "knight", b: "bishop", r: "rook", q: "queen", k: "king" };
const value: Record<PieceSymbol, number> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: Infinity };
const loosePiecePlans = new Map<string, string>([
  [behaviors.hangingPiece, "Look for easy captures"],
  [behaviors["hung-material"], "Attack pieces that are easy to take"],
]);

const otherPlanLabels = new Map<string, string>([
  [behaviors["time-pressure"], "Give checks and threaten several pieces"],
  [behaviors["missed-threat"], "Give checks and look for easy captures"],
  [behaviors.blunder, "Give checks and attack unguarded pieces"],
  [behaviors["allowed-mate"], "Give checks that are hard to escape"],
  [behaviors["missed-capture"], "Leave you a capture to spot"],
  [behaviors["missed-fork"], "Leave you a chance to attack two pieces at once"],
  [behaviors.discoveredAttack, "Move one piece to open an attack by another"],
]);

export const plainPlan = (plan: string) => loosePiecePlans.get(plan) ?? otherPlanLabels.get(plan) ?? plan;

function evidence(board: Chess, move: Move, taken: boolean) {
  if (!move.captured || move.isEnPassant() || move.isPromotion()) return null;
  const target = board.get(move.to);
  if (!target) return null;
  const piece = pieceName[move.captured];
  const unguarded = !board.isAttacked(move.to, target.color);
  if (!unguarded && (value[move.piece] >= value[move.captured] || captureExchange(board, move) <= 0)) return null;
  return unguarded ? `Your ${piece} on ${move.to} ${taken ? "had" : "has"} no guard.`
    : `Its ${pieceName[move.piece]} ${taken ? "took" : "attacks"} your ${piece} on ${move.to}.`;
}

export function planHit(match: MatchState, plan: string): { arrow: Arrow; caption: string } | null {
  const reply = match.history.at(-1);
  const id = reply?.decision?.planId ?? match.plan?.id;
  if (reply?.by !== "bot" || (id ? id !== "hung-material" && id !== "hangingPiece" : !loosePiecePlans.has(plan))) return null;

  // Match snapshots contain the final position and the move list. Verify the replay
  // before using it as evidence, since a match can also start from a custom position.
  const board = new Chess();
  let move: Move;
  try {
    for (const previous of match.history.slice(0, -1)) board.move(previous.uci);
    move = board.move(reply.uci);
  } catch {
    return null;
  }
  if (board.fen() !== match.fen) return null;

  if (move.captured) {
    const before = new Chess(move.before);
    const caption = evidence(before, move, true);
    if (caption) return { arrow: { from: move.from, to: move.to, tone: "bad" }, caption };
  }
  if ((id ? id !== "hung-material" : plan !== behaviors["hung-material"]) || board.inCheck() || board.isGameOver()) return null;

  // Give the bot a hypothetical next turn to identify legal direct captures.
  // Skip attacks that the same piece already had before its move.
  const fen = board.fen().split(" ");
  fen[1] = move.color;
  fen[3] = "-";
  const next = new Chess(fen.join(" "));
  const before = new Chess(move.before);
  for (const threat of next.moves({ square: move.to, verbose: true })) {
    if (before.attackers(threat.to, move.color).includes(move.from)) continue;
    const caption = evidence(next, threat, false);
    if (caption) return { arrow: { from: threat.from, to: threat.to, tone: "bad" }, caption };
  }
  return null;
}
