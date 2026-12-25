import { Chess, type Color, type Move, type PieceSymbol, type Square } from "chess.js";
import type { LineStep, PositionEvaluation } from "./types.ts";

const PIECE_VALUE: Record<PieceSymbol, number> = { p: 100, n: 300, b: 300, r: 500, q: 900, k: 0 };
const MATERIAL_FLOOR = PIECE_VALUE.p;
const CONSEQUENCE_PLIES = 4;
export const SCAN_NODES = 100_000;
export const CONFIRM_NODES = 300_000;
export const RECHECK_NODES = 600_000;
export const MOVE_TOLERANCE = 5;
export const DROP_THRESHOLD = 12;
export const RECHECK_MARGIN = 2;

export type ReviewSearch = (board: Chess, nodes: number, move?: string) => Promise<PositionEvaluation>;

/**
 * The same position with the same past, so repetitions and the fifty moves still count. Copies the fields instead of
 * playing the game again: that took 15 seconds for a game of 200 moves, on the thread that also answers every page.
 */
export function copyPosition(board: Chess): Chess {
  const copy = Object.create(Chess.prototype) as Record<string, unknown>;
  for (const [key, value] of Object.entries(board) as [string, unknown][]) {
    copy[key] = Array.isArray(value) ? value.slice() : value instanceof Map ? new Map(value)
      : value && typeof value === "object" ? { ...value } : value;
  }
  return copy as unknown as Chess;
}

export function terminalScore(board: Chess): PositionEvaluation | null {
  if (board.isCheckmate()) return { cp: -10_000, mate: true, mateIn: 0, pv: [] };
  if (board.isDraw()) return { cp: 0, mate: false, mateIn: null, pv: [] };
  return null;
}

/** The one win-chance curve (the Lichess logistic), unrounded. Every other score is built on it. */
export function winChance(cp: number): number {
  return 100 / (1 + Math.exp(-0.00368208 * cp));
}

/** Scores beyond a full extra queen all read as won; the curve is flat there anyway. */
export const WIN_CHANCE_CP_LIMIT = 1000;

export function scoreFor(evaluation: PositionEvaluation, turn: Color, player: Color): number {
  const cp = turn === player ? evaluation.cp : -evaluation.cp;
  if (evaluation.mateIn != null) {
    if (evaluation.mateIn === 0) return turn === player ? 0 : 100;
    return (evaluation.mateIn > 0) === (turn === player) ? 100 : 0;
  }
  if (evaluation.mate) return cp > 0 ? 100 : 0;
  return winChance(Math.max(-WIN_CHANCE_CP_LIMIT, Math.min(WIN_CHANCE_CP_LIMIT, cp)));
}

/** The whole-number win chance shown to the player. Round here and nowhere else. */
export function winPercent(evaluation: PositionEvaluation, turn: Color, player: Color): number {
  return Math.round(scoreFor(evaluation, turn, player));
}

/** The same number for a bare engine score from the side to move (mates arrive as ±(10000 − distance)). */
export function winPercentOfCp(cp: number): number {
  return winPercent({ cp, mate: Math.abs(cp) >= 9000, pv: [] }, "w", "w");
}

export function meetsThreshold(value: number, threshold: number): boolean {
  return value >= threshold - 1e-10;
}

export function playLine(board: Chess, pv: ReadonlyArray<string>, limit = 6): {
  readonly end: Chess;
  readonly steps: LineStep[];
  readonly moves: Move[];
} {
  const end = copyPosition(board);
  const steps: LineStep[] = [];
  const moves: Move[] = [];
  for (const uci of pv.slice(0, limit)) {
    if (end.isGameOver() || !/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(uci)) break;
    try {
      const move = end.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), ...(uci[4] && { promotion: uci[4] }) });
      if (move.lan !== uci) break;
      steps.push({ uci, san: move.san, from: move.from, to: move.to, fen: move.after });
      moves.push(move);
    } catch {
      break;
    }
  }
  return { end, steps, moves };
}

export function passPosition(board: Chess): Chess | null {
  if (board.isCheck() || board.isGameOver()) return null;
  const [placement, turn, castling, , halfmove, fullmove] = board.fen().split(" ");
  if (Number(halfmove) >= 99) return null;
  try {
    const passed = new Chess([
      placement, turn === "w" ? "b" : "w", castling, "-", Number(halfmove) + 1,
      Number(fullmove) + (turn === "b" ? 1 : 0),
    ].join(" "));
    if (passed.isCheck() || passed.isGameOver()) return null;
    return passed;
  } catch {
    return null;
  }
}

