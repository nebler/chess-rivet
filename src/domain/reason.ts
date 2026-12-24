import { Chess, type Move, type PieceSymbol, type Square } from "chess.js";
import { captureExchange, passPosition, victimSquare } from "./threats.ts";

/**
 * Why a move was a mistake, in one sentence that the board can prove. The engine says how the game
 * goes on; everything claimed about it here is replayed with chess.js. If nothing can be shown, there
 * is no reason, and the caller should stay silent rather than guess.
 */
export interface Reason {
  readonly kind: "moved-into" | "ignored" | "guard-left" | "line-opened" | "taken" | "fork" | "attack" | "later" | "promotes";
  readonly text: string;
  /** The square of what is lost (or could have been won), and where the piece that takes it stands. */
  readonly target: Square;
  readonly by: Square;
  /** The other piece a fork attacks. */
  readonly also?: Square;
  /** Where in the line the piece falls, and where the trade that follows is over. */
  readonly at: number;
  readonly end: number;
}

const VALUE: Record<PieceSymbol, number> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const NAME: Record<PieceSymbol, string> = { p: "pawn", n: "knight", b: "bishop", r: "rook", q: "queen", k: "king" };

/** The winning capture stands at `at`; `end` is the last move of the trade on that square. */
interface Loss { readonly at: number; readonly end: number; readonly moves: readonly Move[]; readonly total: number }

/** What a move adds to its own side: the piece it takes and the promotion. */
const worth = (move: Move) => (move.captured ? VALUE[move.captured] : 0) + (move.promotion ? VALUE[move.promotion] - 1 : 0);

/**
 * The first move by `taker` in this line that wins something and keeps it. Trades cancel, and so does what
 * `credit` says the other side took just before. A line that stops in the middle of a trade is finished first.
 */
function firstWin(fen: string, line: readonly string[], credit: number): Loss | null {
  const board = new Chess(fen), taker = board.turn(), moves: Move[] = [], nets: number[] = [];
  let net = -credit;
  for (const san of line) {
    let move: Move;
    try { move = board.move(san); } catch { break; }
    moves.push(move);
    net += worth(move) * (move.color === taker ? 1 : -1);
    nets.push(net);
  }
  const last = moves.at(-1);
  if (!last) return null;
  let total = net;
  if (last.captured) {
    const sign = last.color === taker ? 1 : -1;
    total = net - sign * worth(last) + sign * captureExchange(new Chess(last.before), last) / 100;
  }
  // The engine's line can stop one move before the other side wins it back with a fork or a check.
  if (last.color === taker && new Chess(last.after).moves({ verbose: true }).some(m => m.captured && total - captureExchange(new Chess(last.after), m) / 100 < 1)) return null;
  if (total < 1) return null;
  nets[nets.length - 1] = total;
  for (let at = 0; at < moves.length; at += 2) {
    if (!worth(moves[at]!)) continue;
    // Everything taken on this square is one trade: what counts is where it leaves the two sides.
    let end = at;
    while (moves[end + 1]?.captured && moves[end + 1]!.to === moves[at]!.to) end++;
    if (nets[end]! < 1) continue;
    const back = end === at + 1 ? moves[end]!.captured : undefined;
    if (back && VALUE[back] >= worth(moves[at]!)) continue;
    let kept = true;
    for (let i = end + 1; i < nets.length; i++) {
      // Halfway through the next trade nothing is lost yet.
      const answered = moves[i]!.captured && moves[i + 1]?.captured && moves[i + 1]!.to === moves[i]!.to;
      if (moves[i]!.color !== taker && !answered && nets[i]! < 1) kept = false;
    }
    // A single pawn that falls three moves later is not why the move was wrong.
    if (at >= 4 && worth(moves[at]!) === 1) continue;
    if (kept) return { at, end, moves, total };
  }
  return null;
}

/** The pieces a move attacks that are worth more than it, or that nobody guards; and the king. */
function hits(move: Move): Square[] {
  const board = new Chess(move.after), other = move.color === "w" ? "b" : "w";
  return board.board().flat().flatMap(piece => {
    if (!piece || piece.color !== other || !board.attackers(piece.square, move.color).includes(move.to)) return [];
    const good = piece.type === "k" || VALUE[piece.type] > VALUE[move.promotion ?? move.piece] ||
      piece.type !== "p" && !board.attackers(piece.square, other).length;
    return good ? [piece.square] : [];
  });
}

