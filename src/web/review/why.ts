import { Chess, type Move, type Square } from "chess.js";
import { costOf, fallsAnyway, habit, mateHabit, look, missedBy, opening, outweighs, pointOf, preyOf, trapped, wonBack, type Point, type Reason } from "../../domain/reason.ts";
import type { Level } from "../../domain/level.ts";
import { captureExchange, passPosition } from "../../domain/threats.ts";
import type { Color } from "../../domain/types.ts";
import type { ReviewedMove } from "../../server/analysis/review-types.ts";
import { immediate } from "../analysis/shared/lesson.ts";
import { PIECE } from "../moveCaption.ts";
import { canTradeAttacker } from "../recapture.ts";

type Input = Pick<ReviewedMove, "color" | "san" | "fenBefore" | "fenAfter" | "best" | "bestLine" | "reply" | "replyLine" | "note">;

/** The server's words for a game that ends or repeats here. Everything else it says is worked out again below, in one voice. */
const KEEP = /^(Repeats|Leaves too little|Allows a draw|Still wins)/;

/** A fork, a hunt or a threat that wins nothing yet in the engine's line. Null when the reply does nothing you can point at. */
export function threat(m: Input, whose: string): string | null {
  if (!m.reply) return null;
  const board = new Chess(m.fenAfter);
  const reply = board.move(m.reply.san), cue = immediate(board, reply, reply.color);
  // One check is easy to answer. A second one right behind it means the king stands in the open.
  if (board.isCheck() && cue.targets.length < 2 && m.replyLine[2]?.endsWith("+")) {
    return `${whose === "your" ? "Their" : "Your"} ${PIECE[reply.piece]} ${reply.captured ? `takes ${whose} ${PIECE[reply.captured]} with check` : `checks on ${reply.to}`}, and more checks follow. ${whose === "your" ? "Your" : "Their"} king stands in the open.`;
  }
  const does = `${whose === "your" ? "Their" : "Your"} ${PIECE[reply.piece]} ${reply.captured ? `takes ${whose} ${PIECE[reply.captured]}` : `goes to ${reply.to}`} and attacks`;
  const [a, b] = cue.targets.map(square => board.get(square)!.type);
  if (a && b && cue.targets.length === 2) {
    return `${does} ${a === b ? `both ${whose} ${PIECE[a]}s` : `${whose} ${PIECE[a]} and ${PIECE[b]}`} at once.`;
  }
  // An attacker you can simply take or trade off is no threat.
  const prey = a === "k" || reply.captured || canTradeAttacker(board, reply.to) ? undefined : cue.targets[0] ?? preyOf(reply);
  return prey ? `${does} ${whose} ${PIECE[board.get(prey)!.type]}${trapped(board, prey) ? ", which has no safe square" : ""}.` : null;
}

/** Could the piece have been taken at a profit where it stood, and not where it goes? */
function rescues(best: Move) {
  const wins = (at: Chess, square: Square, least: number) => at.moves({ verbose: true })
    .some(c => c.captured && c.to === square && captureExchange(at, c) >= least);
  const waiting = passPosition(new Chess(best.before));
  return "nbrq".includes(best.piece) && waiting !== null && wins(waiting, best.from, 200) && !wins(new Chess(best.after), best.to, 1);
}

/** The better move, and what it does on the board at once when there is something to point at. */
function advice(m: Input, whose: string, them: string): string {
  const board = new Chess(m.fenBefore);
  const best = board.move(m.best!.san);
  const same = new Chess(m.fenBefore).move(m.san).from === best.from;
  const taken = new Chess(m.fenBefore).move(m.san);
  if (taken.captured && taken.to === best.to) return `It was better${them} to take with the ${same ? "same" : best.piece === taken.piece ? "other" : ""} ${PIECE[best.piece]}: ${best.san}.`.replace("  ", " ");
  if (best.captured === "q" && best.piece === "q" && ahead(best) >= 2) return `${best.san} was better${them}: with more pieces, trading queens makes it easier to win.`;
  const good = merit(board, best, same ? null : whose);
  if (good) return `${best.san} was better${them}: it ${good}.`;
  if (same && best.piece !== "p") return `${best.san} was a better move for ${whose} ${PIECE[best.piece]}.`;
  if (best.captured && captureExchange(new Chess(m.fenBefore), best) === 0) {
    return `${best.san} was better${them}: it trades ${best.piece === best.captured ? PIECE[best.piece] + "s" : `${whose} ${PIECE[best.piece]} for the ${PIECE[best.captured]}`}.`;
  }
  const home = best.color === "w" ? "1" : "8";
  return "nb".includes(best.piece) && best.from[1] === home && best.to[1] !== home && Number(best.before.split(" ")[5]) <= 12
    ? `${best.san} was better${them}: it brings ${whose} ${PIECE[best.piece]} into the game.` : `${best.san} was better${them}.`;
}

