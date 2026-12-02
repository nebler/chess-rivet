import { Chess, type Color as ChessColor, type Move } from "chess.js";
import { CONVERSION_VERSION, CONVERSION_WIN, keepsWin, type ConversionEntry, type ExactConversionProbe } from "./classify-conversion.ts";
import {
  endingTheme, explainMove, gamePhase, lineMotifs, materialSignature, nonPawnPieces,
} from "./motifs.ts";
import {
  CONFIRM_NODES, DROP_THRESHOLD, RECHECK_MARGIN, RECHECK_NODES, confirmThreat, copyPosition,
  meetsThreshold, playLine, scoreFor, terminalScore, type ConfirmedThreat, type ReviewSearch,
} from "./threats.ts";
import type {
  Color, ConversionEvidence, GameOutcome, LineStep, MomentKind, MomentRuleKind, MomentRuleTags,
  PositionEvaluation,
} from "./types.ts";

export const CLASSIFIER_VERSION = "threat-and-conversion-v3";
export const MISTAKE_DROP_THRESHOLD = DROP_THRESHOLD;
export const BLUNDER_DROP_THRESHOLD = 25;
export const DEFAULT_MAX_MOMENTS_PER_GAME = 2;

export { winChance } from "./threats.ts";

export function mateDistance(evaluation: PositionEvaluation): number | null {
  if (evaluation.mateIn !== undefined) return evaluation.mateIn;
  if (!evaluation.mate) return null;
  if (evaluation.cp > 0) return Math.max(1, 10_000 - evaluation.cp);
  if (evaluation.cp === -10_000) return 0;
  return -Math.max(1, 10_000 + evaluation.cp);
}

export function cpFromPlayerPov(evaluation: PositionEvaluation, fen: string, playerColor: Color): number {
  return turnFromFen(fen) === chessColor(playerColor) ? evaluation.cp : -evaluation.cp;
}

const chessColor = (color: Color): ChessColor => color === "white" ? "w" : "b";
const turnFromFen = (fen: string): ChessColor => fen.split(" ")[1] === "b" ? "b" : "w";

export interface DropClassification {
  readonly kind: MomentRuleKind;
  readonly tags: ReadonlyArray<MomentKind>;
  readonly patternKey: string;
}

export function classifyWinChanceDrop(drop: number): DropClassification | null {
  if (!meetsThreshold(drop, MISTAKE_DROP_THRESHOLD)) return null;
  const severity = meetsThreshold(drop, BLUNDER_DROP_THRESHOLD) ? "blunder" : "mistake";
  return { kind: "blunder", tags: [severity], patternKey: `win-drop:${severity}` };
}

export interface CandidateMoveInput {
  readonly ply: number;
  readonly moverColor: Color;
  readonly fenBefore: string;
  readonly fenAfter: string;
  readonly evalBefore: PositionEvaluation;
  readonly evalAfter: PositionEvaluation;
}

export interface ClassifiedCandidate extends DropClassification, MomentRuleTags {
  readonly ply: number;
  readonly moveNumber: number;
  readonly beforeWin: number;
  readonly afterWin: number;
  readonly drop: number;
  readonly cpBefore: number;
  readonly cpAfter: number;
  readonly mateBefore: number | null;
  readonly mateAfter: number | null;
  readonly bestLine: ReadonlyArray<LineStep>;
  readonly punishLine: ReadonlyArray<LineStep>;
  readonly threat?: ConfirmedThreat;
  readonly conversion?: ConversionEvidence;
  readonly explanation: ReadonlyArray<string>;
}

export function computeWinChanceCurve(
  fens: ReadonlyArray<string>,
  evaluations: ReadonlyArray<PositionEvaluation>,
  playerColor: Color,
): number[] {
  return fens.slice(0, evaluations.length).map((fen, index) =>
    Math.round(scoreFor(evaluations[index]!, turnFromFen(fen), chessColor(playerColor))));
}

function ordinaryDrop(before: number, after: number, margin = 0): boolean {
  return before > 10 - margin && (before < CONVERSION_WIN + margin || after < CONVERSION_WIN + margin) &&
    meetsThreshold(before - after, MISTAKE_DROP_THRESHOLD - margin);
}