/** How the first win of a line happens. `whose` owns what is taken. */
function describe({ at, end, moves }: Loss, whose: string): Reason {
  const first = moves[0]!, take = moves[at]!;
  const target = take.captured ? victimSquare(take) : take.to, by = take.from;
  if (!take.captured) return { kind: "promotes", target, by, at, end, text: `${take.san} makes a new ${NAME[take.promotion!]}.` };
  const victim = NAME[take.captured];
  const price = end === at + 1 ? ` for a ${NAME[moves[end]!.captured!]}` : "";
  if (at === 0) return { kind: "taken", target, by, at, end, text: `${take.san} takes ${whose} ${victim}${price}.` };
  const threatened = hits(first), board = new Chess(first.after);
  if (threatened.includes(target) && board.get(target)?.type === take.captured) {
    const other = threatened.filter(square => square !== target)
      .sort((a, b) => (board.get(b)!.type === "k" ? 99 : VALUE[board.get(b)!.type]) - (board.get(a)!.type === "k" ? 99 : VALUE[board.get(a)!.type]))[0];
    if (other) {
      const type = board.get(other)!.type;
      const pair = type === take.captured ? `both ${whose} ${victim}s` : `${whose} ${NAME[type]} and ${victim}`;
      return { kind: "fork", also: other, target, by: first.to, at, end, text: `${first.san} attacks ${pair} at once. Then ${take.san} takes the ${victim}${price}.` };
    }
    return { kind: "attack", target, by: first.to, at, end, text: `${first.san} attacks ${whose} ${victim}. Then ${take.san} takes it${price}.` };
  }
  return { kind: "later", target, by, at, end, text: `${whose === "your" ? "They win" : "You win"} ${whose} ${victim} on ${target}${price}: first ${first.san}, then ${take.san}.` };
}

/** What the mistake changed about a piece that is taken at once. */
function cause(played: Move, taken: Reason, take: Move, whose: string): Reason {
  if (taken.kind !== "taken") return taken;
  const { target } = taken, victim = NAME[take.captured!];
  const price = taken.text.match(/ for a \w+(?=\.$)/)?.[0] ?? "";
  if (target === played.to) {
    const got = played.captured ? ` ${whose === "your" ? "You" : "They"} only got a ${NAME[played.captured]}.` : "";
    return { ...taken, kind: "moved-into", text: `${take.san} takes ${whose} ${victim}${price}.${price ? "" : got}` };
  }
  const before = new Chess(played.before), other = take.color;
  // A king that was in check had no time to save anything else, so "already attacked" would be unfair.
  const waiting = passPosition(before);
  const same = waiting?.moves({ verbose: true }).filter(m => m.captured && victimSquare(m) === target) ?? [];
  if (same.some(m => captureExchange(waiting!, m) >= 100)) {
    return { ...taken, kind: "ignored", text: `${whose === "your" ? "Your" : "Their"} ${victim} on ${target} was already under attack. ${take.san} takes it${price}.` };
  }
  const after = new Chess(played.after);
  if (before.attackers(target, played.color).includes(played.from) && !after.attackers(target, played.color).includes(played.to)) {
    return { ...taken, kind: "guard-left", text: `${whose === "your" ? "Your" : "Their"} ${NAME[played.piece]} was guarding the ${victim} on ${target}. Now ${take.san} takes it${price}.` };
  }
  if (!before.attackers(target, other).includes(take.from) && after.attackers(target, other).includes(take.from)) {
    return { ...taken, kind: "line-opened", text: `${played.san} opened the way to ${whose} ${victim} on ${target}. ${take.san} takes it${price}.` };
  }
  return taken;
}

/** What the reply to a mistake wins. `whose` is "your" when the player made the mistake. */
export function costOf(fenBefore: string, san: string, replyLine: readonly string[], whose: "your" | "their"): Reason | null {
  const played = new Chess(fenBefore).move(san);
  const loss = firstWin(played.after, replyLine, worth(played));
  return loss && cause(played, describe(loss, whose), loss.moves[loss.at]!, whose);
}

/** What the better move would have won, when the move played does not win as much. */
export function missedBy(fenBefore: string, san: string, bestLine: readonly string[], replyLine: readonly string[], who: "you" | "they"): Reason | null {
  const gain = firstWin(fenBefore, bestLine, 0);
  if (!gain) return null;
  if ((firstWin(fenBefore, [san, ...replyLine], 0)?.total ?? 0) >= gain.total) return null;
  const whose = who === "you" ? "their" : "your", You = who === "you" ? "You" : "They";
  const first = gain.moves[0]!, take = gain.moves[gain.at]!;
  const text = describe(gain, whose);
  if (gain.at) return { ...text, text: text.kind === "later"
    ? text.text.replace(/^\w+ win/, `${You} could win`) : `${You} missed ${first.san}. ${text.text.replace(/^\S+ attacks/, "It attacks")}` };
  if (!take.captured) return { ...text, text: `${You} missed ${take.san}, a new ${NAME[take.promotion!]}.` };
  const free = !new Chess(take.after).moves({ verbose: true }).some(m => m.to === take.to && m.captured);
  return { ...text, text: free ? `${You} could take ${whose} ${NAME[take.captured]} for free with ${take.san}.` : text.text.replace(/^(\S+) takes/, `${You} missed $1, which takes`) };
}
