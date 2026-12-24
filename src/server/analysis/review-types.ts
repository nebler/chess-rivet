/**
 * Full game review: every move of both sides judged by the engine, an accuracy per side,
 * an estimated strength range per time class, and the owner's rating history.
 *
 *   GET analysis/review/games            → ReviewIndex (every imported game + rating history)
 *   GET analysis/review/game?id=GAME_ID  → ReviewState (progress while running, then GameReviewResult)
 *   GET analysis/review/wall             → WallIndex (every reviewed game, compact; src/server/analysis/wall.ts)
 *
 * This file is the contract between the server (src/server/analysis/review*.ts) and the
 * page (src/web/review/**). Add fields; do not rename or remove them.
 */

import type { GameSummary } from "../../domain/game-sheet.ts";

export type MoveGrade = "book" | "forced" | "best" | "good" | "inaccuracy" | "mistake" | "blunder" | "missed-win";

export interface ReviewedMove {
  /** 0-based half-move index. */
  readonly ply: number;
  readonly moveNumber: number;
  readonly color: "white" | "black";
  readonly san: string;
  readonly uci: string;
  readonly from: string;
  readonly to: string;
  readonly fenBefore: string;
  readonly fenAfter: string;
  /** White's win chance 0–100 before and after the move (always from White's side, for the graph). */
  readonly whiteBefore: number;
  readonly whiteAfter: number;
  /** Engine eval after the move from White's side: pawns (e.g. +1.4) or mate (e.g. "M3", "-M2"). */
  readonly evalAfter: string;
  /** The mover's win chance lost by this move, 0–100 (0 when it was the best move). */
  readonly loss: number;
  readonly grade: MoveGrade;
  /** The engine's best move here, when it differs from the move played. */
  readonly best: { readonly san: string; readonly uci: string; readonly from: string; readonly to: string } | null;
  /** The engine's main line after the best move, SAN, up to 6 half-moves. */
  readonly bestLine: readonly string[];
  /** Best reply from fenAfter for marked moves, unless the game is over on the board. */
  readonly reply: { readonly san: string; readonly uci: string; readonly from: string; readonly to: string } | null;
  /** Starts with reply, in SAN, up to 6 half-moves. */
  readonly replyLine: readonly string[];
  /** One plain sentence for mistakes and worse, e.g. "Leaves the knight on f3 unguarded." Null otherwise. */
  readonly note: string | null;
  /**
   * For a mistake or worse: what the move costs in material (src/domain/material-fact.ts), null when
   * it costs none. A note that names lost material is written from it, as the Analysis headline is.
   */
  readonly material?: import("../../domain/material-fact.ts").MaterialFact | null;
  /** Seconds left on the mover's clock after the move, when the PGN has clocks. */
  readonly clock: number | null;
  /** Chosen for practice (one of the bank's lessons). Separate from the grade: such a move can be graded good. */
  readonly lesson?: boolean;
}

/** Leave-one-game-out errors over n player ratings. Range covers 90% of these errors. */
export interface GameRatingFit {
  readonly n: number;
  readonly mae: number;
  readonly r2: number;
  readonly range: number;
}

export interface SideSummary {
  readonly gameRating?: number;
  /** 0–100, from the per-move win-chance loss (see review.ts for the formula). */
  readonly accuracy: number;
  /** Legacy per-game estimate, now always null. */
  readonly estimatedRating: number | null;
  readonly counts: Readonly<Record<MoveGrade, number>>;
}

export interface GameReviewResult {
  readonly gameRatingFit?: GameRatingFit;
  readonly version: string;
  readonly gameId: string;
  readonly ownerColor: "white" | "black";
  readonly white: { readonly name: string; readonly rating: number | null } & SideSummary;
  readonly black: { readonly name: string; readonly rating: number | null } & SideSummary;
  readonly opening: string | null;
  readonly result: "win" | "loss" | "draw";
  readonly termination: string;
  readonly moves: readonly ReviewedMove[];
  /** The owner's three biggest counted mistakes by win chance lost, largest first (`summary.ranked`). Never an inaccuracy. */
  readonly keyMoments: readonly number[];
  /** The mistakes and turning points every other route reports for this game (src/domain/game-sheet.ts). */
  readonly summary: GameSummary;
}

/** Why Review has nothing to show yet: the bank's own review is queued or running, absent, failed, or incomplete. */
export type ReviewWait = "pending" | "missing" | "failed" | "invalid";

export type ReviewState =
  | { readonly state: "running"; readonly done: number; readonly total: number; readonly bank?: ReviewWait }
  | { readonly state: "error"; readonly message: string; readonly bank?: ReviewWait }
  | { readonly state: "done"; readonly result: GameReviewResult };

export interface ReviewIndexGame {
  readonly gameRating?: number;
  readonly gameId: string;
  readonly playedAt: number;
  readonly opponent: string;
  readonly opponentRating: number | null;
  readonly myRating: number | null;
  /** The owner's rating change from this game (its rating minus the previous game's of the same time class). */
  readonly ratingDelta: number | null;
  readonly color: "white" | "black";
  readonly result: "win" | "loss" | "draw";
  readonly timeClass: string | null;
  readonly opening: string | null;
  /** Filled once the game has been reviewed (cached); null until then. */
  readonly accuracy: number | null;
  readonly estimatedRating: number | null;
  readonly blunders: number | null;
  readonly mistakes: number | null;
}

export interface ReviewIndex {
  readonly gameRatingFit?: GameRatingFit;
  readonly games: readonly ReviewIndexGame[];
  /** Games whose review matches the bank's current one / total; the server reviews the rest in the background. */
  readonly reviewed: number;
  readonly total: number;
  /**
   * Games that can still change without the owner doing anything: being reviewed here, or queued or
   * running in the bank. A game the bank failed, never queued or saved incompletely is not waiting,
   * so the page stops polling when this reaches 0 even though `reviewed` is below `total`.
   */
  readonly waiting?: number;
  /** How the strength range is estimated. */
  readonly calibration: string;
  /** Last 20 rated games per time class. Omitted for classes with insufficient data. */
  readonly strength?: readonly { timeClass: string; low: number; center: number; high: number }[];
}