function conversionCrossing(best: number, played: number, pieces: number, margin = 0): boolean {
  return pieces <= 6 && best >= CONVERSION_WIN - margin && played < CONVERSION_WIN + margin;
}

interface ConfirmedMove {
  readonly best: PositionEvaluation;
  readonly played: PositionEvaluation;
  readonly beforeWin: number;
  readonly afterWin: number;
  readonly ordinary: boolean;
  readonly conversion: boolean;
  readonly newMate: boolean;
  readonly recheck: boolean;
  readonly inverted: boolean;
  readonly threat: ConfirmedThreat | null;
  readonly incompleteThreat: boolean;
  readonly punishLine: ReadonlyArray<LineStep>;
}

async function confirmMove(
  before: Chess, after: Chess, move: Move, nodes: number, search: ReviewSearch,
  canConvert: boolean, exact?: Awaited<ReturnType<ExactConversionProbe>>,
): Promise<ConfirmedMove | null> {
  const best = await search(before, nodes);
  if (playLine(before, best.pv, 1).steps.length === 0) return null;
  const terminal = terminalScore(after);
  const penalty = terminal
    ? { ...terminal, cp: -terminal.cp, mateIn: terminal.mate ? 1 : null, pv: [move.lan] }
    : best.pv[0] === move.lan ? best : await search(before, nodes, move.lan);
  if (penalty.pv[0] !== move.lan) return null;

  const beforeWin = scoreFor(best, before.turn(), before.turn());
  const afterWin = scoreFor(penalty, before.turn(), before.turn());
  const drop = beforeWin - afterWin;
  const ordinary = ordinaryDrop(beforeWin, afterWin);
  const conversion = canConvert && keepsWin(beforeWin, afterWin, exact) === false;
  const inverted = afterWin > beforeWin + RECHECK_MARGIN;
  const near = (value: number, gate: number) => Math.abs(value - gate) <= RECHECK_MARGIN;
  let recheck = inverted || near(drop, MISTAKE_DROP_THRESHOLD) && beforeWin > afterWin ||
    (best.mate !== penalty.mate) ||
    (canConvert && (near(beforeWin, CONVERSION_WIN) || near(afterWin, CONVERSION_WIN)));
  let threat: ConfirmedThreat | null = null;
  let incompleteThreat = false;
  let punishLine = playLine(after, penalty.pv.slice(1)).steps;
  if (ordinary || conversion) {
    const strongest = terminal ?? await search(after, nodes);
    const playedLine = playLine(after, strongest.pv).steps;
    if (playedLine.length) punishLine = playedLine;
    if (ordinary && !terminal && playedLine.length && !inverted) {
      const confirmed = await confirmThreat({
        before, after, played: move, best, strongestReply: strongest, search, nodes,
      });
      recheck ||= confirmed.recheck;
      incompleteThreat = confirmed.incomplete;
      threat = confirmed.threat;
      if (threat) punishLine = [...threat.punishLine];
    }
  }
  return {
    best, played: penalty, beforeWin, afterWin, ordinary, conversion, inverted, recheck, threat, incompleteThreat, punishLine,
    newMate: afterWin === 0 && beforeWin !== 0,
  };
}

