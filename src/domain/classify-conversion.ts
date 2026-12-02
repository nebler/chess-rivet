import type { Chess, Move } from "chess.js";
import type { GameOutcome, MaterialSignature } from "./types.ts";

export const CONVERSION_VERSION = 1;
export const CONVERSION_WIN = 90;

export interface ConversionEntry {
  version: typeof CONVERSION_VERSION;
  entryPly: number;
  entry: MaterialSignature;
  result: GameOutcome;
  termination: string;
}

export type ExactConversionProbe = (before: Chess, after: Chess, played: Move) => Promise<{
  root: GameOutcome;
  /** From the opponent's perspective, including available draw claims. */
  child: GameOutcome;
} | undefined>;

export function keepsWin(
  best: number, played: number, exact?: Awaited<ReturnType<ExactConversionProbe>>,
): boolean | null {
  if (best < CONVERSION_WIN || (exact && exact.root !== "win")) return null;
  return exact ? exact.child === "loss" : played >= CONVERSION_WIN;
}
