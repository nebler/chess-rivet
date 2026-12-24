import { Chess, type Color as ChessColor, type Move } from "chess.js";
import { CONVERSION_VERSION, CONVERSION_WIN, keepsWin, type ConversionEntry, type ExactConversionProbe } from "./classify-conversion.ts";
import {
  endingTheme, explainMove, gamePhase, lineTactics, materialPunishment, materialSignature, nonPawnPieces,
} from "./motifs.ts";
import {
  CONFIRM_NODES, DROP_THRESHOLD, RECHECK_MARGIN, RECHECK_NODES, confirmThreat, copyPosition,
  meetsThreshold, playLine, scoreFor, terminalScore, type ConfirmedThreat, type ReviewSearch,
} from "./threats.ts";
import type {
  Color, ConversionEvidence, GameOutcome, LineStep, MomentKind, MomentMotif, MomentRuleKind, MomentRuleTags,
  PositionEvaluation,
} from "./types.ts";

export const CLASSIFIER_VERSION = "game-lessons-v5";
export const MISTAKE_DROP_THRESHOLD = DROP_THRESHOLD;
export const BLUNDER_DROP_THRESHOLD = 25;
export const DEFAULT_MAX_MOMENTS_PER_GAME = 2;
const TACTICAL_DROP = 8;
const MAX_CONFIRMATION_CANDIDATES = 6;
const MAX_RECHECKS = 2;
const SATURATED_TACTICAL_CP_DROP = 180;
/** An inexpensive scan can disagree with confirmation by several win-chance points. */
export const SCAN_MARGIN = 4;
const TACTIC_PRIORITY: ReadonlyArray<MomentMotif> = [
  "mateIn1", "mateIn2", "mateIn3", "backRankMate", "fork", "skewer", "pin", "discoveredAttack",
  "trappedPiece", "promotion", "capturingDefender", "deflection", "recapture", "hangingPiece", "defensiveMove", "doubleCheck",
];

export interface ConfirmationProfile {
  readonly nodes: number;
  readonly recheckNodes: number;
  readonly maxCandidates?: number;
  readonly maxRechecks?: number;
}

export const DEFAULT_CONFIRMATION_PROFILE: ConfirmationProfile = {
  nodes: CONFIRM_NODES, recheckNodes: RECHECK_NODES,
};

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
  readonly tacticalLesson: boolean;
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

function scoreAfterMove(reply: PositionEvaluation): PositionEvaluation {
  const mate = mateDistance(reply);
  return { ...reply, cp: -reply.cp, mateIn: mate === null ? null : mate <= 0 ? 1 - mate : -mate };
}

function shortMate(evalResult: PositionEvaluation): boolean {
  const mate = mateDistance(evalResult);
  return mate !== null && mate >= 1 && mate <= 3;
}

function tacticalDrop(best: PositionEvaluation, played: PositionEvaluation,
  before: number, after: number, margin = 0): boolean {
  return shortMate(best) && !shortMate(played) ||
    before > 10 - margin && (meetsThreshold(before - after, TACTICAL_DROP - margin) ||
      before >= CONVERSION_WIN - margin && best.cp - played.cp >= SATURATED_TACTICAL_CP_DROP - 25 * margin);
}

function attackTactics(board: Chess, best: PositionEvaluation, played: PositionEvaluation, move: Move): Map<MomentMotif, string> {
  const bestLine = playLine(board, best.pv, 5).steps;
  if (!bestLine.length || bestLine[0]?.uci === move.lan) return new Map();
  const tactics = lineTactics(board, bestLine, mateDistance(best));
  if (shortMate(played)) {
    for (const motif of ["mateIn1", "mateIn2", "mateIn3", "backRankMate"] as const) tactics.delete(motif);
  }
  // Double check describes geometry. A separate payoff earns a drill.
  tactics.delete("doubleCheck");
  // A move order that reaches the same tactical position preserves the opportunity.
  if (tactics.size) {
    const positionKey = ({ fen }: LineStep) => fen.split(" ").slice(0, 4).join(" ");
    const playedPositions = new Set(playLine(board, played.pv, 5).steps.map(positionKey));
    if (bestLine.some((step) => playedPositions.has(positionKey(step)))) return new Map();
  }
  return tactics;
}

