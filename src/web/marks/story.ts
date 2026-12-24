import { Chess, type Move, type Square } from "chess.js";
import { costOf, missedBy, type Reason } from "../../domain/reason.ts";
import { captureExchange, victimSquare } from "../../domain/threats.ts";
import type { ReviewedMove } from "../../server/analysis/review-types.ts";
import { PIECE } from "../moveCaption.ts";
import type { Mark } from "./marks.ts";

/** One step of a replay: a move is played, a few marks are drawn, one short sentence says what to see. */
export interface Beat {
  readonly move: Move;
  readonly marks: readonly Mark[];
  readonly say: string;
  /** From here on it is the move you could have played. */
  readonly better: boolean;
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

/** The moves of a line that wins something, up to where the trade is over. `you` is whether the winner is the player. */
function winning(moves: readonly Move[], reason: Reason, you: boolean, better: boolean): Beat[] {
  const by = you ? "you" : "them", whose = you ? "their" : "your";
  return moves.slice(0, reason.end + 1).map((move, i) => {
    const winner = i % 2 === 0;
    if (i === reason.at) {
      const say = move.captured ? `${move.san} takes ${whose} ${PIECE[move.captured]}.` : `${move.san} makes a new ${PIECE[move.promotion!]}.`;
      return { move, better, marks: [], say };
    }
    if (!winner) return { move, better, marks: [], say: i > reason.at ? `${you ? "They take" : "You take"} back with ${move.san}.` : `${you ? "They answer" : "You answer"} ${move.san}.` };
    if (i === 0 && (reason.kind === "fork" || reason.kind === "attack")) {
      const board = new Chess(move.after);
      const targets = [reason.also, reason.target].filter(square => square !== undefined);
      const marks: Mark[] = targets.map(to => ({ kind: "arrow", from: move.to, to, by }));
      const names = targets.map(square => PIECE[board.get(square)!.type]);
      return { move, better, say: names.length === 2 ? `${move.san} attacks ${names[0] === names[1] ? `both ${whose} ${names[0]}s` : `${whose} ${names[0]} and ${names[1]}`} at once.`
        : `${move.san} attacks ${whose} ${names[0]}.`, marks: names.length === 1 ? [...marks, { kind: "tilt", at: reason.target }] : marks };
    }
    return { move, better, marks: [], say: i > reason.at ? `${you ? "You take" : "They take"} back with ${move.san}.` : `${i ? "Then" : you ? "First" : "They start with"} ${move.san}.` };
  });
}

/** What the played move left behind, drawn before it is punished. */
function left(played: Move, reason: Reason): Pick<Beat, "marks" | "say"> {
  const attack: Mark[] = [{ kind: "arrow", from: reason.by, to: reason.target, by: "them" }, { kind: "tilt", at: reason.target }];
  const victim = PIECE[new Chess(played.after).get(reason.target)?.type ?? "p"];
  switch (reason.kind) {
    case "moved-into": return { marks: attack, say: `${played.san} puts your ${victim} where they can take it.` };
    case "ignored": return { marks: attack, say: `${played.san} leaves your ${victim} under attack.` };
    case "guard-left": return { marks: [{ kind: "break", from: played.from, to: reason.target, by: "you" }, ...attack], say: `After ${played.san}, nothing guards your ${victim}${victim === PIECE[played.piece] ? ` on ${reason.target}` : ""} well enough.` };
    case "line-opened": return { marks: attack, say: `${played.san} opens the way to your ${victim}.` };
    case "taken": return { marks: attack, say: `After ${played.san}, your ${victim} is loose.` };
    default: return { marks: [], say: `You played ${played.san}.` };
  }
}

/** The better move, and what it does for the piece that was lost. Drawn only when the board shows it. */
function repaired(best: Move, reason: Reason | null): Pick<Beat, "marks" | "say"> {
  const plain = { marks: [], say: `Better was ${best.san}.` };
  if (!reason || !["ignored", "guard-left", "taken", "line-opened"].includes(reason.kind)) return plain;
  const before = new Chess(best.before), board = new Chess(best.after), color = best.color;
  const piece = before.get(reason.target);
  if (piece?.color !== color) return plain;
  const name = PIECE[piece.type], at: Square = best.from === reason.target ? best.to : reason.target;
  const takes = board.moves({ verbose: true }).filter(m => m.captured && victimSquare(m) === at);
  if (takes.some(m => captureExchange(board, m) >= 100)) return plain;
  if (best.from === reason.target) return { marks: [], say: `Better was ${best.san}: your ${name} gets away.` };
  if (!takes.length) return { marks: [], say: `Better was ${best.san}: now nothing can take your ${name}.` };
  const take = takes.find(m => m.from === reason.by) ?? takes[0]!;
  // A bar is a promise that this piece takes back, so it must be a legal move once the capture has happened.
  const back = new Chess(take.after).moves({ verbose: true }).filter(m => m.to === take.to && m.captured);
  const guard = back.find(m => m.from === best.to) ?? back[0];
  if (!guard) return plain;
  return { marks: [{ kind: "arrow", from: take.from, to: at, by: "them" }, { kind: "bar", from: guard.from, to: at, by: "you" }],
    say: guard.from === best.to ? `Better was ${best.san}: it guards your ${name}.` : `Better was ${best.san}: your ${name} stays guarded.` };
}

/**
 * A mistake of the player as a short replay: the move, what it allowed, then the move that was better.
 * Null when neither side of it can be shown on the board; a replay without a point teaches nothing.
 */
export function mistakeStory(m: Input): Beat[] | null {
  try {
    const played = new Chess(m.fenBefore).move(m.san), best = m.best && new Chess(m.fenBefore).move(m.best.san);
    if (best?.lan === played.lan) return null;
    const reply = line(played.after, m.replyLine), ideal = line(m.fenBefore, m.bestLine);
    const cost = reply.mate ? null : costOf(m.fenBefore, m.san, m.replyLine, "your");
    const missed = ideal.mate ? null : missedBy(m.fenBefore, m.san, m.bestLine, m.replyLine, "you");
    if (!reply.mate && !ideal.mate && !cost && !missed) return null;
    const beats: Beat[] = [{ move: played, better: false, ...(cost ? left(played, cost) : { marks: [], say: `You played ${m.san}.` }) }];
    if (reply.mate) beats.push(...reply.moves.map((move, i): Beat => ({ move, better: false,
      marks: i === reply.moves.length - 1 ? checkers(move, "them") : [],
      say: i === reply.moves.length - 1 ? `${move.san} is checkmate.` : i % 2 ? `You answer ${move.san}.` : `They play ${move.san}.` })));
    else if (cost) beats.push(...winning(reply.moves, cost, false, false));
    if (ideal.mate) beats.push(...ideal.moves.map((move, i): Beat => ({ move, better: true,
      marks: i === ideal.moves.length - 1 ? checkers(move, "you") : [],
      say: i === ideal.moves.length - 1 ? `${move.san} is checkmate.` : i % 2 ? `They answer ${move.san}.` : i ? `Then ${move.san}.` : `Better was ${move.san}.` })));
    else if (missed) beats.push(...winning(ideal.moves, missed, true, true)
      .map((beat, i) => i ? beat : { ...beat, say: `You had ${beat.say[0] === "F" ? beat.say.slice(6) : beat.say.replace(/^(\S+) (attacks|takes|makes)/, "$1, which $2")}` }));
    else if (best) beats.push({ move: best, better: true, ...repaired(best, cost) });
    return beats;
  } catch { return null; }
}