function annotate(
  m: CandidateMoveInput, before: Chess, after: Chess, best: PositionEvaluation, played: PositionEvaluation,
  values: { beforeWin: number; afterWin: number },
  punishLine: ReadonlyArray<LineStep>, threat?: ConfirmedThreat, conversion?: ConversionEvidence,
  verified = true,
): ClassifiedCandidate | null {
  const { beforeWin, afterWin } = values;
  const drop = Math.max(0, beforeWin - afterWin);
  const fallback = classifyWinChanceDrop(drop);
  const kind = conversion ? "thrown-win" : threat ? "missed-threat" : fallback?.kind;
  if (!kind) return null;
  const tags = new Set<MomentKind>([kind]);
  for (const tag of fallback?.tags ?? []) tags.add(tag);
  if (threat) tags.add("missed-threat");
  const baselineLine = playLine(before, best.pv).steps;
  const bestLine = conversion ? baselineLine : threat?.defenseLine ?? baselineLine;
  const immediateMate = before.moves({ verbose: true }).some((move) => move.san.endsWith("#"));
  const actual = before.moves({ verbose: true }).find((move) => move.after === m.fenAfter);
  if (immediateMate && actual && !actual.san.endsWith("#")) tags.add("missed-mate");
  if (afterWin === 0 && beforeWin > 0) tags.add("allowed-mate");

  const moveNumber = Number(m.fenBefore.split(" ")[5]);
  const phase = gamePhase(m.fenBefore, moveNumber);
  const ending = phase === "endgame" ? endingTheme(m.fenBefore) : null;
  const attacking = !threat && (Boolean(conversion) || bestLine[0]?.san.endsWith("#") === true);
  const tactics = new Set(attacking ? lineMotifs(before, bestLine) : lineMotifs(after, punishLine));
  if (threat) tactics.add("defensiveMove");
  if (ending || conversion) tactics.add(ending ?? "endgame");

  const primary = conversion ? ending ?? "endgame"
    : [...tactics].findLast((motif) => motif !== "defensiveMove" && motif !== "hangingPiece" && motif !== ending) ??
      (tactics.has("hangingPiece") ? "hangingPiece" : null);
  const patternKey = primary ? `${kind}:${primary}` : kind === "blunder" ? fallback!.patternKey : kind;
  // Plan a generic drill only for an immediate mate or an immediate capture that wins material.
  const teaches = Boolean(threat || conversion || verified && (attacking ? tactics.has("mateIn1")
    : tactics.has("mateIn1") || tactics.has("hangingPiece")));
  const explanation = teaches && actual && bestLine[0]?.uci !== actual.lan && bestLine.length
    ? explainMove(actual, after, bestLine, punishLine, Boolean(conversion)) : [];
  return {
    ply: m.ply, moveNumber, beforeWin, afterWin, drop,
    cpBefore: best.cp, cpAfter: played.cp, mateBefore: mateDistance(best), mateAfter: mateDistance(played),
    kind, tags: [...tags], patternKey, motif: [...tactics], side: attacking ? "attack" : "defend",
    phase, bestLine, punishLine,
    ...(threat && { threat }),
    ...(conversion && { conversion }),
    explanation,
  };
}

function rankMoments(candidates: ClassifiedCandidate[], maxMoments = DEFAULT_MAX_MOMENTS_PER_GAME) {
  const capacity = Math.max(0, Math.min(maxMoments, DEFAULT_MAX_MOMENTS_PER_GAME));
  return candidates.sort((a, b) =>
    Number(b.kind === "thrown-win") - Number(a.kind === "thrown-win") ||
    b.drop - a.drop || a.ply - b.ply).slice(0, capacity).sort((a, b) => a.ply - b.ply);
}

/** Scan-only projection for callers without a search service. It never asserts a confirmed threat. */
export function selectMomentsByWinDrop(
  moves: ReadonlyArray<CandidateMoveInput>,
  playerColor: Color,
  options?: { maxMoments?: number },
): ClassifiedCandidate[] {
  const player = chessColor(playerColor);
  const candidates: ClassifiedCandidate[] = [];
  for (const m of moves) {
    if (m.moverColor !== playerColor) continue;
    const before = new Chess(m.fenBefore);
    const after = new Chess(m.fenAfter);
    if (before.isGameOver() || before.moves().length <= 1) continue;
    const beforeWin = scoreFor(m.evalBefore, before.turn(), player);
    const raw = terminalScore(after) ?? m.evalAfter;
    const afterWin = scoreFor(raw, after.turn(), player);
    if (!ordinaryDrop(beforeWin, afterWin)) continue;
    const played = { ...raw, cp: -raw.cp, mateIn: raw.mateIn == null ? null : -raw.mateIn };
    const candidate = annotate(m, before, after, m.evalBefore, played, { beforeWin, afterWin },
      playLine(after, m.evalAfter.pv).steps, undefined, undefined, false);
    if (candidate) candidates.push(candidate);
  }
  return rankMoments(candidates, options?.maxMoments);
}

