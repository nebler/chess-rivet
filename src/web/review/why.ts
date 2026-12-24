import { Chess, type Move, type Square } from "chess.js";
import { costOf, missedBy } from "../../domain/reason.ts";
import { captureExchange, passPosition } from "../../domain/threats.ts";
import type { Color } from "../../domain/types.ts";
import type { ReviewedMove } from "../../server/analysis/review-types.ts";
import { immediate } from "../analysis/shared/lesson.ts";
import { PIECE } from "../moveCaption.ts";
import { canTradeAttacker } from "../recapture.ts";

type Input = Pick<ReviewedMove, "color" | "san" | "fenBefore" | "fenAfter" | "best" | "bestLine" | "reply" | "replyLine" | "note">;

/**
 * What the server writes when it has no cause to name: the win chances, which already stand beside the move,
 * the material a whole line costs, or a pawn that falls some moves later.
 */
const NO_CAUSE = /^Your win chance was \d+% with .+ and \d+% after .+\.$|^\S+ was best, with \d+% for you instead of \d+%\.$|^In this line, |^After \S+, \S+ leads to \S+, winning the pawn on /;

/** A fork or a threat that wins nothing yet in the engine's line. Null when the reply does nothing you can point at. */
function threat(m: Input, whose: string): string | null {
  if (!m.reply) return null;
  const board = new Chess(m.fenAfter);
  const reply = board.move(m.reply.san);
  const cue = immediate(board, reply, reply.color);
  const [a, b] = cue.targets.map(square => board.get(square)!.type);
  if (a && b && cue.targets.length === 2) {
    return `${reply.san} attacks ${a === b ? `both ${whose} ${PIECE[a]}s` : `${whose} ${PIECE[a]} and ${PIECE[b]}`} at once.`;
  }
  // An attacker you can simply take or trade off is no threat.
  if (a && a !== "k" && cue.targets.length === 1 && !reply.captured && !canTradeAttacker(board, reply.to)) return `${reply.san} attacks ${whose} ${PIECE[a]}.`;
  return null;
}

/** Could the piece have been taken at a profit where it stood, and not where it goes? */
function rescues(best: Move) {
  const wins = (at: Chess, square: Square, least: number) => at.moves({ verbose: true })
    .some(c => c.captured && c.to === square && captureExchange(at, c) >= least);
  const waiting = passPosition(new Chess(best.before));
  return "nbrq".includes(best.piece) && waiting !== null && wins(waiting, best.from, 200) && !wins(new Chess(best.after), best.to, 1);
}

/** "better", and what the better move does on the board at once when there is something to point at. */
function advice(m: Input, whose: string, them: string): string {
  const board = new Chess(m.fenBefore);
  const best = board.move(m.best!.san);
  const same = new Chess(m.fenBefore).move(m.san).from === best.from;
  const taken = new Chess(m.fenBefore).move(m.san);
  // Taking the same piece another way is no difference between the two moves.
  const good = taken.captured && taken.to === best.to ? null : merit(board, best, same ? null : whose);
  if (good) return `better${them}: it ${good}`;
  if (same && best.piece !== "p") return `a better move for ${whose} ${PIECE[best.piece]}`;
  const home = best.color === "w" ? "1" : "8";
  return "nb".includes(best.piece) && best.from[1] === home && best.to[1] !== home && Number(best.before.split(" ")[5]) <= 12
    ? `better${them}: it brings ${whose} ${PIECE[best.piece]} into the game` : "better" + them;
}

/** `whose` is null when the mistake moved the same piece: leaving its square is then no difference. */
function merit(board: Chess, best: Move, whose: string | null): string | null {
  const before = new Chess(best.before);
  if (best.captured && captureExchange(before, best) >= 100) {
    return `takes the ${PIECE[best.captured]} on ${best.isEnPassant() ? best.to[0]! + best.from[1] : best.to}`;
  }
  const cue = immediate(board, best, best.color);
  const [a, b] = cue.targets.map(square => board.get(square)!.type);
  if (a && b && cue.targets.length === 2) return `attacks two pieces at once, the ${PIECE[a]} and the ${PIECE[b]}`;
  if (whose && rescues(best)) return `moves ${whose} ${PIECE[best.piece]} out of danger`;
  if (best.san.startsWith("O-O")) return "castles";
  // A check is not a reason in itself, and beginners already give too many.
  if (a && !board.isCheck() && !best.captured && !canTradeAttacker(board, best.to)) return `attacks the ${PIECE[a]}`;
  return null;
}

/**
 * A sentence for a mistake the server gave no cause for. It says only what chess.js can replay: how the
 * reply wins something, or what the better move would have won. With neither, it names a threat and what
 * the better move does, and leaves the rest to the board.
 */
export function why(m: Input, owner: Color): string | null {
  if (!m.note || !NO_CAUSE.test(m.note)) return m.note;
  const mine = m.color === owner;
  const whose = mine ? "your" : "their";
  try {
    const cost = costOf(m.fenBefore, m.san, m.replyLine, whose);
    const missed = m.best && missedBy(m.fenBefore, m.san, m.bestLine, m.replyLine, mine ? "you" : "they");
    if (!cost && missed) return missed.text;
    const first = cost?.text ?? threat(m, whose);
    const better = m.best && `${m.best.san} was ${advice(m, whose, mine ? "" : " for them")}.`;
    // Once the cost is named, the better move needs a sentence only if it wins or saves something: it has its own button.
    return [first, first && !/: it (takes|attacks two|moves .+ out of danger)/.test(better || "") ? null : better].filter(Boolean).join(" ") || null;
  } catch { return m.note; }
}
