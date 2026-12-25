import { Chess, type Move, type Square } from "chess.js";
import { costOf, fallsAnyway, missedBy, outweighs, preyOf, trapped, wonBack, type Reason } from "../../domain/reason.ts";
import { captureExchange, victimSquare } from "../../domain/threats.ts";
import { explain } from "../review/why.ts";
import type { ReviewedMove } from "../../server/analysis/review-types.ts";
import { immediate } from "../analysis/shared/lesson.ts";
import { PIECE } from "../moveCaption.ts";
import { canTradeAttacker } from "../recapture.ts";
import type { Mark } from "./marks.ts";

/** One step of a replay: a move is played, a few marks are drawn, one short sentence says what to see. */
export interface Beat {
  readonly move: Move;
  readonly marks: readonly Mark[];
  readonly say: string;
  /** From here on it is the move you could have played. */
  readonly better: boolean;
  /** One move of a longer line, with nothing to point at: it is shown for a shorter time. */
  readonly quick?: true;
}
type Input = Pick<ReviewedMove, "san" | "fenBefore" | "best" | "bestLine" | "replyLine">;

function line(fen: string, sans: readonly string[]) {
  const board = new Chess(fen), moves: Move[] = [];
  for (const san of sans) {
    try { moves.push(board.move(san)); } catch { break; }
  }
  return { moves, mate: board.isCheckmate() };
}
/** Every piece that gives check at the end of a mate. */
function checkers(move: Move, by: "you" | "them"): Mark[] {
  const board = new Chess(move.after), king = board.findPiece({ type: "k", color: board.turn() })[0]!;
  return board.attackers(king, move.color).slice(0, 2).map(from => ({ kind: "arrow", from, to: king, by }));
}

type Side = "you" | "them";
const whose = (side: Side) => side === "you" ? "your" : "their";
const Whose = (side: Side) => side === "you" ? "Your" : "Their";
const other = (side: Side): Side => side === "you" ? "them" : "you";

/** A move in words, without its full stop. The steps under the replay carry the notation. */
function tell(move: Move, by: Side): string {
  if (move.san.startsWith("O-O")) return `${by === "you" ? "You" : "They"} castle`;
  const piece = `${Whose(by)} ${PIECE[move.piece]}`;
  if (move.promotion) return `${piece} becomes a ${PIECE[move.promotion]}`;
  return `${piece} ${move.captured ? `takes ${whose(other(by))} ${PIECE[move.captured]}` : `goes to ${move.to}`}`;
}
/** The same as a whole sentence. A check is said, because it is why the next move is no free choice. */
const plain = (move: Move, by: Side) => `${tell(move, by)}${move.san.endsWith("+") ? " with check" : ""}.`;
const lower = (sentence: string) => sentence[0]!.toLowerCase() + sentence.slice(1);
const better = (sentence: string) => `Better: ${sentence.startsWith("You castle") ? sentence.slice(4) : lower(sentence)}`;

/** The moves of a line that wins something, up to where the trade is over. `by` is the side that wins it. */
function winning(moves: readonly Move[], reason: Reason, by: Side, better: boolean): Beat[] {
  const owner = whose(other(by));
  return moves.slice(0, reason.end + 1).map((move, i) => {
    const mover = i % 2 ? other(by) : by, last = moves[i - 1];
    if (i > reason.at) {
      const price = reason.end === reason.at + 1 && i === reason.end ? ` A ${PIECE[last!.captured!]} for a ${last!.promotion ? "pawn" : PIECE[move.captured!]}.` : "";
      return { move, better, marks: [], say: `${mover === "you" ? "You" : "They"} take back with ${whose(mover)} ${PIECE[move.piece]}.${price}` };
    }
    const said = tell(move, mover);
    if (i || i === reason.at) return { move, better, marks: [], say: plain(move, mover) };
    if (reason.mate) return { move, better, marks: [{ kind: "arrow", from: reason.mate.from, to: reason.mate.to, by }], say: `${said} and threatens checkmate.` };
    if (reason.kind === "skewer") return { move, better, say: `${said} and attacks ${owner} ${PIECE[new Chess(move.after).get(reason.also!)!.type]}, with ${owner} ${PIECE[moves[reason.at]!.captured!]} behind it.`,
      marks: [{ kind: "arrow", from: move.to, to: reason.target, by }] };
    if (reason.kind === "fork" || reason.kind === "attack") {
      const board = new Chess(move.after);
      const targets = [reason.also, reason.target].filter(square => square !== undefined);
      const marks: Mark[] = targets.map(to => ({ kind: "arrow", from: move.to, to, by }));
      const names = targets.map(square => PIECE[board.get(square)!.type]);
      return { move, better, say: names.length === 2 ? `${said} and attacks ${names[0] === names[1] ? `both ${owner} ${names[0]}s` : `${owner} ${names[0]} and ${names[1]}`} at once.`
        : `${said} and attacks ${owner} ${names[0]}${reason.trapped ? ", which cannot get away" : ""}.`, marks: names.length === 1 ? [...marks, { kind: "tilt", at: reason.target }] : marks };
    }
    return { move, better, marks: [], say: plain(move, mover) };
  });
}