interface ConfirmedMove {
  readonly best: PositionEvaluation;
  readonly played: PositionEvaluation;
  readonly beforeWin: number;
  readonly afterWin: number;
  readonly ordinary: boolean;
  readonly conversion: boolean;
  readonly newMate: boolean;
  readonly attack: Map<MomentMotif, string>;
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
  const terminal = terminalScore(after);
  // Both searches run at once. The second is wasted only when the played move turns out to be the best one.
  // Both end before anything is decided, so a review that stops here has saved each finished search.
  const [first, forced] = await Promise.allSettled([
    search(before, nodes),
    terminal ? { ...terminal, cp: -terminal.cp, mateIn: terminal.mate ? 1 : null, pv: [move.lan] }
      : search(before, nodes, move.lan),
  ]);
  if (first.status === "rejected") throw first.reason;
  const best = first.value;
  if (playLine(before, best.pv, 1).steps.length === 0) return null;
  if (best.pv[0] === move.lan) return null;
  if (forced.status === "rejected") throw forced.reason;
  const penalty = forced.value;
  if (penalty.pv[0] !== move.lan) return null;

  const beforeWin = scoreFor(best, before.turn(), before.turn());
  const afterWin = scoreFor(penalty, before.turn(), before.turn());
  const drop = beforeWin - afterWin;
  const ordinary = ordinaryDrop(beforeWin, afterWin);
  const conversion = canConvert && keepsWin(beforeWin, afterWin, exact) === false;
  const inverted = afterWin > beforeWin + RECHECK_MARGIN;
  const attack = !inverted && tacticalDrop(best, penalty, beforeWin, afterWin)
    ? attackTactics(before, best, penalty, move) : new Map<MomentMotif, string>();
  const near = (value: number, gate: number) => Math.abs(value - gate) <= RECHECK_MARGIN;
  let recheck = !inverted && (attack.size === 0 && near(drop, MISTAKE_DROP_THRESHOLD) && beforeWin > afterWin ||
    (attack.size > 0 && !shortMate(best) && near(drop, TACTICAL_DROP)) ||
    canConvert && (near(beforeWin, CONVERSION_WIN) || near(afterWin, CONVERSION_WIN)));
  let threat: ConfirmedThreat | null = null;
  let incompleteThreat = false;
  let punishLine = playLine(after, penalty.pv.slice(1)).steps;
  if (ordinary && !terminal && !inverted) {
    // The forced root already scores the opponent's strongest reply to the played move.
    const strongestReply = {
      ...penalty, cp: -penalty.cp,
      mateIn: penalty.mateIn == null ? null : -penalty.mateIn, pv: penalty.pv.slice(1),
    };
    const confirmed = await confirmThreat({
      before, after, played: move, best, strongestReply, search, nodes,
    });
    recheck ||= confirmed.recheck && (Boolean(confirmed.threat) || attack.size === 0 && confirmed.incomplete);
    incompleteThreat = confirmed.incomplete;
    threat = confirmed.threat;
    if (threat) punishLine = [...threat.punishLine];
  }
  return {
    best, played: penalty, attack, beforeWin, afterWin, ordinary, conversion, inverted, recheck, threat, incompleteThreat, punishLine,
    newMate: afterWin === 0 && beforeWin !== 0,
  };
}