export async function classifyReviewedGame(input: {
  readonly moves: ReadonlyArray<Move>;
  readonly evaluations: ReadonlyArray<PositionEvaluation>;
  readonly playerColor: Color;
  readonly result: GameOutcome;
  readonly termination: string;
  readonly maxMoments?: number;
  readonly search: ReviewSearch;
  readonly exactConversion?: ExactConversionProbe;
  readonly onConversionEntry?: (entry: ConversionEntry | null) => void;
}): Promise<ClassifiedCandidate[]> {
  const { moves, evaluations, playerColor, result, termination, search } = input;
  if (!moves.length) {
    input.onConversionEntry?.(null);
    return [];
  }
  const board = new Chess(moves[0]!.before);
  const player = chessColor(playerColor);
  const candidates: ClassifiedCandidate[] = [];
  let entry: Pick<ConversionEvidence, "entry" | "entryPly"> | undefined;
  let threwWin = false;

  for (const [ply, move] of moves.entries()) {
    if (board.isGameOver()) break;
    const moving = board.turn();
    const beforeEval = evaluations[ply]!;
    const afterEval = evaluations[ply + 1]!;
    const beforeWin = scoreFor(beforeEval, moving, player);
    const afterWin = scoreFor(afterEval, moving === "w" ? "b" : "w", player);
    const pieces = nonPawnPieces(move.before);
    if (moving === player && !entry && pieces <= 6 && beforeWin >= CONVERSION_WIN) {
      entry = { entryPly: ply, entry: materialSignature(board, player) };
    }
    const canConvert: boolean = result !== "win" && !threwWin && pieces <= 6;
    if (input.maxMoments === 0 || moving !== player || (!ordinaryDrop(beforeWin, afterWin, RECHECK_MARGIN) &&
      !(canConvert && (conversionCrossing(beforeWin, afterWin, pieces, RECHECK_MARGIN) ||
        input.exactConversion && beforeWin >= CONVERSION_WIN))) ||
      board.moves().length <= 1) {
      board.move(move);
      continue;
    }

    const after = copyPosition(board);
    after.move(move);
    const exact: Awaited<ReturnType<ExactConversionProbe>> = canConvert ? await input.exactConversion?.(board, after, move) : undefined;
    let confirmed = await confirmMove(board, after, move, CONFIRM_NODES, search, canConvert, exact);
    if (confirmed?.recheck) {
      const second = await confirmMove(board, after, move, RECHECK_NODES, search, canConvert, exact);
      if (!second || second.ordinary !== confirmed.ordinary || second.conversion !== confirmed.conversion ||
        second.newMate !== confirmed.newMate ||
        (!confirmed.incompleteThreat && second.threat?.uci !== confirmed.threat?.uci)) {
        confirmed = null;
      } else {
        confirmed = second;
      }
    }
    if (confirmed?.conversion && exact && input.exactConversion) {
      const best = playLine(board, confirmed.best.pv, 1);
      const correction = best.moves[0];
      const verified = correction && await input.exactConversion(board, best.end, correction);
      if (!verified || keepsWin(confirmed.beforeWin, 0, verified) !== true) {
        confirmed = { ...confirmed, conversion: false };
      }
    }
    if (confirmed && !confirmed.inverted && (confirmed.ordinary || confirmed.conversion)) {
      if (confirmed.conversion && !entry) entry = { entryPly: ply, entry: materialSignature(board, player) };
      const conversion: ConversionEvidence | undefined = confirmed.conversion ? {
        ...entry!,
        position: materialSignature(board, player),
        source: exact ? "tablebase" as const : "engine" as const,
        result,
        termination,
      } : undefined;
      threwWin ||= Boolean(conversion);
      const candidate = annotate({
        ply, moverColor: playerColor, fenBefore: move.before, fenAfter: move.after,
        evalBefore: beforeEval, evalAfter: afterEval,
      }, board, after, confirmed.best, confirmed.played, confirmed, confirmed.punishLine,
      confirmed.threat ?? undefined, conversion);
      if (candidate) candidates.push(candidate);
    }
    board.move(move);
  }
  input.onConversionEntry?.(entry ? { ...entry, version: CONVERSION_VERSION, result, termination } : null);
  return rankMoments(candidates, input.maxMoments);
}
