import { cause } from "../../vocab.ts";
import type { PieceSymbol } from "chess.js";
import type { StreakCause } from "../../../server/analysis/streak-classify.ts";
import type { StreakGameResult } from "../../../server/analysis/streak-game.ts";

export type { StreakCause };

/** Tie-break order for causes with equal counts (mirrors the server). */
export const CAUSE_ORDER: readonly StreakCause[] = ["threat", "hung", "mate", "slip", "opening", "time", "other"];
export type Decisive = NonNullable<StreakGameResult["decisive"]>;

const PIECE: Record<PieceSymbol, string> = { p: "pawn", n: "knight", b: "bishop", r: "rook", q: "queen", k: "king" };
export const pieceName = (type: PieceSymbol) => PIECE[type];

/** Short cause names for the ranked list and the rows. */
export const causeName: Record<StreakCause, string> = {
  threat: cause.threat, hung: cause.piece, mate: cause.mate, slip: cause.slip,
  opening: cause.opening, time: cause.time, other: cause.unclear,
};

export const causeShort = causeName;

/** The headline: one finding about these losses. */
export function headline(cause: StreakCause, count: number, total: number, done: boolean): string {
  const of = done ? `${count} of your last ${total} losses` : `${count} of the ${total} losses checked so far`;
  switch (cause) {
    case "threat": return `${of} turned on a threat that was already on the board.`;
    case "hung": return `${of} turned on a piece you left unguarded.`;
    case "mate": return `${of} ended in a checkmate you didn’t see coming.`;
    case "slip": return `You lost a winning position in ${of}.`;
    case "opening": return `${of} ${count === 1 ? "was" : "were"} decided before move 12.`;
    case "time": return `${of} ended when your clock ran out.`;
    case "other": return `${of} ${count === 1 ? "has" : "have"} no single clear cause.`;
  }
}

/** ONE rule to use over the board, per cause. */
export function rule(cause: StreakCause, d: Decisive): string {
  switch (cause) {
    case "threat": return "Before you move, ask: what did their last move attack?";
    case "hung": return "Before you let go of a piece, ask: who attacks this square, and who guards it?";
    case "mate": return d.classification.mate?.backRank
      ? "Give your king a way out: one pawn move (h3 or h6) before your back rank gets empty."
      : "Before every move, look at each of their checks. Could any of them be mate?";
    case "slip": return "When you’re winning, check their threats first. Then trade pieces, not chances.";
    case "opening": return "In the first 12 moves, check what their last move attacks before you play your plan.";
    case "time": return "Spend less time in the opening, so you still have time when it gets sharp.";
    case "other": return "Before you move, ask: what did their last move attack?";
  }
}

/** "12." for White, "12…" for Black. */
export function moveLabel(moveNumber: number, white: boolean, san: string) {
  return `${moveNumber}${white ? "." : "…"}${san}`;
}

/** The opponent's reply number after the owner's move. */
export function replyLabel(d: Decisive, ownerWhite: boolean, san: string) {
  return ownerWhite ? `${d.moveNumber}…${san}` : `${d.moveNumber + 1}.${san}`;
}

export function prevLabel(d: Decisive, ownerWhite: boolean, san: string) {
  return ownerWhite ? `${d.moveNumber - 1}…${san}` : `${d.moveNumber}.${san}`;
}