/** What the played move left behind, drawn before it is punished. */
function left(played: Move, reason: Reason): Pick<Beat, "marks" | "say"> {
  const attack: Mark[] = [{ kind: "arrow", from: reason.by, to: reason.target, by: "them" }, { kind: "tilt", at: reason.target }];
  const victim = PIECE[new Chess(played.after).get(reason.target)?.type ?? "p"], piece = PIECE[played.piece];
  switch (reason.kind) {
    case "moved-into": return { marks: attack, say: played.captured ? `You take a ${PIECE[played.captured]}, but now they can take your ${victim}.` : `You put your ${victim} where they can take it.` };
    case "ignored": return { marks: attack, say: `You leave your ${victim} under attack.` };
    case "guard-left": return { marks: [{ kind: "break", from: played.from, to: reason.target, by: "you" }, ...attack], say: `Your ${piece} stops guarding your ${victim === piece ? "other " : ""}${victim}.` };
    case "line-opened": return { marks: attack, say: `Your ${piece} opens the way to your ${victim === piece ? "other " : ""}${victim}.` };
    case "taken": return { marks: attack, say: `Now they can take your ${victim}.` };
    default: return { marks: [], say: `${tell(played, "you")}.` };
  }
}

/** The better move, and what it does for the piece that was lost. Drawn only when the board shows it. */
function repaired(best: Move, played: Move, reason: Reason | null): Pick<Beat, "marks" | "say"> {
  // "Your queen takes their pawn" twice: only the square tells them apart.
  const twin = best.captured && best.captured === played.captured && best.piece === played.piece;
  const said = better(tell(best, "you")) + (twin ? ` on ${victimSquare(best)}` : "");
  if (best.captured && played.captured && best.to === played.to) return { marks: [], say: `Better: take it with your ${best.piece === played.piece ? "other " : ""}${PIECE[best.piece]}.` };
  const plain = { marks: [], say: `${said}.` };
  if (!reason || !["ignored", "guard-left", "taken", "line-opened"].includes(reason.kind)) return plain;
  const before = new Chess(best.before), board = new Chess(best.after), color = best.color;
  const piece = before.get(reason.target);
  if (piece?.color !== color) return plain;
  const name = PIECE[piece.type], at: Square = best.from === reason.target ? best.to : reason.target;
  const takes = board.moves({ verbose: true }).filter(m => m.captured && victimSquare(m) === at);
  if (takes.some(m => captureExchange(board, m) >= 100)) return plain;
  if (best.from === reason.target) return best.captured ? plain : { marks: [], say: `Better: your ${name} gets away to ${best.to}.` };
  if (!takes.length) return { marks: [], say: `${said}. Now nothing can take your ${name}.` };
  const take = takes.find(m => m.from === reason.by) ?? takes[0]!;
  // A bar is a promise that this piece takes back, so it must be a legal move once the capture has happened.
  const back = new Chess(take.after).moves({ verbose: true }).filter(m => m.to === take.to && m.captured);
  const guard = back.find(m => m.from === best.to) ?? back[0];
  if (!guard) return plain;
  return { marks: [{ kind: "arrow", from: take.from, to: at, by: "them" }, { kind: "bar", from: guard.from, to: at, by: "you" }],
    say: guard.from === best.to ? `${said} and guards your ${name}.` : `${said}. Your ${name} stays guarded.` };
}

