import { Chess, type Move, type PieceSymbol, type Square } from "chess.js";
import { captureExchange, passPosition, victimSquare } from "./threats.ts";

/**
 * Why a move was a mistake, in one sentence that the board can prove. The engine says how the game
 * goes on; everything claimed about it here is replayed with chess.js. If nothing can be shown, there
 * is no reason, and the caller should stay silent rather than guess.
 */
export interface Reason {
  readonly kind: "moved-into" | "ignored" | "guard-left" | "line-opened" | "taken" | "fork" | "attack" | "skewer" | "later" | "promotes" | "mate-threat" | "castling";
  readonly text: string;
  /** The square of what is lost (or could have been won), and where the piece that takes it stands. */
  readonly target: Square;
  readonly by: Square;
  /** The other piece a fork attacks, or the one that has to move and opens the way to the piece behind it. */
  readonly also?: Square;
  /** The attacked piece has no move that saves it. */
  readonly trapped?: boolean;
  /** The move that let the check in was a pawn from in front of the king. */
  readonly opened?: boolean;
  /** The checkmate that is threatened, not played. */
  readonly mate?: { readonly san: string; readonly from: Square; readonly to: Square };
  /** What the winner is ahead by when the trade is over, in pawns. */
  readonly gain: number;
  /** Where in the line the piece falls, and where the trade that follows is over. */
  readonly at: number;
  readonly end: number;
}

const VALUE: Record<PieceSymbol, number> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const NAME: Record<PieceSymbol, string> = { p: "pawn", n: "knight", b: "bishop", r: "rook", q: "queen", k: "king" };

/** The winning capture stands at `at`; `end` is the last move of the trade on that square; `gain` what it leaves the winner ahead. */
interface Loss { readonly at: number; readonly end: number; readonly gain: number; readonly moves: readonly Move[]; readonly total: number }

/** What a move adds to its own side: the piece it takes and the promotion. */
const worth = (move: Move) => (move.captured ? VALUE[move.captured] : 0) + (move.promotion ? VALUE[move.promotion] - 1 : 0);

/**
 * The first move by `taker` in this line that wins something and keeps it. Trades cancel, and so does what
 * `credit` says the other side took just before. A line that stops in the middle of a trade is finished first.
 * `moved` is where the piece that just moved stands: if that one falls first, nothing else is the point.
 */
function firstWin(fen: string, line: readonly string[], credit: number, moved?: Square): Loss | null {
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
  const wins: Loss[] = [];
  for (let at = 0; at < moves.length; at += 2) {
    if (!worth(moves[at]!)) continue;
    const end = tradeEnd(moves, at), gain = nets[end]!;
    if (gain < 1) continue;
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
    if (kept) wins.push({ at, end, gain, moves, total });
  }
  // A pawn, or a knight, taken on the way to a queen is not what the move cost.
  const [first] = wins, price = first && worth(moves[first.at]!);
  return first && wins.find(win => win.at <= 4 && (price === 1 ? worth(moves[win.at]!) > 1 && win.gain >= first.gain + 2
    : victimSquare(moves[first.at]!) !== moved && worth(moves[win.at]!) >= price! + 4 && win.gain >= first.gain + 4)) || first || null;
}

/** Everything taken on one square is one trade: what counts is where it leaves the two sides. */
function tradeEnd(moves: readonly Move[], at: number) {
  let end = at;
  while (moves[end + 1]?.captured && moves[end + 1]!.to === moves[at]!.to) end++;
  return end;
}

/**
 * The reply takes a real piece at once, and the line wins something back later. The piece is still what the
 * player has to see: Rxe7 takes the queen, whatever the knight finds afterwards.
 */
function atOnce(fen: string, line: readonly string[], credit: number): Loss | null {
  const board = new Chess(fen), moves: Move[] = [];
  for (const san of line) {
    try { moves.push(board.move(san)); } catch { break; }
  }
  if (!moves[0]?.captured || VALUE[moves[0].captured] < 3) return null;
  const end = tradeEnd(moves, 0);
  const gain = moves.slice(0, end + 1).reduce((sum, move, i) => sum + (i % 2 ? -worth(move) : worth(move)), -credit);
  const back = end === 1 ? moves[1]!.captured : undefined;
  if (gain < 2 || back && VALUE[back] >= VALUE[moves[0].captured]) return null;
  // The line may stop inside the trade: whoever can still take there gets to.
  return captureExchange(new Chess(moves[0].before), moves[0]) / 100 - credit >= 2 ? { at: 0, end, gain, moves, total: gain } : null;
}