/** `whose` is null when the mistake moved the same piece: leaving its square is then no difference. */
function merit(board: Chess, best: Move, whose: string | null): string | null {
  const before = new Chess(best.before);
  const saves = whose && rescues(best) ? `${whose} ${PIECE[best.piece]} out of danger` : null;
  if (best.captured && captureExchange(before, best) >= 100) {
    return `takes the ${PIECE[best.captured]} on ${best.isEnPassant() ? best.to[0]! + best.from[1] : best.to}${saves ? ` and gets ${saves}` : ""}`;
  }
  const cue = immediate(board, best, best.color), [square] = cue.targets;
  const [a, b] = cue.targets.map(square => board.get(square)!.type);
  if (square && a !== "k" && !b && !canTradeAttacker(board, best.to) && trapped(board, square)) return `attacks the ${PIECE[a!]}, which has no safe square`;
  if (a && b && cue.targets.length === 2) return `attacks two pieces at once, the ${PIECE[a]} and the ${PIECE[b]}`;
  if (saves) return `moves ${saves}`;
  if (best.san.startsWith("O-O")) return "castles";
  // A check is not a reason in itself, and beginners already give too many.
  if (a && !board.isCheck() && !best.captured && !canTradeAttacker(board, best.to)) return `attacks the ${PIECE[a]}`;
  return null;
}

const WORTH = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
/** How many pawns the mover is up before this move, counted on the board. */
const ahead = (move: Move) => new Chess(move.before).board().flat().reduce((sum, p) => sum + (p ? WORTH[p.type] * (p.color === move.color ? 1 : -1) : 0), 0);
/** After each of the mover's own next moves nothing is missing: there is no loss to find on the board. */
function quiet(m: Input): boolean {
  const board = new Chess(m.fenAfter), first = new Chess(m.fenBefore).move(m.san).captured;
  let lost = first ? -WORTH[first] : 0;
  const line = m.replyLine.slice(0, 6).map(san => board.move(san));
  return line.length >= 4 && line.every((move, i) => {
    if (move.promotion) return false;
    if (move.captured) lost += (i % 2 ? -1 : 1) * WORTH[move.captured];
    return i % 2 === 0 || lost < 1;
  });
}

/** The checkmate at the end of a line, in words. Null when the line does not get there. */
function checkmate(fen: string, line: readonly string[], who: "you" | "they", could: boolean): string | null {
  const board = new Chess(fen), moves: Move[] = [];
  for (const san of line) {
    try { moves.push(board.move(san)); } catch { break; }
  }
  if (!board.isCheckmate()) return null;
  const [first] = moves, n = Math.ceil(moves.length / 2), You = who === "you" ? "You" : "They", your = who === "you" ? "your" : "their";
  if (n === 1) return `${You} ${could ? "could give" : "can give"} checkmate at once: ${your} ${PIECE[first!.piece]} goes to ${first!.to}.`;
  return `${You} ${could ? "could" : "can"} force checkmate in ${n} moves. It starts with ${your} ${PIECE[first!.piece]} on ${first!.to}.`;
}

const alert = (danger: string) => danger.includes("more checks follow") ? mateHabit(false)
  : danger.includes("at once") ? habit({ kind: "fork" } as Reason) : "Before you move, check what they could attack next.";

export interface Explained {
  readonly text: string; readonly habit?: string; readonly point?: Point;
  /** There is no simple reason on the board. A beginner is spared it; a strong player gets both lines played out. */
  readonly hard?: true;
}