/** A line that ends in checkmate, every move in words. */
function mating(moves: readonly Move[], by: Side, isBetter: boolean): Beat[] {
  return moves.map((move, i) => {
    const said = tell(move, i % 2 ? other(by) : by), last = i === moves.length - 1;
    return { move, better: isBetter, marks: last ? checkers(move, by) : [], say: `${i === 0 && isBetter ? better(said) : said}${last ? ". Checkmate" : ""}.` };
  });
}

/** A mistake where no piece falls, but there is something to see (`pointOf`): only the moves that show it. */
const at = ({ san, lan, from, to }: Move) => ({ san, uci: lan, from, to });
function pointed(m: Input, played: Move, best: Move | null, reply: readonly Move[], ideal: readonly Move[]): Beat[] | null {
  // The sentence and the replay have to be about the same thing, so the sentence decides.
  const point = best && explain({ ...m, color: played.color === "w" ? "white" : "black", fenAfter: played.after, reply: reply[0] ? at(reply[0]) : null, note: "mistake" }, played.color === "w" ? "white" : "black")?.point;
  if (!point) return null;
  const by: Side = point.missed ? "you" : "them";
  const beats = (point.missed ? ideal : reply).slice(0, point.at + 1).map((move, i): Beat => {
    const mover = i % 2 ? other(by) : by, text = plain(move, mover), next = ideal[i + 1];
    const said = { move, better: point.missed, marks: move.san.endsWith("+") ? checkers(move, mover) : [], say: point.missed && !i ? better(text) : text } satisfies Beat;
    if (point.kind === "chase") return i ? { ...said, say: `Their ${PIECE[move.piece]} has to leave.` }
      : { ...said, marks: [{ kind: "arrow", from: move.to, to: next!.from, by }], say: `${better(tell(move, by))} and attacks their ${PIECE[next!.piece]}.` };
    if (point.kind === "king-out" && i) return { ...said, say: "Their king moves, so they can no longer castle." };
    if (point.kind === "king-line" && i === point.at) return { ...said, say: `${text.slice(0, -1)}: your ${PIECE[played.piece]} opened the way.` };
    if (point.kind === "blocked") {
      return { ...said, marks: point.attacks ? [{ kind: "arrow", from: move.to, to: played.to, by }] : [], say: `${tell(move, by)} and stops the check${point.attacks ? `. Now it attacks your ${PIECE[played.piece]}` : ""}.` };
    }
    return said;
  });
  return [{ move: played, better: false, marks: played.san.endsWith("+") ? checkers(played, "you") : [], say: `${tell(played, "you")}${played.san.endsWith("+") ? " with check" : ""}.` }, ...beats,
    ...(point.missed ? [] : [{ move: best!, better: true, marks: [], say: `${better(tell(best!, "you"))}.` } satisfies Beat])];
}

/**
 * A mistake of the player as a short replay: the move, what it allowed, then the move that was better.
 * Null when neither side of it can be shown on the board; a replay without a point teaches nothing.
 */
