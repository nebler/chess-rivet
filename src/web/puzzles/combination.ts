import { Chess, type Move, type Square } from "chess.js";
import { onRay } from "../../domain/motifs.ts";
import type { LineStep } from "../../domain/types.ts";
import { PIECE } from "../moveCaption.ts";

const attack = (from: Square, to: Square) => ({ from, to, tone: "good" as const });

/** Look behind the king only when the recorded line actually reaches that piece. */
export function checkingIdea(board: Chess, move: Move, reply?: LineStep, finish?: LineStep) {
  if (!board.isCheck() || board.isCheckmate()) return null;
  const king = board.board().flat().find(p => p?.type === "k" && p.color === board.turn())!.square;
  const checkers = board.attackers(king, move.color);
  const arrows = checkers.map(from => attack(from, king));
  const target = finish?.to as Square | undefined;
  const victim = target && board.get(target);
  const captures = target && victim && victim.color !== move.color && reply?.from === king &&
    finish?.from === move.to && finish.san.includes("x");
  if (checkers.length > 1) {
    if (captures && board.attackers(target, move.color).includes(move.to)) arrows.push(attack(move.to, target));
    const pair = checkers.map(square => PIECE[board.get(square)!.type]).join(" and ");
    return { title: "Double check", text: `Your ${pair} both give check. Only the king can move.`, arrows, rays: [] };
  }
  if (captures && checkers.includes(move.to) && onRay(move.to, king, target)) {
    return { title: "A skewer", text: `Your ${PIECE[move.promotion ?? move.piece]} checks the king. The ${PIECE[victim.type]} on ${target} is behind it.`,
      arrows, rays: [{ from: king, to: target }] };
  }
  return null;
}