/** The piece worth most that a move attacks, when it can be won there. Pawns and checks are left out. */
export function preyOf(move: Move): Square | undefined {
  const board = new Chess(move.after), value = (square: Square) => VALUE[board.get(square)!.type];
  return hits(move).filter(square => value(square) >= 3).sort((a, b) => value(b) - value(a))[0];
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

/** Every legal move of the piece loses it all the same. The side that owns it is to move. */
export function trapped(board: Chess, square: Square): boolean {
  const escapes = board.moves({ verbose: true, square });
  return escapes.every(move => new Chess(move.after).moves({ verbose: true })
    .some(m => m.captured && victimSquare(m) === move.to && captureExchange(new Chess(m.before), m) / 100 - worth(move) >= 2));
}

/** Where the piece taken at `at` stood after the first move, if it has not moved more than the line shows. */
function origin(moves: readonly Move[], at: number): Square {
  let square = victimSquare(moves[at]!);
  for (let i = at - 1; i > 0; i--) if (moves[i]!.to === square && moves[i]!.color !== moves[at]!.color) square = moves[i]!.from;
  return square;
}

/** A move without notation: "their queen goes to h4", "your knight takes the pawn on e5". */
function does(move: Move, mine: "your" | "their"): string {
  if (move.san.startsWith("O-O")) return mine === "your" ? "you castle" : "they castle";
  const check = move.san.endsWith("+");
  return `${mine} ${NAME[move.piece]} ${move.captured ? `takes the ${NAME[move.captured]} on ${victimSquare(move)}${check ? " with check" : ""}` : `${check ? "checks on" : "goes to"} ${move.to}`}`;
}

/** The pieces go off in pairs and one pawn is all that is missing: then "takes your knight" alone would say too much. */
function pawnDown({ at, end, moves }: Loss): boolean {
  const left = moves.slice(at, end + 1).reduce((sum, move, i) => sum + (i % 2 ? -1 : 1) * worth(move), 0);
  return end > at + 1 && worth(moves[at]!) > 1 && left === 1 && moves[end]!.captured === "p";
}

/** Could the winning capture be seen coming after the first move, or does it only turn up in the engine's line? */
function visible(first: Move, take: Move): boolean {
  const board = new Chess(first.after), waiting = passPosition(board);
  // A check has to be answered first, which is what makes the capture work.
  if (board.isCheck()) return board.attackers(victimSquare(take), first.color).includes(take.from);
  return !!waiting?.moves({ verbose: true, square: take.from }).some(m => m.to === take.to && m.captured === take.captured && captureExchange(waiting, m) >= 100);
}

/** How the first win of a line happens. `whose` owns what is taken. */
function describe(loss: Loss, whose: string): Reason {
  const { at, end, moves, gain } = loss;
  const first = moves[0]!, take = moves[at]!, mine = whose === "your" ? "their" : "your", Mine = mine === "their" ? "Their" : "Your";
  const target = take.captured ? victimSquare(take) : take.to, by = take.from;
  if (!take.captured) return { kind: "promotes", target, by, at, end, gain, text: `${Mine} pawn reaches ${take.to} and becomes a ${NAME[take.promotion!]}.` };
  const victim = NAME[take.captured], taker = `${mine} ${NAME[take.piece]}`;
  const You = whose === "your" ? "You" : "They";
  // What they take next, somewhere else and for good, is paid for it all the same.
  const next = at && end === at ? moves[at + 1] : undefined, paid = next?.captured && VALUE[next.captured] >= 3 && VALUE[next.captured] < VALUE[take.captured] &&
    moves[at + 2]?.to !== next.to && captureExchange(new Chess(next.before), next) >= 100 * VALUE[next.captured] ? next.captured : undefined;
  const price = end === at + 1 || paid ? ` ${You} only get a ${NAME[paid ?? (take.promotion ? "p" : moves[end]!.captured!)]} for it.`
    : pawnDown(loss) ? ` After the trade ${whose === "your" ? "you are" : "they are"} a pawn down.` : "";
  if (at === 0) return { kind: "taken", target, by, at, end, gain, text: `${Mine} ${NAME[take.piece]} takes ${whose} ${victim} on ${target}.${price}` };
  const threatened = hits(first), board = new Chess(first.after), stood = origin(moves, at);
  const traded = first.captured && moves[1]?.captured === first.captured && moves[1].to === first.to;
  const lead = `${Mine} ${NAME[first.piece]} ${traded ? `trades ${NAME[first.captured!]}s` : first.captured ? `takes a ${NAME[first.captured]}` : `goes to ${first.to}`} and attacks`;
  // The attacked piece takes its attacker and is taken itself.
  const lured = at === 2 && moves[1]!.to === first.to && moves[1]!.captured && target === first.to;
  const then = lured ? `If your ${victim} takes it, ${taker} takes back.`.replace("your", whose)
    : `Then ${take.from === first.to ? "it" : taker} takes the ${victim}.${price}`;
  if (threatened.includes(stood) && board.get(stood)?.type === take.captured) {
    const value = (square: Square) => board.get(square)!.type === "k" ? 99 : VALUE[board.get(square)!.type];
    // A pawn beside the piece that falls is not a second target worth naming.
    const other = threatened.filter(square => square !== stood && (value(square) > 1 || VALUE[take.captured!] === 1)).sort((a, b) => value(b) - value(a))[0];
    if (other) {
      const type = board.get(other)!.type;
      const pair = type === take.captured ? `both ${whose} ${victim}s` : `${whose} ${NAME[type]} and ${victim}`;
      return { kind: "fork", also: other, target: stood, by: first.to, at, end, gain, text: `${lead} ${pair} at once. ${then}` };
    }
    const caught = VALUE[take.captured] > 1 && trapped(board, stood);
    return { kind: "attack", target: stood, by: first.to, at, end, gain, ...(caught && { trapped: true }),
      text: `${lead} ${whose} ${victim}${caught ? ", which has no safe square" : ""}. ${then}` };
  }
  const step = moves[1]!;
  if (at === 2 && take.from === first.to && threatened.includes(step.from) && !new Chess(first.after).attackers(target, first.color).includes(first.to)) {
    const front = NAME[board.get(step.from)!.type];
    return { kind: "skewer", also: step.from, target, by: first.to, at, end, gain,
      text: `${lead} ${whose} ${front}. When it moves, ${taker} takes the ${victim} behind it.${price}` };
  }
  return { kind: "later", target, by, at, end, gain,
    text: `${whose === "your" ? "They win" : "You win"} ${whose} ${victim} on ${stood}: first ${does(first, mine)}, then ${take.from === first.to ? `it takes the ${victim}` : `${taker} takes it`}.${price}` };
}

const PRICE = / (?:(?:You|They) only get a \w+ for it|After the trade \w+ are a pawn down)\.$/;

/** What the mistake changed about a piece that is taken at once. */
function cause(played: Move, taken: Reason, take: Move, whose: string): Reason {
  if (taken.kind !== "taken") return taken;
  const { target } = taken, victim = NAME[take.captured!], piece = NAME[played.piece];
  const Whose = whose === "your" ? "Your" : "Their", You = whose === "your" ? "You" : "They";
  const taker = `${whose === "your" ? "their" : "your"} ${NAME[take.piece]}`, Taker = taker[0]!.toUpperCase() + taker.slice(1);
  const price = taken.text.match(PRICE)?.[0] ?? "";
  if (target === played.to) {
    return { ...taken, kind: "moved-into", text: played.captured ? `${You} took a ${NAME[played.captured]}, but ${taker} takes ${whose} ${victim}.${price}`
      : `${You} moved ${whose} ${victim} to ${target}, where ${taker} takes it.${price}` };
  }
  const before = new Chess(played.before), other = take.color;
  // A king that was in check had no time to save anything else, so "already attacked" would be unfair.
  const waiting = passPosition(before);
  const same = waiting?.moves({ verbose: true }).filter(m => m.captured && victimSquare(m) === target) ?? [];
  if (same.some(m => captureExchange(waiting!, m) >= 100)) {
    return { ...taken, kind: "ignored", text: `${Whose} ${victim} on ${target} was already under attack. ${Taker} takes it.${price}` };
  }
  const after = new Chess(played.after);
  if (before.attackers(target, played.color).includes(played.from) && !after.attackers(target, played.color).includes(played.to)) {
    return { ...taken, kind: "guard-left", text: `${Whose} ${piece} was guarding the ${victim} on ${target}. Now ${taker} takes it.${price}` };
  }
  if (!before.attackers(target, other).includes(take.from) && after.attackers(target, other).includes(take.from)) {
    return { ...taken, kind: "line-opened", text: `Moving ${whose} ${piece} opened the way to ${whose} ${victim} on ${target}. ${Taker} takes it.${price}` };
  }
  return taken;
}

/** They took something else instead of saving it: deep in the line that is a trade, not a piece that is won. */
function traded({ at, moves }: Loss): boolean {
  const own = moves[at - 1];
  return at >= 4 && !!own?.captured && own.to !== moves[at - 2]!.to;
}
/** The attacked piece got away first and was given up for something later: the attack did not win it. */
const givenUp = (loss: Loss): boolean => traded(loss) && loss.moves[loss.at - 1]!.to === victimSquare(loss.moves[loss.at]!);

/** The piece went to where it is taken by itself, with other moves to choose from: given up, not won by the first move. */
function walkedIn({ at, moves }: Loss): boolean {
  const own = moves[at - 1], before = moves[at - 2];
  return !!own && !!before && own.to === victimSquare(moves[at]!) && own.to !== before.to && new Chess(before.after).moves().length > 3;
}

/** The piece that falls, and what the move did to it. Null for a pawn that only the engine sees falling. */
function lost(played: Move, loss: Loss, whose: string): Reason | null {
  const reason = describe(loss, whose), take = loss.moves[loss.at]!;
  // A pawn that can be taken back is a trade.
  if (reason.kind === "taken" && take.captured === "p" && captureExchange(new Chess(take.before), take) < 100) return null;
  if (reason.kind !== "later" && reason.kind !== "attack") return cause(played, reason, take, whose);
  // It could be taken straight away, and the line only plays a check or another capture first. That it stood there is the lesson.
  const board = new Chess(played.after), prey = board.get(reason.target);
  const ready = prey?.type === take.captured && prey?.color === played.color && board.moves({ verbose: true })
    .filter(m => m.captured && victimSquare(m) === reason.target && captureExchange(board, m) / 100 - worth(played) >= 1)
    .sort((a, b) => Number(b.from === take.from) - Number(a.from === take.from))[0];
  if (ready) return cause(played, { ...reason, kind: "taken", by: ready.from }, ready, whose);
  if (reason.kind === "later" && take.captured === "p" && !visible(loss.moves[0]!, take)) return null;
  return reason.kind === "later" && (traded(loss) || walkedIn(loss)) || reason.kind === "attack" && !reason.trapped && givenUp(loss) ? null : reason;
}

/** A reply that takes nothing worth naming, but threatens checkmate on the next move. */
function mateThreat(reply: Move | undefined): Reason["mate"] | null {
  if (!reply || reply.san.endsWith("#")) return null;
  const mate = passPosition(new Chess(reply.after))?.moves({ verbose: true }).find(move => move.san.endsWith("#"));
  return mate ? { san: mate.san, from: mate.from, to: mate.to } : null;
}

/** A check in the opening that the king itself answers: it can no longer castle to safety. The check may come one move later. */
function castling(played: Move, line: readonly string[], whose: string): Reason | null {
  const { after } = played;
  const board = new Chess(after), them = board.turn(), color = them === "w" ? "b" : "w";
  const may = () => { const { k, q } = board.getCastlingRights(color); return k || q; };
  if (!may() || Number(after.split(" ")[5]) > 15) return null;
  try {
    for (const at of [1, 3]) {
      const check = board.move(line[at - 1]!), checked = board.isCheck(), king = board.move(line[at]!);
      if (may()) continue;
      // Without their queen the king is safe enough in the middle.
      if (!checked || king.piece !== "k" || !board.findPiece({ type: "q", color: them }).length) return null;
      const their = whose === "your" ? "their" : "your";
      return { kind: "castling", target: king.from, by: check.to, at, end: at, gain: 0, ...(played.piece === "p" && "fgh".includes(played.from[0]!) && { opened: true }),
        text: `${at > 1 ? "Soon " + their : their === "their" ? "Their" : "Your"} ${NAME[check.piece]} checks ${whose} king. Once it moves, ${whose === "your" ? "you" : "they"} can no longer castle.` };
    }
    return null;
  } catch { return null; }
}

const HOME: Partial<Record<PieceSymbol, string>> = { n: "bg", b: "cf" };
/**
 * A slow move in the opening, when nothing falls: the first moves are for bringing pieces out. Only said when
 * two or more knights and bishops still wait, and for most moves only when the better move is itself such a move.
 */
export function opening(fenBefore: string, san: string, best: string, whose: "your" | "their"): { readonly text: string; readonly habit: string } | null {
  const board = new Chess(fenBefore), color = board.turn(), row = color === "w" ? "1" : "8";
  const played = new Chess(fenBefore).move(san), better = new Chess(fenBefore).move(best);
  const home = (move: Move) => !!HOME[move.piece]?.includes(move.from[0]!) && move.from[1] === row;
  const waiting = board.board().flat().filter(p => p?.color === color && HOME[p.type]?.includes(p.square[0]!) && p.square[1] === row).length;
  const You = whose === "your" ? "You" : "They", Whose = whose === "your" ? "Your" : "Their", { k, q } = board.getCastlingRights(color);
  if (better.san.startsWith("O-O") && board.findPiece({ type: "q", color: color === "w" ? "b" : "w" }).length) {
    return { text: `${Whose} king is still in the middle.`, habit: "Castle early, before they can check your king." };
  }
  if (Number(fenBefore.split(" ")[5]) > 12 || played.captured || board.isCheck()) return null;
  if (played.piece === "k" && (k || q) && !played.san.startsWith("O-O") && better.piece !== "k") {
    return { text: `${You} can no longer castle once the king has moved.`, habit: "Castle early, and leave your king at home until then." };
  }
  // The same knight, one square nearer the middle.
  if (played.piece === "n" && better.from === played.from && home(played) && "ah".includes(played.to[0]!) && "cf".includes(better.to[0]!)) {
    return { text: `At the edge ${whose} knight reaches 4 squares. On ${better.to} it would reach 8.`, habit: "Bring your knights out toward the middle, not to the edge." };
  }
  if (waiting < 2) return null;
  const still = `${["two", "three", "four"][waiting - 2]} of ${whose} knights and bishops are still at home`;
  if (played.piece === "p" && played.from[0] === "f" && "36".includes(played.to[1]!) && board.get(`g${row}` as Square)?.type === "n") {
    return { text: `${Whose} pawn now stands on ${played.to}, where ${whose} knight wants to go.`, habit: "In the first moves, leave your f pawn at home." };
  }
  if (played.piece === "r") return { text: `${You} moved a rook, but ${still}.`, habit: "Bring out your knights and bishops first. The rooks can wait." };
  const builds = home(better) || better.san.startsWith("O-O") || better.piece === "p" && "cde".includes(better.from[0]!);
  if (!builds || home(played)) return null;
  if (played.piece === "q") return { text: `${You} moved ${whose} queen, but ${still}.`, habit: "Bring out your knights and bishops before your queen." };
  if (played.piece === "p" && "abgh".includes(played.from[0]!)) return { text: `${You} moved a pawn on the side, but ${still}.`, habit: "In the first moves, bring out a new piece before you move a pawn on the side." };
  if (played.piece === "p" && waiting > 2 && home(better)) return { text: `${You} moved a pawn, but ${still}.`, habit: "After a pawn or two in the middle, bring out your knights and bishops." };
  // A piece that could be taken there had to move.
  const taken = passPosition(board)?.moves({ verbose: true }).some(m => m.to === played.from && m.captured && captureExchange(new Chess(m.before), m) >= 100);
  if (HOME[played.piece] && !taken) {
    return { text: `${You} moved the same ${NAME[played.piece]} again, but ${still}.`, habit: "In the first moves, bring out a new piece instead of moving one twice." };
  }
  return null;
}

/** Something to see in a mistake that loses nothing you can count. */
export interface Point {
  readonly kind: "king-line" | "blocked" | "chase" | "checks" | "king-out";
  /** It is about the better move, so it may not be told before the practice. */
  readonly missed: boolean;
  readonly text: string;
  readonly habit: string;
  /** The last move of the line that belongs to it: the reply's line, or the better one when `missed`. */
  readonly at: number;
  /** What stops the check attacks the piece that gave it. */
  readonly attacks?: boolean;
}

function replayed(fen: string, sans: readonly string[]): Move[] {
  const board = new Chess(fen), moves: Move[] = [];
  for (const san of sans) {
    try { moves.push(board.move(san)); } catch { break; }
  }
  return moves;
}
const kingOf = (board: Chess, color: Move["color"]) => board.findPiece({ type: "k", color })[0]!;
/** Is `square` on the straight line between the two others? */
function between(a: string, b: string, square: string): boolean {
  const x = b.charCodeAt(0) - a.charCodeAt(0), y = Number(b[1]) - Number(a[1]), n = Math.max(Math.abs(x), Math.abs(y));
  const dx = square.charCodeAt(0) - a.charCodeAt(0), dy = Number(square[1]) - Number(a[1]), m = Math.max(Math.abs(dx), Math.abs(dy));
  return m > 0 && m < n && dx * n === x * m && dy * n === y * m;
}

/**
 * What a mistake shows when no piece falls, read off the two saved lines: a line opened to the king, a check
 * that is simply stopped, a chase or a check that was there. Null for the rest, which is most of them: a player
 * could not have seen why.
 */
export function pointOf(fenBefore: string, san: string, bestLine: readonly string[], replyLine: readonly string[], whose: "your" | "their"): Point | null {
  const played = new Chess(fenBefore).move(san), best = replayed(fenBefore, bestLine), reply = replayed(played.after, replyLine);
  const [better, answer] = best, [first] = reply;
  if (!better || better.lan === played.lan) return null;
  const Whose = whose === "your" ? "Your" : "Their", mine = whose === "your" ? "their" : "your", us = played.color;
  const was = `${better.san} was better${whose === "your" ? "" : " for them"}: `;
  for (const at of [0, 2]) {
    const check = reply[at];
    if (played.piece === "k" || !check?.san.includes("+") || check.to === played.to) continue;
    const board = new Chess(check.after), king = kingOf(board, us);
    const from = board.attackers(king, check.color).find(square => between(square, king, played.from) && !between(square, king, played.to));
    if (from) return { kind: "king-line", missed: false, at, text: `${Whose} ${NAME[played.piece]} opened the way to ${whose} king: ${at ? "soon " : ""}${mine} ${NAME[board.get(from)!.type]} checks on ${from}.`,
      habit: played.piece === "p" ? "Before you move a pawn, look at the line it opens to your king." : "Before you move a piece, check what stands behind it." };
  }
  if (better.san.includes("+") && !played.san.includes("+")) {
    const again = best[2];
    if (again?.san.includes("+")) return { kind: "checks", missed: true, at: 2, habit: mateHabit(true), text: `${was}after ${answer!.san} ${whose === "your" ? "you check" : "they check"} again with ${again.san}.` };
    const { k, q } = new Chess(better.after).getCastlingRights(answer?.color ?? us);
    if (answer?.piece === "k" && (k || q) && new Chess(better.after).findPiece({ type: "q", color: us }).length) {
      return { kind: "king-out", missed: true, at: 1, habit: mateHabit(true), text: `${was}after ${answer.san} ${whose === "your" ? "they" : "you"} can no longer castle.` };
    }
  }
  // Left where it stands, the piece is lost, and the attacker cannot be taken for free.
  const wins = (board: Chess | null, square: Square, from?: Square) => !!board?.moves({ verbose: true })
    .some(m => m.captured && m.to === square && (!from || m.from === from) && captureExchange(board, m) >= 100);
  const chased = better.san.includes("+") ? null : new Chess(better.after);
  if (chased && answer && !answer.captured && better.piece !== "k" && VALUE[answer.piece] > VALUE[better.piece] &&
    wins(passPosition(chased), answer.from, better.to) && !wins(chased, better.to)) {
    return { kind: "chase", missed: true, at: 1, text: `${was}${whose} ${NAME[better.piece]} attacks ${mine} ${NAME[answer.piece]} and drives it to ${answer.to}.`,
      habit: `Before ${played.captured ? "you take" : "a quiet move"}, look for a safe move that attacks a bigger piece.` };
  }
  if (played.san.includes("+") && !played.captured && !better.san.includes("+") && first && first.piece !== "k" && !first.captured) {
    const hits = VALUE[first.piece] < VALUE[played.piece] && new Chess(first.after).attackers(played.to, first.color).includes(first.to);
    return { kind: "blocked", missed: false, at: 0, attacks: hits, habit: "Before you give a check, see how they can stop it.",
      text: `${Whose} check on ${played.to} wins nothing: ${mine} ${NAME[first.piece]} stops it on ${first.to}${hits ? ` and attacks ${whose} ${NAME[played.piece]}` : ""}.` };
  }
  return null;
}

/** You take something and they take as much somewhere else: even on paper, but it is what the move let happen. */
function inReturn(played: Move, line: readonly string[], whose: string): Reason | null {
  if (!played.captured) return null;
  const loss = firstWin(played.after, line, 0) ?? atOnce(played.after, line, 0), take = loss?.moves[0];
  if (!loss || loss.at || !take?.captured || victimSquare(take) === played.to || VALUE[take.captured] < worth(played) ||
    captureExchange(new Chess(take.before), take) < 100) return null;
  const reason = cause(played, describe(loss, whose), take, whose);
  return { ...reason, gain: 0, text: `${whose === "your" ? "You" : "They"} took a ${NAME[played.captured]}, but ${reason.text[0]!.toLowerCase()}${reason.text.slice(1)}` };
}

/** What the reply to a mistake wins. `whose` is "your" when the player made the mistake. */
export function costOf(fenBefore: string, san: string, replyLine: readonly string[], whose: "your" | "their"): Reason | null {
  const played = new Chess(fenBefore).move(san);
  const win = firstWin(played.after, replyLine, worth(played), played.to), now = win?.at === 0 ? null : atOnce(played.after, replyLine, worth(played));
  // A piece that falls at once is what there was to see, not the one that falls after it.
  const loss = now && (!win || VALUE[now.moves[0]!.captured!] >= VALUE[win.moves[win.at]!.captured ?? "p"]) ? now : win;
  const reason = loss && lost(played, loss, whose);
  if (reason && (reason.at === 0 || reason.kind === "fork")) return reason;
  let first: Move | undefined;
  try { first = replyLine[0] ? new Chess(played.after).move(replyLine[0]) : undefined; } catch { /* no line */ }
  const mate = mateThreat(first);
  if (first && mate) {
    const mine = whose === "your" ? "their" : "your", take = loss?.moves[loss.at];
    const move = does(first, mine);
    const Move = move[0]!.toUpperCase() + move.slice(1), piece = new Chess(first.after).get(mate.from)?.type;
    const threat = mate.from !== first.to && piece ? `${Move}, and ${mine} ${NAME[piece]} threatens checkmate on ${mate.to}.`
      : `${Move} and ${move.endsWith(" castle") ? "threaten" : "threatens"} checkmate on ${mate.to}.`;
    if (!reason) return { kind: "mate-threat", mate, target: mate.to, by: mate.from, at: 0, end: 0, gain: 0, text: threat };
    return { ...reason, mate, text: take?.captured && take.captured !== "p" ? `${threat} Stopping it costs ${whose} ${NAME[take.captured]}.` : threat };
  }
  return reason ?? inReturn(played, replyLine, whose) ?? castling(played, replyLine, whose);
}

/** The same capture also answers the better move, which then takes something for it. What it takes, or null. */
export function wonBack(fenBefore: string, san: string, cost: Reason, bestLine: readonly string[]): Move | null {
  if (cost.at || cost.kind === "moved-into") return null;
  try {
    const board = new Chess(fenBefore), best = board.move(bestLine[0]!), take = board.move(bestLine[1]!), back = board.move(bestLine[2]!);
    if (best.captured || new Chess(fenBefore).move(san).captured) return null;
    return take.captured && victimSquare(take) === cost.target && take.from === cost.by && back.captured && worth(back) >= 3 ? back : null;
  } catch { return null; }
}

/** The better move loses the same piece, taken by the same one: then this loss is not what made the move a mistake. */
export function fallsAnyway(fenBefore: string, cost: Reason, bestLine: readonly string[]): boolean {
  if (!["ignored", "taken", "later", "guard-left", "line-opened"].includes(cost.kind) || !bestLine.length) return false;
  try {
    const best = new Chess(fenBefore).move(bestLine[0]!), loss = firstWin(best.after, bestLine.slice(1), worth(best));
    return !!loss && loss.gain >= cost.gain && victimSquare(loss.moves[loss.at]!) === cost.target && loss.moves[loss.at]!.captured === new Chess(fenBefore).get(cost.target)?.type;
  } catch { return false; }
}

/** The better move would have won clearly more than the mistake lost: that is the point to make, not the pawn that fell. */
export const outweighs = (missed: Reason | null | undefined, cost: Reason | null | undefined): boolean =>
  !!missed && (!cost || cost.kind !== "mate-threat" && (missed.gain >= cost.gain + 2 || missed.at === 0 && cost.kind === "later" && missed.gain >= cost.gain));

/** What the better move would have won, when the move played does not win as much. */
export function missedBy(fenBefore: string, san: string, bestLine: readonly string[], replyLine: readonly string[], who: "you" | "they"): Reason | null {
  const gain = firstWin(fenBefore, bestLine, 0);
  if (!gain) return null;
  if ((firstWin(fenBefore, [san, ...replyLine], 0)?.total ?? 0) >= gain.total) return null;
  const whose = who === "you" ? "their" : "your", You = who === "you" ? "You" : "They", mine = who === "you" ? "your" : "their";
  const first = gain.moves[0]!, take = gain.moves[gain.at]!;
  // They took that piece too, only with another one: the piece is not what was missed.
  const played = new Chess(fenBefore).move(san);
  if (gain.at === 0 && played.captured && victimSquare(played) === victimSquare(take)) return null;
  // A pawn they take back is a trade.
  if (gain.at === 0 && take.captured === "p" && captureExchange(new Chess(take.before), take) < 100) return null;
  const reason = describe(gain, whose);
  // Three moves deep without a threat on the way is an engine line, not something you could have seen.
  if (reason.kind === "attack" && !reason.trapped && givenUp(gain)) return null;
  if (reason.kind === "later" && (gain.at > 2 || walkedIn(gain) || take.captured === "p" && !visible(first, take))) return null;
  if (gain.at) {
    const text = reason.kind === "later" ? reason.text.replace(/^\w+ win/, `${You} could win`)
      : reason.kind === "promotes" ? `${You} could get a new ${NAME[take.promotion!]}: first ${does(first, mine)}.`
      : `${You} could ${first.captured ? `take the ${NAME[first.captured]} on ${victimSquare(first)} with ${mine} ${NAME[first.piece]}` : `play ${mine} ${NAME[first.piece]} to ${first.to}`}. That ${reason.text.slice(reason.text.indexOf("attacks"))}`;
    return { ...reason, text };
  }
  if (!take.captured) return { ...reason, text: `${You} could get a new ${NAME[take.promotion!]}: ${mine} pawn goes to ${take.to}.` };
  const free = !new Chess(take.after).moves({ verbose: true }).some(m => m.to === take.to && m.captured);
  const price = reason.text.match(/ (?:You|They) only get a (\w+) for it\.$/)?.[1];
  return { ...reason, text: `${You} could take ${whose} ${NAME[take.captured]} on ${victimSquare(take)}${free ? " for free" : ""} with ${mine} ${NAME[take.piece]}.${price ? ` It costs only a ${price}.` : ""}` };
}

/** What to look for before settling on a move, when a better one was there. The move played may have been a capture itself. */
export const look = (san: string, takes: boolean) => takes
  ? san.includes("x") ? "Before you take, look for something better to take." : "Before a quiet move, look for something you can take."
  : `Before ${san.includes("x") ? "you take" : "a quiet move"}, look for a move that attacks something.`;

/** The one thing to do differently next game. `reason` is what a mistake cost (`costOf`) or, with `missed`, what the better move would have won (`missedBy`). */
export function habit(reason: Reason, missed = false, san = ""): string {
  if (missed) return look(san, reason.at === 0);
  switch (reason.kind) {
    case "moved-into": return "Before you let go of a piece, check what can take it there.";
    case "ignored": return "Before you move, check which of your pieces is under attack.";
    case "guard-left": return "Before you move a piece, check what it was guarding.";
    case "line-opened": return "Before you move a piece, check what stands behind it.";
    case "fork": return "Before you move, look for a square where one of their pieces hits two of yours.";
    case "attack": return reason.trapped ? "Before you move, check that your pieces have a way back." : "Before you move, check what they could attack next.";
    case "skewer": return "Watch for two of your pieces in one line.";
    case "mate-threat": return "Before you move, look at every check they could give next.";
    case "castling": return reason.opened ? "Leave the pawns in front of your king at home until you have castled." : "Castle early, before they can check your king.";
    case "promotes": return "Watch their pawns near the last row, and stop them in time.";
    default: return reason.mate ? "Before you move, look at every check they could give next." : "Before you move, check what they could take next.";
  }
}
/** The same for a checkmate: one you allowed, or one you passed over. */
export const mateHabit = (missed: boolean) => missed ? "Look at every check you can give before you play something else." : "Before you move, look at every check they could give next.";