export function mistakeStory(m: Input): Beat[] | null {
  try {
    const played = new Chess(m.fenBefore).move(m.san), best = m.best && new Chess(m.fenBefore).move(m.best.san);
    if (best?.lan === played.lan) return null;
    const after = new Chess(played.after), start = tell(played, "you");
    if (best && after.isStalemate()) return [
      { move: played, better: false, marks: [], say: `${start}. They have no move left, so it is a draw.` },
      { move: best, better: true, marks: [], say: `${better(tell(best, "you"))}.` }];
    const reply = line(played.after, m.replyLine), ideal = line(m.fenBefore, m.bestLine);
    const missed = ideal.mate ? null : missedBy(m.fenBefore, m.san, m.bestLine, m.replyLine, "you");
    const found = reply.mate ? null : costOf(m.fenBefore, m.san, m.replyLine, "your");
    const lost = found && !fallsAnyway(m.fenBefore, found, m.bestLine) ? found : null;
    const cost = ideal.mate || missed && outweighs(missed, lost) ? null : lost;
    if (!reply.mate && !ideal.mate && !cost && !missed) return pointed(m, played, best, reply.moves, ideal.moves);
    const back = lost && wonBack(m.fenBefore, m.san, lost, m.bestLine);
    const beats: Beat[] = [{ move: played, better: false, ...(cost ? left(played, cost) : { marks: [], say: `${start}.` }) }];
    if (reply.mate) beats.push(...mating(reply.moves, "them", false));
    else if (cost?.kind === "castling") beats.push(...reply.moves.slice(0, cost.at + 1).map((move, i): Beat => ({ move, better: false,
      marks: i === cost.at - 1 ? [{ kind: "arrow", from: cost.by, to: cost.target, by: "them" }] : [],
      say: i === cost.at ? "Your king moves, so you can no longer castle." : i === cost.at - 1 ? `Their ${PIECE[move.piece]} checks your king.` : plain(move, i % 2 ? "you" : "them") })));
    else if (cost) beats.push(...winning(reply.moves, cost, "them", false));
    if (ideal.mate) beats.push(...mating(ideal.moves, "you", true));
    else if (back) beats.push(...ideal.moves.slice(0, 3).map((move, i): Beat => ({ move, better: true, marks: [], say: i ? plain(move, i % 2 ? "them" : "you") : `${better(tell(move, "you"))}.` })));
    // Beside a real loss, a win three moves deep is a second story.
    else if (missed && (!cost || missed.at === 0 || missed.kind !== "later")) beats.push(...winning(ideal.moves, missed, "you", true).map((beat, i) => i ? beat : { ...beat, say: better(beat.say) }));
    else if (best) beats.push({ move: best, better: true, ...repaired(best, played, cost) });
    return beats;
  } catch { return null; }
}

/**
 * The same three looks for a mistake with nothing to win or lose at once: your move, their answer, the
 * better move. `answer` is a sentence for their answer, when it threatens something. With `lines` both of them go
 * on for a few moves, for a player who can see the difference at the end.
 */
export function quietStory(m: Input, answer: string | null = null, lines = false): Beat[] | null {
  try {
    const played = new Chess(m.fenBefore).move(m.san), best = m.best && new Chess(m.fenBefore).move(m.best.san);
    if (!best || best.lan === played.lan) return null;
    const replies = line(played.after, m.replyLine).moves, [reply] = replies;
    // One check after the other is a story of its own, so the second one is played too.
    const hunted = reply?.san.endsWith("+") && replies[2]?.san.endsWith("+") ? replies.slice(1, 3) : [];
    const attacks = (move: Move, by: Side): Mark[] => {
      const { from = move.to, targets } = immediate(new Chess(move.after), move, move.color), prey = preyOf(move);
      return (targets.length || !prey ? targets : [prey]).map(to => ({ kind: "arrow", from, to, by }));
    };
    const on = (moves: readonly Move[], first: Side, better: boolean) => !lines ? [] : moves.map((move, i): Beat => ({ move, better, marks: [], quick: true, say: plain(move, i % 2 ? other(first) : first) }));
    const board = new Chess(best.after), [prey] = [...immediate(board, best, best.color).targets, preyOf(best)];
    const caught = prey && board.get(prey)!.type !== "k" && !canTradeAttacker(board, best.to) && trapped(board, prey);
    return [{ move: played, better: false, marks: [], say: `${tell(played, "you")}.` },
      ...(reply ? [{ move: reply, better: false, marks: answer ? attacks(reply, "them") : [], say: answer ?? `Their best answer: ${lower(tell(reply, "them"))}.` }] : []),
      ...hunted.map((move, i): Beat => ({ move, better: false, marks: i ? attacks(move, "them") : [], say: plain(move, i ? "them" : "you") })),
      ...on(replies.slice(1 + hunted.length, 5), "you", false),
      caught ? { move: best, better: true, marks: attacks(best, "you"), say: `${better(tell(best, "you"))} and attacks their ${PIECE[board.get(prey)!.type]}, which cannot get away.` }
        : { move: best, better: true, ...repaired(best, played, null) },
      ...on(line(m.fenBefore, m.bestLine).moves.slice(1, 6), "them", true)];
  } catch { return null; }
}