export function victimSquare(move: Move): Square {
  return move.isEnPassant() ? `${move.to[0]}${move.from[1]}` as Square : move.to;
}

function captureGain(move: Move): number {
  const captured = move.captured ? PIECE_VALUE[move.captured] : 0;
  const promotion = move.promotion ? PIECE_VALUE[move.promotion] - PIECE_VALUE.p : 0;
  return captured + promotion;
}

function bestRecapture(board: Chess, square: Square): number {
  let best = 0;
  // Only pieces that attack the square can take on it. Asking for every legal move is about ten times slower.
  const captures = board.attackers(square, board.turn())
    .flatMap((from) => board.moves({ verbose: true, square: from }))
    .filter((move) => move.to === square && move.captured);
  for (const capture of captures) best = Math.max(best, exchange(capture));
  return best;
}

/** The move already holds the board after it. Playing it again would first look for every legal move. */
function exchange(capture: Move): number {
  return captureGain(capture) - bestRecapture(new Chess(capture.after, { skipValidation: true }), capture.to);
}

/** What a capture wins once both sides have taken on that square. `capture` is one of `board`'s own moves. */
export function captureExchange(_board: Chess, capture: Move): number {
  return exchange(capture);
}

export function material(board: Chess, attacker: Color): number {
  return board.board().flat().reduce((total, piece) => {
    if (!piece) return total;
    return total + PIECE_VALUE[piece.type] * (piece.color === attacker ? 1 : -1);
  }, 0);
}

interface CaptureProof {
  readonly win: number;
  readonly materialGain: number;
  readonly line: LineStep[];
}

async function verifyCapture(
  root: Chess,
  move: Move,
  player: Color,
  search: ReviewSearch,
  nodes: number,
): Promise<CaptureProof | "short" | null> {
  const evaluation = await search(root, nodes, move.lan);
  const { end, steps } = playLine(root, evaluation.pv, CONSEQUENCE_PLIES);
  if (steps[0]?.uci !== move.lan) return null;
  const terminal = terminalScore(end);
  if (!terminal && steps.length < CONSEQUENCE_PLIES) return "short";
  if (terminal && (!terminal.mate || end.turn() !== player)) return null;
  const win = scoreFor(evaluation, root.turn(), player);
  if (win === 100) return null;
  const materialGain = material(end, root.turn()) - material(root, root.turn());
  if (materialGain < MATERIAL_FLOOR) return null;
  return { win, materialGain, line: steps };
}

export interface ConfirmedThreat {
  readonly square: Square;
  readonly uci: string;
  readonly victim: PieceSymbol;
  readonly victimColor: Color;
  readonly syntheticFen: string;
  readonly syntheticLine: ReadonlyArray<LineStep>;
  readonly materialGain: number;
  readonly win: number;
  readonly punishLine: ReadonlyArray<LineStep>;
  readonly defenseLine: ReadonlyArray<LineStep>;
}

export interface ThreatInput {
  readonly before: Chess;
  readonly after: Chess;
  readonly played: Move;
  readonly best: PositionEvaluation;
  readonly strongestReply: PositionEvaluation;
  readonly search: ReviewSearch;
  readonly nodes: number;
}

