import type { MomentKind } from "../../domain/types.ts";
import type { PieceSymbol, Square } from "chess.js";

/**
 * One loss, one story. Every Analysis view (streak, decided, moment) reads the same stored
 * Story for a game, so they name the same move, the same numbers and the same cause.
 */

export interface PieceAt { readonly square: Square; readonly type: PieceSymbol }
export interface StoryMove { readonly san: string; readonly from: Square; readonly to: Square }

export type StoryKind = "mate" | "ignored-threat" | "moved-into" | "removed-guard" | "material" | "drop" | "held";

/** What the board should point at: the attack that decided the game, not the first one found. */
export interface Focus {
  /** capture: a piece of the owner's is won. mate: the owner's king is mated. none: nothing single to point at. */
  readonly kind: "capture" | "mate" | "none";
  /** capture: the piece taken by the attack that starts the loss. mate: the owner's king. */
  readonly target: PieceAt | null;
  /** Opponent pieces attacking the target (capture) or taking part in the mate, in the position after the owner's move. */
  readonly attackers: readonly Square[];
  /** Owner pieces guarding the target in that position. */
  readonly guards: readonly Square[];
  /** The opponent's move that takes the piece or gives mate. */
  readonly move: StoryMove | null;
  /** mate only: squares next to the king that it cannot go to. */
  readonly blocked: readonly Square[];
  /** True only when the target was already attacked and under-guarded before the owner's move, and still is after it. */
  readonly stillThere: boolean;
}

/** What the owner's move cost, as one fact the board can show. */
export interface Cost {
  readonly kind: "piece" | "mate" | "position";
  /** The owner's piece that is lost, on the square where it is taken. */
  readonly piece: PieceAt | null;
  /** Index into the punishing line of the capture or the mating move: the film stops there. -1 when there is none. */
  readonly at: number;
  /** One short sentence: "You lose the bishop on d6." */
  readonly text: string;
}

export interface Story {
  readonly source: "review" | "preview";
  readonly lesson?: MomentKind;
  readonly practiceId?: string;
  readonly playedMovePasses?: boolean;
  readonly recovery?: {
    moveNumber: number;
    win: number;
    later?: { ply: number; moveNumber: number; san: string };
  };
  /** 0-based half-move index of the owner's decisive move. */
  readonly ply: number;
  readonly moveNumber: number;
  readonly san: string;
  /** The owner's win chance before and after the move, 0–100. The same numbers in every view. */
  readonly before: number;
  readonly after: number;
  readonly kind: StoryKind;
  readonly headline: string;
  readonly rule: string;
  readonly focus: Focus;
  readonly cost: Cost;
}
