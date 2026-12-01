// HAND-WRITTEN CORE: author to rewrite by hand; keep the tests

import type { Color, MomentKind, PositionEvaluation } from "./types.ts";

export const CLASSIFIER_VERSION = "placeholder-win-drop-v1";

/** Provisional win-chance drop threshold (percentage points) for a trainable mistake. */
export const MISTAKE_DROP_THRESHOLD = 12;

/** Win-chance drop threshold (percentage points) for a blunder. */
export const BLUNDER_DROP_THRESHOLD = 30;

/** Default maximum trainable moments selected per game (MVP v2). */
export const DEFAULT_MAX_MOMENTS_PER_GAME = 2;

/**
 * Lichess's conversion from centipawns (from a side's POV) to win chance (0–100).
 * Reused from chess-coach/src/server/Review.ts.
 */
export function winChance(cp: number): number {
  return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * cp)) - 1);
}

/**
 * Signed moves to mate from the evaluated side-to-move's POV:
 *   +N = side to move mates in N
 *   -N = side to move gets mated in N
 *    0 = side to move is already checkmated
 * null = not a forced mate score
 */
export function mateDistance(evaluation: PositionEvaluation): number | null {
  if (evaluation.mateIn !== undefined) {
    return evaluation.mateIn;
  }
  if (!evaluation.mate) return null;
  if (evaluation.cp > 0) return Math.max(1, 10_000 - evaluation.cp);
  if (evaluation.cp === -10_000) return 0;
  return -Math.max(1, 10_000 + evaluation.cp);
}

/**
 * Normalize a side-to-move centipawn evaluation to the target player's point of view.
 */
export function cpFromPlayerPov(
  evaluation: PositionEvaluation,
  fen: string,
  playerColor: Color,
): number {
  const sideToMove = fen.split(" ")[1];
  const me = playerColor === "white" ? "w" : "b";
  return sideToMove === me ? evaluation.cp : -evaluation.cp;
}

export interface DropClassification {
  readonly kind: MomentKind;
  readonly tags: ReadonlyArray<MomentKind>;
  readonly patternKey: string;
}

/**
 * Placeholder classifier for Build 1: tags moments strictly by win-chance drop.
 * Real threat-detection and endgame rules from docs/chess/01-02 will replace this.
 */
export function classifyWinChanceDrop(drop: number): DropClassification | null {
  if (drop < MISTAKE_DROP_THRESHOLD) return null;
  if (drop >= BLUNDER_DROP_THRESHOLD) {
    return {
      kind: "blunder",
      tags: ["blunder"],
      patternKey: "win-drop:blunder",
    };
  }
  return {
    kind: "mistake",
    tags: ["mistake"],
    patternKey: "win-drop:mistake",
  };
}

export interface CandidateMoveInput {
  readonly ply: number;
  readonly moverColor: Color;
  readonly fenBefore: string;
  readonly fenAfter: string;
  readonly evalBefore: PositionEvaluation;
  readonly evalAfter: PositionEvaluation;
}

export interface ClassifiedCandidate {
  readonly ply: number;
  readonly moveNumber: number;
  readonly beforeWin: number;
  readonly afterWin: number;
  readonly drop: number;
  readonly cpBefore: number;
  readonly cpAfter: number;
  readonly mateBefore: number | null;
  readonly mateAfter: number | null;
  readonly kind: MomentKind;
  readonly tags: ReadonlyArray<MomentKind>;
  readonly patternKey: string;
}

/**
 * Compute the rounded player-POV win-chance curve across all positions (length = moves + 1).
 */
export function computeWinChanceCurve(
  fens: ReadonlyArray<string>,
  evaluations: ReadonlyArray<PositionEvaluation>,
  playerColor: Color,
): number[] {
  const curve: number[] = [];
  const len = Math.min(fens.length, evaluations.length);
  for (let i = 0; i < len; i++) {
    const cp = cpFromPlayerPov(evaluations[i]!, fens[i]!, playerColor);
    curve.push(Math.round(winChance(cp)));
  }
  return curve;
}

/**
 * Extract up to `maxMoments` trainable moments for `playerColor` from a reviewed game.
 * Candidates are ranked by win-chance drop descending (ties broken by earlier ply),
 * then returned in chronological ply order.
 */
export function selectMomentsByWinDrop(
  moves: ReadonlyArray<CandidateMoveInput>,
  playerColor: Color,
  options?: { maxMoments?: number },
): ClassifiedCandidate[] {
  const maxMoments = options?.maxMoments ?? DEFAULT_MAX_MOMENTS_PER_GAME;
  if (maxMoments <= 0) return [];

  const candidates: ClassifiedCandidate[] = [];

  for (const m of moves) {
    if (m.moverColor !== playerColor) continue;

    const cpBefore = cpFromPlayerPov(m.evalBefore, m.fenBefore, playerColor);
    const cpAfter = cpFromPlayerPov(m.evalAfter, m.fenAfter, playerColor);
    const beforeWin = Math.round(winChance(cpBefore));
    const afterWin = Math.round(winChance(cpAfter));
    const drop = beforeWin - afterWin;

    const classified = classifyWinChanceDrop(drop);
    if (!classified) continue;

    const mateBefore = mateDistance(m.evalBefore);
    const rawAfter = mateDistance(m.evalAfter);
    const mateAfter = rawAfter === null ? null : rawAfter === 0 ? 0 : -rawAfter;

    candidates.push({
      ply: m.ply,
      moveNumber: Math.floor(m.ply / 2) + 1,
      beforeWin,
      afterWin,
      drop,
      cpBefore,
      cpAfter,
      mateBefore,
      mateAfter,
      kind: classified.kind,
      tags: classified.tags,
      patternKey: classified.patternKey,
    });
  }

  candidates.sort((a, b) => b.drop - a.drop || a.ply - b.ply);
  return candidates.slice(0, maxMoments).sort((a, b) => a.ply - b.ply);
}
