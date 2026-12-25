import type { Level } from "../domain/level.ts";
import type { Color, LineStep } from "../domain/types.ts";
import type { Receipt } from "../drill/judge.ts";
import type { CatalogStatus } from "./catalog.ts";

export interface Hints {
  threat: string;
  square: string | null;
  answer: string | null;
}

export interface GameContext {
  origin?: import("../domain/study.ts").StudyOrigin;
  momentId?: string;
  /** The last time this position was practised. */
  last?: { at: number; solved: boolean };
  opponent: string;
  timeClass?: string;
  timeControl?: string;
  moveNumber: number;
  playedSan: string;
  /** Game moves leading to the position (`start` is the position before the first one). */
  leadIn?: { start: string; moves: LineStep[] } | undefined;
}

export interface OwnAssignment {
  source: "own";
  id: string;
  fen: string;
  kind: string;
  context: GameContext;
  hints: Hints;
  needsSquare: boolean;
  clearAnswer?: boolean;
  /** How far the line goes on and how much is said (domain/level.ts). */
  level?: Level;
  /** The piece in danger, when this player is not asked for it first. */
  danger?: string;
  evaluation?: { cp: number; mate: number | null };
}

export interface CatalogAssignment {
  source: "lichess";
  /** The opening line it comes from, in practice for one opening. */
  opening?: string;
  level?: Level;
  id: string;
  fen: string;
  kind: "attack" | "defend";
  step: number;
  hinted: boolean;
  lastMove: LineStep;
  hints: Hints;
}

export interface DailyQueue {
  practice?: { gameId: string | null };
  due: number;
  assignment: OwnAssignment | CatalogAssignment | null;
  catalog: CatalogStatus;
  day: string;
  total: number;
  completed: number;
  clean: number;
  streak: number;
  /** Own positions of today that were missed or needed help. They return, catalog puzzles don’t. */
  again?: number;
  /** Practice for one opening. `day` then names the opening and the round too. */
  opening?: OpeningPractice;
}

export interface OpeningPractice {
  id: string;
  name: string;
  /** The side to play it with, and the moves that lead there. */
  color: Color;
  moves: string[];
  /** How many puzzles of this opening there are, and how many the player has not seen. */
  puzzles: number;
  unseen: number;
  /** With hardly any puzzles of its own: the opening it grows out of. */
  instead?: { id: string; name: string };
}

export interface Deferral {
  assignmentId: string;
  day: string;
  defer: true;
}

export type CatalogTurn = {
  status: "continue";
  attemptId: string;
  move: LineStep;
  assignment: CatalogAssignment;
};

export type CatalogReceipt = {
  status: "puzzle-complete";
  attemptId: string;
  clean: boolean;
  solved: boolean;
  puzzleId: string;
  rootFen: string;
  line: LineStep[];
  candidate: LineStep;
  reply?: LineStep;
  alternative?: string;
  explanation?: readonly string[];
};

export type AttemptReceipt = Receipt | CatalogTurn | CatalogReceipt;
