import { Chess, type Move, type Square } from "chess.js";
import { onRay } from "../../domain/motifs.ts";
import type { LineStep } from "../../domain/types.ts";
import { immediate } from "../analysis/shared/lesson.ts";
import { PIECE } from "../moveCaption.ts";

const attack = (from: Square, to: Square) => ({ from, to, tone: "good" as const });

/** Look behind the king only when the recorded line actually reaches that piece. */
export function checkingIdea(board: Chess, move: Move, reply?: LineStep, finish?: LineStep, hideTarget = false) {
  if (!board.isCheck() || board.isCheckmate()) return null;
  const king = board.board().flat().find(p => p?.type === "k" && p.color === board.turn())!.square;
  const checkers = board.attackers(king, move.color);
  const arrows = checkers.map(from => attack(from, king));
  const target = finish?.to as Square | undefined;
  const victim = target && board.get(target);
  const captures = target && victim && victim.color !== move.color && reply?.from === king &&
    finish?.from === move.to && finish.san.includes("x");
  if (checkers.length > 1) {
    const rays = !hideTarget && captures && board.attackers(target, move.color).includes(move.to)
      ? [{ from: move.to, to: target }] : [];
    const pair = checkers.map(square => PIECE[board.get(square)!.type]).join(" and ");
    const text = rays.length && victim
      ? `The king must move. Your ${PIECE[move.promotion ?? move.piece]} also attacks the ${PIECE[victim.type]} on ${target}.`
      : `Your ${pair} both give check. Only the king can move.`;
    return { title: rays.length ? "Double check and a fork" : "Double check", text, arrows, rays };
  }
  if (captures && checkers.includes(move.to) && onRay(move.to, king, target)) {
    if (hideTarget) return { title: "A skewer",
      text: `Your ${PIECE[move.promotion ?? move.piece]} checks the king. Look along the same line behind it.`, arrows, rays: [] };
    return { title: "A skewer", text: `Your ${PIECE[move.promotion ?? move.piece]} checks the king. The ${PIECE[victim.type]} on ${target} is behind it.`,
      arrows, rays: [{ from: king, to: target }] };
  }
  return null;
}

/** Require both a lost guard and a legal reply that cannot be recaptured immediately. */
export function lostGuard(root: Chess, played?: LineStep, reply?: LineStep) {
  if (!played || !reply?.san.includes("x") || reply.san.endsWith("#")) return null;
  const from = played.from as Square, to = reply.to as Square;
  const mover = root.get(from), victim = root.get(to);
  if (!mover || victim?.color !== root.turn() || from === to ||
      !root.attackers(to, root.turn()).includes(from)) return null;
  const position = new Chess(played.fen);
  if (position.attackers(to, root.turn()).length) return null;
  const capture = position.move(reply.uci);
  if (!capture.captured || capture.isEnPassant() || position.isGameOver() ||
      position.moves({verbose:true}).some(m => m.to === to && m.captured)) return null;
  const piece = PIECE[victim.type], attacker = PIECE[capture.piece];
  return { from, to, piece,
    broken: true,
    warning: `Moving your ${PIECE[mover.type]} from ${from} leaves the ${piece} on ${to} undefended. Their ${attacker} can take it.`,
    result: `Their ${attacker} took your ${piece} on ${to}. You can’t take back.`,
    arrow: { from: capture.from, to, tone: "bad" as const } };
}