/** What a player does without thinking from 1200 on, and from 1700 on. Being told so would only be an insult. */
const KNOWN = [
  /check (what can take it|which of your pieces|what they could take)|something (you can|better to) take|^In the first moves|^Bring out|^After a pawn|still have a move/,
  /check what|every check they|attacks (something|a bigger)|hits two|in one line|^Castle|^Leave the pawns|trade pieces|near the last row|how they can stop/,
];
/** The same words for a stronger player: the reason stays, what they know long since goes. */
function spoken<T extends Explained>(said: T | null, level: Level): T | null {
  if (!said?.habit || !KNOWN.slice(0, Math.max(0, level - 1)).some(known => known.test(said.habit!))) return said;
  const { habit: _known, ...rest } = said;
  return rest as T;
}

/**
 * Why a mistake was one, in words the board can prove: how the reply wins something, or what the better
 * move would have won. With neither, it names a threat and what the better move does, and leaves the rest
 * to the board. A move without a note is no mistake and gets no sentence.
 */
export function explain(m: Input, owner: Color, level: Level = 0): Explained | null {
  return spoken(reasoned(m, owner, level), level);
}

function reasoned(m: Input, owner: Color, level: Level): Explained | null {
  if (!m.note) return null;
  if (KEEP.test(m.note)) return { text: m.note };
  const mine = m.color === owner;
  const whose = mine ? "your" : "their";
  try {
    const cost = allowed(m, owner);
    if (cost?.final) return cost;
    const back = cost?.reason && wonBack(m.fenBefore, m.san, cost.reason, m.bestLine);
    if (back && m.best) {
      const lost = PIECE[new Chess(m.fenAfter).get(cost!.reason!.target)!.type];
      return { habit: "When you can’t save a piece, look for one you can take for it.",
        text: `${mine ? "Your" : "Their"} ${lost} on ${cost!.reason!.target} was lost anyway. After ${m.best.san} ${mine ? "you take their" : "they take your"} ${PIECE[back.captured!]} for it.` };
    }
    const mating = checkmate(m.fenBefore, m.bestLine, mine ? "you" : "they", true);
    if (mating) return { text: mating, habit: mateHabit(true) };
    const missed = m.best && missedBy(m.fenBefore, m.san, m.bestLine, m.replyLine, mine ? "you" : "they");
    if (missed && outweighs(missed, cost?.reason)) return { text: missed.text, habit: habit(missed, true, m.san) };
    const better = m.best && advice(m, whose, mine ? "" : " for them");
    const wins = /: it (takes|attacks (?:two|.+ no safe square)|moves .+ out of danger)/.exec(better || "");
    const danger = cost ? null : threat(m, whose), open = !cost && !danger && !wins && m.best;
    const point = open && pointOf(m.fenBefore, m.san, m.bestLine, m.replyLine, whose);
    if (point) return { point, text: point.missed ? point.text : [point.text, better].filter(Boolean).join(" "), habit: point.habit };
    const slow = open && opening(m.fenBefore, m.san, m.best!.san, whose);
    const first = cost?.text ?? danger ?? (slow ? slow.text : null);
    if (better && /trading queens/.test(better) && !first) return { text: better, habit: "When you are ahead, trade pieces, queens first." };
    if (mine && !first && better && !wins) {
      const still = quiet(m);
      return { hard: true, text: level > 1 ? (still ? "Nothing falls at once. " : "") + better
        : `${still ? "Nothing is lost at once, so this is hard to see" : "This one is hard to see"}. ${better}` };
    }
    // Once the cost is named, the better move needs a sentence only if it wins or saves something: it has its own button.
    const text = [first, first && !wins && !slow ? null : better].filter(Boolean).join(" ");
    const next = cost?.habit ?? (danger ? alert(danger) : slow ? slow.habit : !wins ? undefined
      : wins[1]!.startsWith("moves") ? "Before you move, check which of your pieces is under attack."
      : look(m.san, wins[1] === "takes"));
    return text ? { text, ...(next ? { habit: next } : mine && { hard: true as const }) } : null;
  } catch { return { text: m.note }; }
}

