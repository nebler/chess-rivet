import { Chess, type Move, type PieceSymbol } from "chess.js";
import { captureExchange } from "../../domain/threats.ts";
import type { MatchState } from "../../domain/types.ts";
import type { Arrow } from "../Board.ts";

const pieceName = { p: "pawn", n: "knight", b: "bishop", r: "rook", q: "queen", k: "king" };
const value: Record<PieceSymbol, number> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
// Only what is already done on the board. A threat, or a piece left for you to take, stays unsaid until
// you have moved: finding it is the practice.
const done = new Map<string, string>([
  ["fork", "attacks two of your pieces at once."],
  ["discoveredAttack", "opened an attack by the piece behind it."],
  ["doubleCheck", "checks you with two pieces at once."],
]);

/** What Nemesis just did to you, with its arrow, when chess.js can show it. */
export function planHit(match: Pick<MatchState, "fen" | "history">): { arrow: Arrow; caption: string } | null {
  const reply = match.history.at(-1);
  if (reply?.by !== "bot") return null;

  // Match snapshots contain the final position and the move list. Verify the replay
  // before using it as evidence, since a match can also start from a custom position.
  const board = new Chess();
  let mine: Move | undefined;
  let move: Move;
  try {
    for (const previous of match.history.slice(0, -1)) mine = board.move(previous.uci);
    move = board.move(reply.uci);
  } catch {
    return null;
  }
  if (board.fen() !== match.fen) return null;
  // The pawn it took on the way is not what this move did.
  if (board.isCheckmate()) return null;
  const arrow: Arrow = { from: move.from, to: move.to, tone: "bad" };

  if (move.captured && !move.isEnPassant() && !move.isPromotion()) {
    const before = new Chess(move.before);
    // A piece you gave for one of theirs is a trade, not a loss.
    const into = mine?.to === move.to;
    const paid = into && mine?.captured ? value[mine.captured] : 0;
    if (captureExchange(before, move) / 100 - paid >= 1) {
      const piece = pieceName[move.captured], by = pieceName[move.piece];
      return { arrow, caption: into ? `You moved your ${piece} to ${move.to}, where its ${by} could take it.`
        : before.isAttacked(move.to, before.get(move.to)!.color) ? `Its ${by} took your ${piece} on ${move.to}.`
        : `Your ${piece} on ${move.to} had no guard.` };
    }
  }
  const what = done.get(reply.decision?.planId ?? "");
  return what ? { arrow, caption: `${move.san} ${what}` } : null;
}