function annotate(
  m: CandidateMoveInput, before: Chess, after: Chess, best: PositionEvaluation, played: PositionEvaluation,
  values: { beforeWin: number; afterWin: number },
  punishLine: ReadonlyArray<LineStep>, threat?: ConfirmedThreat, conversion?: ConversionEvidence,
  verified = true, attack = new Map<MomentMotif, string>(),
): ClassifiedCandidate | null {
  const { beforeWin, afterWin } = values;
  const drop = Math.max(0, beforeWin - afterWin);
  const fallback = classifyWinChanceDrop(drop);
  const kind = conversion ? "thrown-win" : threat ? "missed-threat" : attack.size ? "missed-tactic" : fallback?.kind;
  if (!kind) return null;
  const tags = new Set<MomentKind>([kind]);
  for (const tag of fallback?.tags ?? []) tags.add(tag);
  const baselineLine = playLine(before, best.pv).steps;
  const bestLine = conversion ? baselineLine : threat?.defenseLine ?? baselineLine;
  const immediateMate = bestLine[0]?.san.endsWith("#");
  const actual = before.moves({ verbose: true }).find((move) => move.after === m.fenAfter);
  if (immediateMate && actual && !actual.san.endsWith("#")) tags.add("missed-mate");
  if (afterWin === 0 && beforeWin > 0) tags.add("allowed-mate");

  const moveNumber = Number(m.fenBefore.split(" ")[5]);
  const phase = gamePhase(m.fenBefore, moveNumber);
  const ending = phase === "endgame" ? endingTheme(m.fenBefore) : null;
  const attacking = kind === "missed-tactic" || kind === "thrown-win";
  const tactics = kind === "missed-tactic" ? attack : lineTactics(attacking ? before : after,
    attacking ? bestLine : punishLine, attacking ? mateDistance(best) : -(mateDistance(played) ?? 0));
  if (verified && kind === "blunder" && !tactics.size) {
    const payoff = materialPunishment(before, after, bestLine, punishLine);
    if (payoff) tactics.set(payoff.motif, payoff.explanation);
  }
  const primary = TACTIC_PRIORITY.find((motif) => tactics.has(motif));
  const motifs: MomentMotif[] = [...tactics.keys()];
  if (threat) motifs.push("defensiveMove");
  if (ending || conversion) motifs.push(ending ?? "endgame");
  const patternMotif = conversion ? ending ?? "endgame" : primary;
  const patternKey = patternMotif ? `${kind}:${patternMotif}` : kind === "blunder" ? fallback!.patternKey : kind;
  const lesson = primary && tactics.get(primary);
  const answer = bestLine[0]?.san;
  const tacticalLesson = Boolean(verified && actual && answer && bestLine[0]?.uci !== actual.lan &&
    (lesson && primary !== "doubleCheck" || threat || conversion));
  let explanation: readonly string[] = [];
  if (actual && answer && bestLine[0]?.uci !== actual.lan) {
    if (kind === "missed-tactic" && lesson) {
      explanation = [`You played ${actual.san}.`, attributeMove("You had", answer, lesson)];
    } else if (conversion || threat) {
      explanation = explainMove(actual, after, bestLine, punishLine, Boolean(conversion));
    } else if (lesson) {
      const reply = punishLine[0]?.san;
      const consequence = reply ? attributeMove("Your opponent has", reply, lesson) : lesson;
      explanation = [`You played ${actual.san}. ${consequence}`, `Try ${answer}.`];
    } else {
      explanation = [`You played ${actual.san}. Stockfish prefers ${answer} by about ${Math.round(drop)} win-chance points.`];
    }
  } else {
    explanation = [`The position lost about ${Math.round(drop)} win-chance points.`];
  }
  return {
    ply: m.ply, moveNumber, beforeWin, afterWin, drop,
    cpBefore: best.cp, cpAfter: played.cp, mateBefore: mateDistance(best), mateAfter: mateDistance(played),
    kind, tags: [...tags], patternKey, motif: [...new Set(motifs)], side: attacking ? "attack" : "defend",
    phase, bestLine, punishLine,
    ...(threat && { threat }),
    ...(conversion && { conversion }),
    explanation, tacticalLesson,
  };
}

interface LessonCandidate {
  readonly moment: ClassifiedCandidate;
  readonly key: string;
}

