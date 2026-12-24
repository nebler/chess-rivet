import { Chess, type Square } from "chess.js";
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
