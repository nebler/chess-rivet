import { Chess, type PieceSymbol, type Square } from "chess.js";
import type { GameSheet } from "./game-sheet.ts";
import { captureExchange, material, playLine } from "./threats.ts";

/**
 * One fact, two pages: what a move costs in material.
 *
 * Review's note and the Analysis headline used to count the same line in two ways (another
 * length, trades cancelled on one page and not the other), so one mistake could read "loses a
 * knight for a pawn" here and "lost a queen and a knight for a queen and a pawn" there. Both
 * are now worded from this fact, and both show the line it was counted on.
 *
 * The fact compares what each side has before the move with what each side has at the end of
 * the saved reply line. Like-for-like trades cancel, and what the move itself took is counted.
 */
export interface PieceCount { readonly type: PieceSymbol; readonly count: number }

export interface MaterialFact {
  /** What the mover ends the line short of, the most valuable first. Never empty. */
  readonly lost: readonly PieceCount[];
  /** What the mover gets for it. */
  readonly won: readonly PieceCount[];
  /** The loss in pawns (knight and bishop 3, rook 5, queen 9). Always above 0. */
  readonly net: number;
}

/** Half-moves of the reply line that are counted and shown. */
export const LINE = 6;
const ORDER = ["q", "r", "b", "n", "p"] as const;
const NAME: Record<PieceSymbol, string> = { p: "pawn", n: "knight", b: "bishop", r: "rook", q: "queen", k: "king" };
const NUMBER = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight"];

/**
 * Null when the line shows no loss for the mover: no reply line, the material is level or better
 * at its end, the game is over there, or the line stops just before the mover takes back.
 */
export function materialFact(fenBefore: string, played: string, reply: readonly string[]): MaterialFact | null {
  const start = new Chess(fenBefore);
  const mover = start.turn();
  const opponent = mover === "w" ? "b" : "w";
  // The move and the six half-moves Review and Analysis show after it.
  const { end, moves } = playLine(start, [played, ...reply.slice(0, LINE)], LINE + 1);
  // The played move alone says nothing about what it allows.
  if (moves.length < 2) return null;
  // A line can stop on the mover's capture, before the opponent takes back. Play that recapture,
  // or half a trade reads as a won piece.
  const last = moves.at(-1)!;
  if (last.captured && last.color === mover && !end.isGameOver()) {
    const back = end.moves({ verbose: true }).filter(m => m.captured && m.to === last.to)
      .map(m => ({ m, gain: captureExchange(end, m) })).sort((a, b) => b.gain - a.gain)[0];
    if (back && back.gain > 0) end.move(back.m);
  }
  const balance = material(end, mover) - material(start, mover);
  if (balance >= 0 || end.isGameOver()) return null;
  // A short line can stop on the opponent's capture, before an obvious recapture.
  if (end.turn() === mover && end.moves({ verbose: true }).some(m => m.captured && captureExchange(end, m) > 0)) return null;
  const lost: PieceCount[] = [], won: PieceCount[] = [];
  for (const type of ORDER) {
    const lead = (board: Chess) => board.findPiece({ type, color: mover }).length - board.findPiece({ type, color: opponent }).length;
    const diff = lead(end) - lead(start);
    if (diff) (diff < 0 ? lost : won).push({ type, count: Math.abs(diff) });
  }
  return lost.length ? { lost, won, net: -balance / 100 } : null;
}

/**
 * The fact for one move of a reviewed game, counted on the sheet's own reply line.
 * When the game ended on the engine's capture of a piece (a resignation, usually), only that
 * capture is counted: trades the engine imagines beyond the end of the game never happened.
 */
export function sheetMaterial(sheet: GameSheet, ply: number): MaterialFact | null {
  const move = sheet.moves[ply], before = sheet.positions[ply], after = sheet.positions[ply + 1];
  if (!move || !before || !after) return null;
  try {
    const last = sheet.moves[ply + 1];
    const ended = last && ply + 2 === sheet.moves.length && last.uci === after.pv[0];
    const taken = ended ? new Chess(after.fen).get(last.uci.slice(2, 4) as Square)?.type : undefined;
    return materialFact(before.fen, move.uci, taken && taken !== "p" ? [last!.uci] : after.pv);
  } catch { return null; }
}

const words = (pieces: readonly PieceCount[]) => pieces
  .map(({ type, count }) => count === 1 ? `a ${NAME[type]}` : `${NUMBER[count] ?? count} ${NAME[type]}s`).join(" and ");

/**
 * The words both pages use: "a rook and a pawn for a bishop". Null when the trade is too
 * tangled to say in one breath. Then neither page names material and both give the win chance.
 */
export function materialWords(fact: MaterialFact): string | null {
  if (fact.lost.length > 2 || fact.won.length > 1) return null;
  return words(fact.lost) + (fact.won.length ? " for " + words(fact.won) : "");
}

/**
 * May a sentence name this one piece as what the move loses? Only when it is the most valuable
 * thing the fact says is lost. A named price ("for a bishop") must be something the fact says is
 * won, and "and a pawn" a pawn it says is lost. Review's specific notes pass through here, so a
 * note can add where and how a piece is lost but can never name a piece the fact does not.
 */
export function namesLoss(fact: MaterialFact | null, type: PieceSymbol, price?: PieceSymbol | null, pawn = false): boolean {
  if (!fact || fact.lost[0]?.type !== type) return false;
  if (price && !fact.won.some(p => p.type === price)) return false;
  return !pawn || fact.lost.some(p => p.type === "p");
}