/** Distinguish an attack that was already there from one uncovered by the king. */
export function captureIdea(check: LineStep | undefined, reply: LineStep | undefined, move: Move) {
  if (!move.captured || !check?.san.endsWith("+") || check.to !== move.from || !reply?.san.startsWith("K")) return null;
  const board = new Chess(check.fen);
  const king = reply.from as Square;
  const checkers = board.attackers(king, move.color);
  const target = board.get(move.to);
  if (!checkers.includes(move.from) || target?.type !== move.captured || target.color === move.color) return null;
  const piece = PIECE[move.piece], victim = PIECE[move.captured];
  const diagram = {
    replyText: `The king moved to ${reply.to}. Your ${piece} can take the ${victim} on ${move.to}.`,
    checks: checkers.map(from => ({ from, to: king })),
    threat: { from: move.from, to: move.to },
  };
  if (onRay(move.from, king, move.to)) {
    const path = move.from[0] === move.to[0] ? "file" : move.from[1] === move.to[1] ? "rank" : "diagonal";
    return { diagram, title: "The skewer pays off", skewer: true, replay: "Replay skewer",
      text: `The king left ${king}, opening the ${path}. You took the ${victim} on ${move.to}.` };
  }
  if (!board.attackers(move.to, move.color).includes(move.from)) return null;
  const other = checkers.find(s => s !== move.from);
  if (other) return { diagram, title: "Double check and a fork", skewer: false, replay: "Replay fork",
    text: `Your ${piece} forked king and ${victim} from ${move.from}. You took the ${victim} on ${move.to}.` };
  return { diagram, title: "The fork pays off", skewer: false, replay: "Replay fork",
    text: `From ${move.from}, your ${piece} attacked both king and ${victim}. When the king moved, you took the ${victim} on ${move.to}.` };
}

/** Show one legal illustration, never claim a forced win or an engine line. */
export function forkExample(move: Move) {
  const board = new Chess(move.after);
  if (!board.isCheck() || board.isGameOver()) return;
  const cue = immediate(board, move, move.color);
  const target = cue.targets[1];
  if (!target || cue.from !== move.to || board.get(cue.targets[0]!)?.type !== "k") return;
  for (const reply of board.moves({ verbose: true })) {
    if (reply.piece !== "k" || reply.captured) continue;
    const after = new Chess(reply.after);
    const take = after.moves({ square: move.to, verbose: true }).find(m => m.to === target && m.captured);
    if (!take) continue;
    const finish = new Chess(take.after);
    if (!finish.isDraw() && !finish.moves({ verbose: true }).some(m => m.to === take.to && m.captured)) {
      return { reply, take };
    }
  }
}

/** One short, legal exchange after a puzzle ends. Only show a clean, same-piece
 * trade with no further capture on that square. This is never part of grading. */
export function tradeExample(last: LineStep, before: string, check?: LineStep, block?: LineStep) {
  if (!last.san.includes("x") || last.san.endsWith("#")) return;
  const target = last.to as Square;
  const board = new Chess(last.fen);
  const piece = board.get(target)?.type;
  if (!piece || !["q", "r", "b", "n"].includes(piece) || board.isGameOver()) return;
  if (!last.san.startsWith(piece.toUpperCase()) || new Chess(before).get(target)?.type !== piece) return;
  const recaptures = (pos: Chess) => pos.moves({ verbose: true }).filter(m =>
    m.to === target && m.captured === piece && m.piece === piece);
  const [reply] = recaptures(board);
  if (!reply) return;
  const after = new Chess(reply.after);
  if (after.isGameOver()) return;
  const [take] = recaptures(after);
  if (!take) return;
  const end = new Chess(take.after);
  if (end.isDraw() || end.moves({verbose:true}).some(m => m.captured && m.to === target)) return;
  // The piece that gave check may still be attacked by the blocker.
  const exposed = check?.san.endsWith("+") && check.to !== target && block
    ? end.moves({ verbose: true }).find(m => m.captured && !m.promotion && m.to === check.to && m.from === block.to)
    : undefined;
  return { reply, take, exposed };
}

/** A checking move vacates a square that a sliding piece crosses on the next capture. */
export function clearance(check?: LineStep, reply?: LineStep, take?: LineStep) {
  if (!check?.san.endsWith("+") || !reply || !take?.san.includes("x")
    || !onRay(take.from as Square, check.from as Square, take.to as Square)) return;
  const position = new Chess(check.fen);
  const mover = position.get(check.to as Square);
  const slider = position.get(take.from as Square);
  if (!mover || !slider || mover.color !== slider.color || !"qrb".includes(slider.type)) return;
  const king = position.board().flat().find(p => p?.type === "k" && p.color === position.turn());
  const block = king && position.attackers(king.square, mover.color).includes(check.to as Square)
    && onRay(check.to as Square, reply.to as Square, king.square);
  return { check, reply, take, block, mover: PIECE[mover.type], slider: PIECE[slider.type] };
}