function lessonCandidate(moment: ClassifiedCandidate, before: Chess): LessonCandidate {
  const [placement, turn, castling, ep, halfmove] = before.fen().split(" ");
  const clock = Number(halfmove);
  const drawingMoves: string[] = [];
  // Eight reversible plies are needed for a third occurrence. A near-50-move
  // position can also change the lesson even when the answer does not draw at once.
  if (clock >= 7) {
    for (const move of before.moves({ verbose: true })) {
      before.move(move);
      if (before.isThreefoldRepetition() || before.isDrawByFiftyMoves() && !before.isCheckmate()) {
        drawingMoves.push(move.lan);
      }
      before.undo();
    }
  }
  const answer = moment.bestLine[0]?.uci;
  const key = JSON.stringify([placement, turn, castling, ep, answer ?? moment.ply, moment.threat?.square,
    clock >= 94 ? clock : null, drawingMoves.sort()]);
  return { moment, key };
}

function uniqueMoments(candidates: LessonCandidate[]) {
  candidates.sort(({ moment: a }, { moment: b }) =>
    Number(b.kind === "thrown-win") - Number(a.kind === "thrown-win") ||
    Number(b.tacticalLesson) - Number(a.tacticalLesson) ||
    b.drop - a.drop || a.ply - b.ply);
  const unique = new Map<string, ClassifiedCandidate>();
  for (const { key, moment } of candidates) {
    if (!unique.has(key)) unique.set(key, moment);
  }
  return [...unique.values()];
}

function rankMoments(candidates: LessonCandidate[], maxMoments = DEFAULT_MAX_MOMENTS_PER_GAME) {
  const capacity = Math.max(0, Math.min(maxMoments, DEFAULT_MAX_MOMENTS_PER_GAME));
  return uniqueMoments(candidates).slice(0, capacity).sort((a, b) => a.ply - b.ply);
}

/** Scan-only projection for callers without a search service. It never asserts a confirmed threat. */
export function selectMomentsByWinDrop(
  moves: ReadonlyArray<CandidateMoveInput>,
  playerColor: Color,
  options?: { maxMoments?: number },
): ClassifiedCandidate[] {
  const player = chessColor(playerColor);
  const candidates: LessonCandidate[] = [];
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
    if (candidate) candidates.push(lessonCandidate(candidate, before));
  }
  return rankMoments(candidates, options?.maxMoments);
}

interface ScanCandidate {
  readonly ply: number;
  readonly canConvert: boolean;
  readonly conversionCandidate: boolean;
  readonly priority: number;
}

