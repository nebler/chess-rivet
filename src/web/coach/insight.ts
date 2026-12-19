import type { Square } from "chess.js";
import type { Decision } from "./decision.ts";

/**
 * One question in a generated multi-step lesson. The reader answers on the board from the position
 * after `setup`; any answer in the decision counts. The answer's own `explain` entry, then its `next`
 * step, follow. `source` says whether the question position happened in the game or is illustrative.
 */
export interface DrillStep {
  /** Moves from the insight position to the question position. */
  setup: string[];
  source: "game" | "possible";
  title: string;
  decision: Decision;
  /** Keyed by answer (SAN without check marks, or a square). Marks use prompt format. */
  explain: Record<string, { text: string; marks: string[] }>;
  next?: Record<string, DrillStep>;
  /** Distinguish passing an immediate material test from the deeper evaluation. */
  verifyReply?: boolean;
}

export interface Insight {
  concept: string;
  ply: number;
  fen: string;
  title: string;
  question: string;
  answers: Square[];
  hint: string;
  why: string;
  habit: string;
  steps: { san: string; text: string; marks: string[] }[];
  outcome: "missed" | "found" | "example";
  /** An interactive line that replaces the single square question when present. */
  drill?: DrillStep;
}

export interface Occurrence extends Insight {
  id: string;
  played: string;
  // Number of consecutive steps that match the PGN, before any divergence.
  recorded: number;
  alternative: string | null;
  /** Engine evidence for a generated tactical claim, in plain words. */
  check?: { counted: boolean; text: string };
}