export async function confirmThreat(input: ThreatInput): Promise<{
  readonly threat: ConfirmedThreat | null;
  readonly recheck: boolean;
  readonly incomplete: boolean;
}> {
  const { before, after, played, best, strongestReply, search, nodes } = input;
  const pass = passPosition(before);
  const none = { threat: null, recheck: false, incomplete: false };
  if (!pass || after.isGameOver()) return none;
  const player = before.turn();
  const baseline = scoreFor(best, player, player);
  const replyWin = scoreFor(strongestReply, after.turn(), player);
  let recheck = false;
  let incomplete = false;
  const near = (value: number, gate: number) => {
    recheck ||= Math.abs(value - gate) <= RECHECK_MARGIN;
  };

  const available = pass.moves({ verbose: true }).filter((capture) =>
    capture.captured && captureExchange(pass, capture) >= MATERIAL_FLOOR);
  const replies = after.moves({ verbose: true });
  const replyTo = (capture: Move) => replies.find((move) => move.lan === capture.lan &&
    move.captured === capture.captured && victimSquare(move) === victimSquare(capture));
  if (!available.some((capture) => played.from !== victimSquare(capture) && replyTo(capture))) return none;

  const byVictim = new Map<Square, { capture: Move; proof: CaptureProof }[]>();
  for (const capture of available) {
    if (nodes > SCAN_NODES) {
      const scan = await search(pass, SCAN_NODES, capture.lan);
      if (!meetsThreshold(baseline - scoreFor(scan, pass.turn(), player), DROP_THRESHOLD - RECHECK_MARGIN)) continue;
    }
    const proof = await verifyCapture(pass, capture, player, search, nodes);
    if (proof === "short") {
      incomplete = true;
      recheck = true;
      continue;
    }
    if (!proof) continue;
    near(baseline - proof.win, DROP_THRESHOLD);
    if (!meetsThreshold(baseline - proof.win, DROP_THRESHOLD)) continue;
    const square = victimSquare(capture);
    const group = byVictim.get(square) ?? [];
    group.push({ capture, proof });
    byVictim.set(square, group);
  }
  if (incomplete || byVictim.size !== 1) return { threat: null, recheck, incomplete };

  const [square, captures] = [...byVictim][0]!;
  // The actual move must leave the same victim on the original square.
  if (played.from === square ||
    (played.isKingsideCastle() && square === `h${played.from[1]}`) ||
    (played.isQueensideCastle() && square === `a${played.from[1]}`)) {
    return { threat: null, recheck, incomplete };
  }
  for (const { capture, proof } of captures) {
    const reply = replyTo(capture);
    if (!reply) continue;
    const punishment = await verifyCapture(after, reply, player, search, nodes);
    if (punishment === "short") {
      incomplete = true;
      recheck = true;
      continue;
    }
    if (!punishment) continue;
    near(baseline - punishment.win, DROP_THRESHOLD);
    near(Math.abs(punishment.win - replyWin), MOVE_TOLERANCE);
    if (!meetsThreshold(baseline - punishment.win, DROP_THRESHOLD) ||
      !meetsThreshold(MOVE_TOLERANCE, Math.abs(punishment.win - replyWin)) ||
      (replyWin === 0 && punishment.win !== 0)) continue;

    const defenses = before.moves({ verbose: true }).sort(
      (a, b) => Number(b.lan === best.pv[0]) - Number(a.lan === best.pv[0]),
    );
    for (const defense of defenses) {
      if (defense.lan === played.lan) continue;
      const child = copyPosition(before);
      child.move(defense);
      const terminal = terminalScore(child);
      const result = defense.lan === best.pv[0] ? best
        : terminal ? { ...terminal, cp: -terminal.cp, mateIn: terminal.mate ? 1 : null, pv: [defense.lan] }
        : await search(before, nodes, defense.lan);
      const line = playLine(before, result.pv).steps;
      if (line[0]?.uci !== defense.lan) continue;
      const score = scoreFor(result, player, player);
      near(baseline - score, MOVE_TOLERANCE);
      if (!meetsThreshold(MOVE_TOLERANCE, baseline - score) || (score === 0 && baseline > 0)) continue;
      const stillLegal = !terminal && child.moves({ verbose: true }).some((move) =>
        move.lan === capture.lan && move.captured === capture.captured && victimSquare(move) === square);
      if (stillLegal) {
        const answer = await search(child, nodes, capture.lan);
        if (playLine(child, answer.pv, 1).steps[0]?.uci !== capture.lan) continue;
        const answerWin = scoreFor(answer, child.turn(), player);
        near(baseline - answerWin, MOVE_TOLERANCE);
        if (!meetsThreshold(MOVE_TOLERANCE, baseline - answerWin) || (answerWin === 0 && baseline > 0)) continue;
      }
      return {
        recheck,
        incomplete,
        threat: {
          square, uci: capture.lan, victim: capture.captured!, victimColor: player, syntheticFen: pass.fen(),
          syntheticLine: proof.line, materialGain: punishment.materialGain, win: punishment.win,
          punishLine: punishment.line, defenseLine: line,
        },
      };
    }
  }
  return { threat: null, recheck, incomplete };
}