export async function classifyReviewedGame(input: {
  readonly moves: ReadonlyArray<Move>;
  readonly evaluations: ReadonlyArray<PositionEvaluation>;
  readonly playerColor: Color;
  readonly result: GameOutcome;
  readonly termination: string;
  readonly maxMoments?: number;
  readonly search: ReviewSearch;
  readonly confirmationProfile?: ConfirmationProfile;
  readonly confirmationConcurrency?: number;
  readonly isUnavailableProbe?: (error: unknown) => boolean;
  readonly maxConversionCandidates?: number;
  readonly scanMargin?: number;
  readonly exactConversion?: ExactConversionProbe;
  readonly onConversionEntry?: (entry: ConversionEntry | null) => void;
}): Promise<ClassifiedCandidate[]> {
  const { moves, evaluations, playerColor, result, termination, search } = input;
  if (!moves.length) {
    input.onConversionEntry?.(null);
    return [];
  }
  const profile = input.confirmationProfile ?? DEFAULT_CONFIRMATION_PROFILE;
  const scanMargin = input.scanMargin ?? RECHECK_MARGIN;
  const capacity = Math.max(0, Math.min(input.maxMoments ?? DEFAULT_MAX_MOMENTS_PER_GAME, DEFAULT_MAX_MOMENTS_PER_GAME));
  const firstFen = moves[0]!.before;
  const board = new Chess(firstFen);
  const player = chessColor(playerColor);
  const candidates: LessonCandidate[] = [];
  const scan: ScanCandidate[] = [];
  let entry: Pick<ConversionEvidence, "entry" | "entryPly"> | undefined;

  for (const [ply, move] of moves.entries()) {
    if (board.isGameOver()) break;
    if (board.turn() === player) {
      const best = evaluations[ply]!;
      const reply = evaluations[ply + 1]!;
      const beforeWin = scoreFor(best, player, player);
      const afterWin = scoreFor(reply, replyColor(player), player);
      const pieces = nonPawnPieces(move.before);
      if (!entry && pieces <= 6 && beforeWin >= CONVERSION_WIN) {
        entry = { entryPly: ply, entry: materialSignature(board, player) };
      }
      const played = scoreAfterMove(reply);
      const canConvert = result !== "win" && pieces <= 6;
      const conversionCandidate = canConvert && (conversionCrossing(beforeWin, afterWin, pieces, scanMargin) ||
          Boolean(input.exactConversion && beforeWin >= CONVERSION_WIN));
      const ordinary = ordinaryDrop(beforeWin, afterWin, scanMargin);
      const attack = best.pv[0] !== move.lan && tacticalDrop(best, played, beforeWin, afterWin, scanMargin)
        ? attackTactics(board, best, { ...played, pv: [move.lan, ...reply.pv] }, move)
        : new Map<MomentMotif, string>();
      if (capacity > 0 && (ordinary || attack.size || conversionCandidate) && board.moves().length > 1) {
        const mateBonus = shortMate(best) && !shortMate(played) ? 20 : 0;
        scan.push({ ply, canConvert, conversionCandidate, priority: beforeWin - afterWin + (attack.size ? 8 : 0) + mateBonus });
      }
    }
    board.move(move);
  }

  const concurrency = Math.max(1, Math.floor(input.confirmationConcurrency ?? 1));
  let rechecksLeft = profile.maxRechecks ?? MAX_RECHECKS;
  let threwWin = false;

  async function probe(candidate: ScanCandidate) {
    const { ply } = candidate;
    const canConvert = candidate.canConvert && !threwWin;
    const move = moves[ply]!;
    const before = new Chess(firstFen);
    for (let i = 0; i < ply; i++) before.move(moves[i]!);
    const after = copyPosition(before);
    after.move(move);
    const exact = canConvert ? await input.exactConversion?.(before, after, move) : undefined;
    const confirmed = await confirmMove(before, after, move, profile.nodes, search, canConvert, exact);
    return { ply, move, before, after, exact, confirmed, canConvert };
  }

  type Probe = Awaited<ReturnType<typeof probe>>;
  async function settle(probe: Probe, recheck: boolean): Promise<Probe> {
    const { before, after, move, exact, canConvert } = probe;
    let { confirmed } = probe;
    if (confirmed?.recheck) {
      const second = recheck ? await confirmMove(before, after, move, profile.recheckNodes, search, canConvert, exact) : null;
      if (!second || second.ordinary !== confirmed.ordinary || second.conversion !== confirmed.conversion ||
        second.newMate !== confirmed.newMate ||
        (second.attack.size === 0) !== (confirmed.attack.size === 0) ||
        (!confirmed.incompleteThreat && second.threat?.uci !== confirmed.threat?.uci)) {
        confirmed = null;
      } else {
        confirmed = second;
      }
    }
    if (confirmed?.conversion && exact && input.exactConversion) {
      const alternative = playLine(before, confirmed.best.pv, 1).moves[0]!;
      const alternativeBoard = copyPosition(before);
      alternativeBoard.move(alternative);
      const verified = await input.exactConversion(before, alternativeBoard, alternative);
      if (!verified || keepsWin(confirmed.beforeWin, 0, verified) !== true) {
        confirmed = { ...confirmed, conversion: false };
      }
    }
    return { ...probe, confirmed };
  }

  async function confirmBatch(batch: ReadonlyArray<ScanCandidate>) {
    const primaries = await finishBatch(batch.map(probe), input.isUnavailableProbe);
    const verified = await finishBatch(primaries.map((probe) => {
      const recheck = Boolean(probe.confirmed?.recheck && rechecksLeft > 0);
      if (recheck) rechecksLeft--;
      return settle(probe, recheck);
    }), input.isUnavailableProbe);
    for (const { ply, move, before, after, exact, confirmed } of verified) {
      if (!confirmed || confirmed.inverted) continue;
      const conversionLost: boolean = confirmed.conversion && !threwWin;
      if (!confirmed.ordinary && !conversionLost && !confirmed.attack.size) continue;
      if (conversionLost && (entry === undefined || entry.entryPly > ply)) {
        entry = { entryPly: ply, entry: materialSignature(before, player) };
      }
      const conversion: ConversionEvidence | undefined = conversionLost ? {
        ...entry!,
        position: materialSignature(before, player),
        source: exact ? "tablebase" : "engine",
        result,
        termination,
      } : undefined;
      if (conversion) threwWin = true;
      const candidate = annotate({
        ply, moverColor: playerColor, fenBefore: move.before, fenAfter: move.after,
        evalBefore: evaluations[ply]!, evalAfter: evaluations[ply + 1]!,
      }, before, after, confirmed.best, confirmed.played, confirmed, confirmed.punishLine,
      confirmed.threat ?? undefined, conversion, true, confirmed.attack);
      if (candidate) candidates.push(lessonCandidate(candidate, before));
    }
  }

  const conversions = scan.filter(({ conversionCandidate }) => conversionCandidate)
    .slice(0, Math.max(0, input.maxConversionCandidates ?? scan.length));
  let checkedConversions = 0;
  while (!threwWin && checkedConversions < conversions.length) {
    const batch = conversions.slice(checkedConversions, checkedConversions + Math.min(concurrency, capacity));
    await confirmBatch(batch);
    checkedConversions += batch.length;
  }

  const ordinary = [...scan.filter(({ conversionCandidate }) => !conversionCandidate), ...conversions.slice(checkedConversions)]
    .sort((a, b) => b.priority - a.priority || a.ply - b.ply)
    .slice(0, profile.maxCandidates ?? MAX_CONFIRMATION_CANDIDATES);
  for (let start = 0; start < ordinary.length;) {
    const remaining = capacity - uniqueMoments(candidates).filter(({ tacticalLesson }) => tacticalLesson).length;
    if (remaining <= 0) break;
    const batch = ordinary.slice(start, start + Math.min(concurrency, remaining));
    await confirmBatch(batch);
    start += batch.length;
  }
  input.onConversionEntry?.(entry ? { ...entry, version: CONVERSION_VERSION, result, termination } : null);
  return rankMoments(candidates, input.maxMoments);
}

function replyColor(player: ChessColor): ChessColor {
  return player === "w" ? "b" : "w";
}


// Let all in-flight probes checkpoint before a slice handles the first error.
async function finishBatch<T>(
  pending: ReadonlyArray<Promise<T>>, isUnavailable?: (error: unknown) => boolean,
): Promise<T[]> {
  const values = await Promise.allSettled(pending);
  const results: T[] = [];
  for (const value of values) {
    if (value.status === "fulfilled") results.push(value.value);
    else if (!isUnavailable?.(value.reason)) throw value.reason;
  }
  return results;
}

/**
 * Says whose move a tactic line is: "Rxf7# gives checkmate." becomes
 * "You had Rxf7#, which gives checkmate." (or "Your opponent has …").
 */
export function attributeMove(owner: "You had" | "Your opponent has", san: string, lesson: string): string {
  if (lesson.startsWith(`${san} `)) return `${owner} ${san}, which ${lesson.slice(san.length + 1)}`;
  return owner === "You had" ? `${san} starts the tactic. ${lesson}` : `Your opponent can start with ${san}. ${lesson}`;
}
