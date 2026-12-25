import { Chess, type Move, type PieceSymbol, type Square } from "chess.js";
import { passPosition } from "../domain/threats.ts";

// The opponent has just moved. Ask what that piece could legally take if we
// stood still. A pinned attacker may cover a square without being able to take.
export function attackTargets(fen: string, from: string) {
  const turn = passPosition(new Chess(fen));
  return [...new Set(turn?.moves({ square: from as Square, verbose: true })
    .filter(move => move.captured).map(move => move.to) ?? [])];
}

export function markAttacks(targets: readonly string[], marks: ReadonlySet<string>) {
  const correct = targets.filter(s => marks.has(s));
  const missed = targets.filter(s => !marks.has(s));
  const wrong = [...marks].filter(s => !targets.includes(s));
  return { correct, missed, wrong, right: !missed.length && !wrong.length };
}

/** A capture on one square and what it wins there once both sides have taken, in centipawns. */
export type Take = { from: Square; to: Square; piece: PieceSymbol; captured: PieceSymbol; gain: number };
const VALUE: Record<PieceSymbol, number> = { p: 100, n: 300, b: 300, r: 500, q: 900, k: 0 };
const worth = (move: Move) => VALUE[move.captured!] + (move.promotion ? VALUE[move.promotion] - VALUE.p : 0);

/** Try captures by playing them. chess.js decides what is legal; listing every move first is ten times slower. */
function eachCapture(board: Chess, squares: readonly Square[], visit: (move: Move) => void) {
  const us = board.turn();
  for (const to of squares) for (const from of board.attackers(to, us)) {
    let move;
    // A pinned piece attacks the square and still can't take. Promoting to a queen stands for all promotions.
    try { move = board.move({ from, to, promotion: "q" }); } catch { continue; }
    visit(move);
    board.undo();
  }
}
const victims = (board: Chess) => board.board().flat()
  .flatMap(piece => piece && piece.color !== board.turn() && piece.type !== "k" ? [piece] : [])
  .sort((a, b) => VALUE[b.type] - VALUE[a.type]).map(piece => piece.square);

/** What taking back on this square wins for the side to move, which may also leave it. */
function takeBack(board: Chess, square: Square): number {
  let best = 0;
  eachCapture(board, [square], move => { best = Math.max(best, worth(move) - takeBack(board, square)); });
  return best;
}

/**
 * What the side to move can take. Null where one square does not tell the story: a check, a pawn about to
 * promote by taking, or en passant.
 */
export function takes(board: Chess): Take[] | null {
  if (board.isCheck() || board.fen().split(" ")[3] !== "-") return null;
  const all: Take[] = [];
  let promotes = false;
  eachCapture(board, victims(board), move => {
    promotes ||= !!move.promotion;
    all.push({ from: move.from, to: move.to, piece: move.piece, captured: move.captured!, gain: worth(move) - takeBack(board, move.to) });
  });
  return promotes ? null : all;
}

/** The most the side to move gets out of captures on the whole board; it may also stop. NaN when there are too many to be sure. */
function quiet(board: Chess, budget: { left: number }, depth = 6): number {
  if (!depth || budget.left-- <= 0) return NaN;
  let best = 0;
  eachCapture(board, victims(board), move => {
    if (worth(move) > best) best = Math.max(best, worth(move) - quiet(board, budget, depth - 1));
  });
  return best;
}
const matesNow = (board: Chess) => board.moves().some(san => san.endsWith("#"));

/**
 * Trades on one square can mislead when another capture is waiting, or a mate. Keep a board only when captures
 * all over it come to the same answer: the claimed one wins, no other one does, and nobody mates at once.
 */
export function provesTake(board: Chess, all: readonly Take[], best: Take | null): boolean {
  const budget = { left: 80 };
  for (const take of all) {
    if (best && take.to === best.to && take !== best) continue;
    board.move({ from: take.from, to: take.to });
    const net = VALUE[take.captured] - quiet(board, budget);
    board.undo();
    if (Number.isNaN(net) || (net > 0) !== (take === best)) return false;
  }
  if (matesNow(board)) return false;
  if (!best) return true;
  board.move({ from: best.from, to: best.to });
  const mated = matesNow(board);
  board.undo();
  return !mated;
}