/** What the move allowed, without a word about the better one: safe to show before the player has tried to find it. */
export function allowed(m: Input, owner: Color): Explained & { readonly reason?: Reason; readonly final: boolean } | null {
  const mine = m.color === owner;
  try {
    if (new Chess(m.fenAfter).isStalemate()) return { final: true, habit: "When you are far ahead, check that they still have a move.",
      text: `${mine ? "They have" : "You have"} no move left and ${mine ? "their" : "your"} king is not in check, so the game is a draw.` };
    const mated = checkmate(m.fenAfter, m.replyLine, mine ? "they" : "you", false);
    if (mated) return { final: true, habit: mateHabit(false),
      text: m.note?.startsWith("Already lost") ? `${mine ? "You were" : "They were"} already losing. ${mated}` : mated };
    const lost = costOf(m.fenBefore, m.san, m.replyLine, mine ? "your" : "their");
    const cost = lost && !fallsAnyway(m.fenBefore, lost, m.bestLine) ? lost : null;
    // The line can stop before the checkmate, on a piece given up to delay it. The server has counted to the end.
    const n = Number(/llows mate in ([2-5])\.$/.exec(m.note ?? "")?.[1]), start = m.reply && new Chess(m.fenAfter).move(m.reply.san);
    if (n && start && (!cost || cost.kind === "later")) return { final: true, habit: mateHabit(false),
      text: `They can force checkmate in ${n} moves. It starts with their ${PIECE[start.piece]} on ${start.to}.`.replace(/^They|their/g, word => mine ? word : word === "They" ? "You" : "your") };
    return cost && { text: cost.text, habit: habit(cost), reason: cost, final: cost.kind === "mate-threat" };
  } catch { return null; }
}

/**
 * The same mistake while its better move still waits for practice. `m` is the whole move and `shown` what may
 * be seen of it. Of a chance that was missed only the size is said, which is the reason somebody lost: how is the exercise.
 */
export function teaser(m: Input, shown: Input, owner: Color, level: Level = 0): Explained | null {
  return spoken(hinted(m, shown, owner), level);
}

/** What the missed chance would have won, without the move or the square. Null when they get as much back for it. */
function prize(m: Input, missed: Reason): string | null {
  const board = new Chess(m.fenBefore), takes = m.bestLine.slice(0, missed.at + 1).map(san => board.move(san)).at(-1)?.captured;
  return takes && missed.gain * 2 > WORTH[takes] ? `You could have won ${takes === "q" ? "their queen" : "a " + PIECE[takes]} here. Can you find how?` : null;
}

function hinted(m: Input, shown: Input, owner: Color): Explained | null {
  const chance = { text: "You had a chance here and missed it. Can you find it?" };
  const cost = m.reply && !shown.reply ? null : allowed({ ...shown, bestLine: m.bestLine }, owner);
  if (cost?.final) return cost;
  try {
    // What they were about to do is the exercise. Say how much there was to see, or the page gives no reason at all.
    if (m.reply && !shown.reply) {
      if (checkmate(m.fenAfter, m.replyLine, "they", false)) return { text: "After this move they can force checkmate. Can you see how?", habit: mateHabit(false) };
      const lost = costOf(m.fenBefore, m.san, m.replyLine, "your");
      return lost?.kind === "ignored"
        ? { text: "One of your pieces was already under attack. Can you see which?", habit: habit(lost) } : { text: "They get something out of this move. Can you see what?" };
    }
    if (checkmate(m.fenBefore, m.bestLine, "you", true)) return { text: "You could have forced checkmate here. Can you find it?" };
    const missedWin = missedBy(m.fenBefore, m.san, m.bestLine, m.replyLine, "you");
    if (missedWin && outweighs(missedWin, cost?.reason)) return { text: prize(m, missedWin) ?? chance.text };
    if (cost) return cost;
    const danger = threat(shown, "your");
    if (danger) return { text: danger, habit: alert(danger) };
    const point = m.best && pointOf(m.fenBefore, m.san, m.bestLine, m.replyLine, "your");
    if (point) return point.missed ? chance : { text: point.text, habit: point.habit };
    const slow = m.best && shown.reply && opening(m.fenBefore, m.san, m.best.san, "your");
    if (slow && !slow.text.includes("would reach")) return slow;
    return (quiet(m) ? { text: "Nothing is lost at once, but there was a better move." } : null);
  } catch { return cost; }
}

export const why = (m: Input, owner: Color): string | null => explain(m, owner)?.text ?? null;
