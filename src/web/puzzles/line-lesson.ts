import { Chess, type Move, type Square } from "chess.js";
import type { OpeningPosition } from "../../domain/opening.ts";
import type { Color } from "../../domain/types.ts";
import { captureExchange, passPosition } from "../../domain/threats.ts";
import { PIECE } from "../moveCaption.ts";

/** Learning the moves of an opening: what is right, what is worth playing, and why, without the screen. */
export interface Lesson { moves: Move[]; color: Color; again: boolean }

const LONGEST = 60;
/** `again`: learned before, so it is asked from memory at once. */
export const learnUrl = (moves: readonly string[], color: Color, again = false) => `/drills?learn=${moves.join(".")}&color=${color}${again ? "&again=1" : ""}`;

/** Null when the address has no moves that can be played. */
export function readLesson(query: URLSearchParams): Lesson | null {
  const list = (query.get("learn") ?? "").split("."), color = query.get("color") ?? "white";
  if (color !== "white" && color !== "black" || list.length > LONGEST) return null;
  const board = new Chess(), moves: Move[] = [];
  try {
    for (const uci of list) {
      const move = board.move(uci);
      if (move.lan !== uci) return null;
      moves.push(move);
    }
  } catch { return null; }
  return { moves, color, again: query.has("again") };
}

/** A move that costs this much win chance is a mistake. Nobody should learn it by heart. */
export const MISTAKE = 10;
/** Less than this is no difference a player could see. */
export const EQUAL = 4;

/** What a move costs the side that plays it, in win chance. Null when one of the two positions has no score. */
export function costBetween(before: number | null | undefined, after: number | null | undefined, mover: Move["color"]) {
  if (before == null || after == null) return null;
  return Math.max(0, mover === "w" ? before - after : after - before);
}

/** Should this move of a line be learned at all? A gambit that keeps the game open is fine, a move that loses it is not. */
export function unsound(before: number | null | undefined, after: number | null | undefined, mover: Move["color"]) {
  const cost = costBetween(before, after, mover);
  return cost !== null && cost >= MISTAKE && (cost >= 2 * MISTAKE || (mover === "w" ? after! : 100 - after!) < 45);
}

/** Does this king or rook move give up castling, which it still had? */
export function losesCastling(move: Move) {
  const rights = (fen: string) => fen.split(" ")[2]!.replace(move.color === "w" ? /[^KQ]/g : /[^kq]/g, "");
  return move.piece === "k" && !!rights(move.before) && !rights(move.after) && !move.isKingsideCastle() && !move.isQueensideCastle();
}

export type Verdict = "equal" | "worse" | "mistake" | "unknown";
/** Another move than the line's, against the line's. Both scores are White's after the move. */
export function compareTry(line: number | null | undefined, tried: number | null | undefined, mover: Move["color"]): Verdict {
  const cost = costBetween(line, tried, mover);
  return cost === null ? "unknown" : cost <= EQUAL ? "equal" : cost < MISTAKE ? "worse" : "mistake";
}

/** The answer the model expects most from players around this level, when the engine's line does not say more. */
export function expected({ human, best }: OpeningPosition, level: number) {
  const near = [...human].sort((a, b) => Math.abs(a.level - level) - Math.abs(b.level - level))[0];
  return near?.moves[0]?.uci ?? best[0]?.uci ?? null;
}

const home = { w: "1", b: "8" }, value = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 99 };
const capturesOn = (board: Chess, square: Square) => board.moves({ verbose: true }).filter(m => m.to === square && m.captured && captureExchange(board, m) > 0);

const middle = new Set<Square>(["d4", "e4", "d5", "e5"]), files = "abcdefgh";
const pawnSquares = ({ to, color }: Move) => [-1, 1].flatMap(side => files[files.indexOf(to[0]!) + side] ?? []).map(file => file + (Number(to[1]) + (color === "w" ? 1 : -1)) as Square);

/** Why a move is played, and the square it is about, for the board to point at. */
export interface Reason { text: string; at?: Square }

/**
 * What a move does that can be read off the board, for the first time through. Empty when it is only a good move.
 * `last` is the move before it. `next` are the moves the line goes on with: they tell what a quiet move gets ready.
 */
export function reason(move: Move, last?: Move, next: readonly Move[] = []): Reason {
  const before = new Chess(move.before), after = new Chess(move.after), piece = PIECE[move.piece];
  if (after.isCheckmate()) return { text: "Checkmate." };
  if (move.isKingsideCastle() || move.isQueensideCastle()) return { text: "Your king goes to safety, and the rook joins in." };
  const taken = Math.max(0, ...capturesOn(after, move.to).map(reply => captureExchange(after, reply)));
  if (move.captured) {
    if (taken > 100 * value[move.captured] + 100) return { text: `You give your ${piece} for ${move.captured === "p" ? "this pawn" : "their " + PIECE[move.captured]}.` };
    return { text: last?.captured && last.to === move.to ? "You take back." : `It takes their ${PIECE[move.captured]}.` };
  }
  if (after.isCheck()) return { text: "Check." };
  const offer = move.piece === "p" && taken > 0 ? ", and offers them a pawn." : ".";
  const theirs = passPosition(before);
  // Something of yours could be won before, and cannot any more.
  if (theirs) for (const threat of theirs.moves({ verbose: true })) {
    if (!threat.captured || captureExchange(theirs, threat) <= 0) continue;
    if (threat.to === move.from) { if (!capturesOn(after, move.to).length) return { text: `Your ${piece} was in danger. Now it is safe.` }; continue; }
    if (after.get(threat.to)?.color === move.color && !capturesOn(after, threat.to).length) return { text: `It protects your ${PIECE[threat.captured]} on ${threat.to}.`, at: threat.to };
  }
  // It wants to take something next.
  const then = passPosition(after);
  const wins = then?.moves({ verbose: true }).filter(m => m.from === move.to && m.captured && captureExchange(then, m) > 0)
    .sort((a, b) => value[b.captured!] - value[a.captured!])[0];
  if (wins) return { text: `It attacks their ${PIECE[wins.captured!]} on ${wins.to}${offer}`, at: wins.to };
  const own = next.filter(m => m.color === move.color).slice(0, 2), guards = move.piece === "p" ? pawnSquares(move) : [];
  // A quiet pawn move often gets the next one ready: c6 before d5, c3 before d4.
  const ready = !middle.has(move.to) && own.find(m => m.piece === "p" && !m.captured && middle.has(m.to) && guards.includes(m.to));
  if (ready) return { text: `It guards ${ready.to}, where your next pawn goes.`, at: ready.to };
  const developed = (move.piece === "n" || move.piece === "b") && move.from[1] === home[move.color];
  const arrives = developed ? `Your ${piece} comes into the game` : "", them = move.color === "w" ? "b" : "w";
  const aimed = hits(after, move).filter(at => !hits(before, move, move.from).includes(at));
  // f7 and f2 at the start: the one pawn that has no other guard than the king.
  const alone = aimed.find(at => after.get(at)!.type === "p" && after.attackers(at, them).every(from => after.get(from)?.type === "k") && after.attackers(at, them).length);
  if (alone) return { text: `${arrives ? arrives + " and" : "It"} aims at ${alone}. Only their king guards that pawn.`, at: alone };
  const aims = aimed[0], behind = aims && move.piece === "b" ? beyond(after, move.to, aims) : null;
  if (developed && move.piece === "b" && !behind) {
    const shut = own.find(m => m.piece === "p" && !m.captured && between(move.from, move.to).includes(m.to));
    if (shut) return { text: `Your bishop comes out before your pawn on ${shut.to} shuts it in.`, at: shut.to };
  }
  if (aims) {
    const target = `their ${PIECE[after.get(aims)!.type]}`;
    if (behind) return { text: `${arrives ? arrives + ". It" : "It"} aims at ${target}, with the ${behind} behind it.`, at: aims };
    return { text: `${arrives ? arrives + " and" : "It"} aims at ${target} on ${aims}${offer}`, at: aims };
  }
  if (developed) return { text: arrives + "." };
  const props = backs(before, after, move);
  const room = own.find(m => m.to === move.from && (m.piece === "b" || m.piece === "n"));
  if (move.piece === "p" && room && !props && !middle.has(move.to)) return { text: `It makes room for your ${PIECE[room.piece]} on ${move.from}.`, at: move.from };
  if (props) return { text: `It backs up your ${PIECE[after.get(props)!.type]} on ${props}.`, at: props };
  if (move.piece === "p") {
    if (middle.has(move.to)) return { text: "A pawn in the middle takes space." };
    const centre = guards.find(at => middle.has(at));
    if (centre && /[45]/.test(move.to[1]!)) return { text: `It guards ${centre}, in the middle.`, at: centre };
    const rank = home[move.color], opened = (["c" + rank, "f" + rank] as Square[]).find(at => before.get(at)?.type === "b" && before.get(at)?.color === move.color &&
      !before.moves({ square: at }).length && reach(after, at) > 0);
    if (opened) return { text: "It opens the way for your bishop." };
    const kept = guards.map(at => ({ at, by: [...new Set((theirs?.moves({ verbose: true }) ?? []).filter(m => m.to === at && (m.piece === "n" || m.piece === "b")).map(m => PIECE[m.piece]))] }))
      .find(({ at, by }) => by.length && !before.get(at) && !before.attackers(at, move.color).some(from => before.get(from)?.type === "p"));
    if (kept) return { text: `It keeps their ${kept.by.join(" and ")} off ${kept.at}.`, at: kept.at };
    if (centre) return { text: `It guards ${centre}, in the middle.`, at: centre };
    const retreat = after.board().flat().find(p => p?.type === "b" && p.color === move.color && p.square[1] !== rank && passPosition(after)?.moves({ square: p.square, verbose: true }).some(m => m.to === move.from));
    if (retreat) return { text: `Your bishop can go back to ${move.from} now.`, at: move.from };
  }
  if (move.piece === "r" && open(after, move.to[0]!)) return { text: "The rook takes the open line." };
  return { text: "" };
}
/** Moves of a bishop in a position where the other side is to move. */
function reach(board: Chess, at: Square) { return passPosition(board)?.moves({ square: at }).length ?? 0; }
const open = (board: Chess, file: string) => !board.board().flat().some(p => p?.type === "p" && p.square[0] === file);
/** Their pieces that a piece looks at, the best one first. The king is not one: that would be check. */
function hits(board: Chess, { color, to }: Move, from = to): Square[] {
  return board.board().flat().flatMap(p => p && p.color !== color && p.type !== "k" && board.attackers(p.square, color).includes(from) ? [p] : [])
    .sort((a, b) => value[b.type] - value[a.type] || board.attackers(b.square, color).length - board.attackers(a.square, color).length).map(p => p.square);
}
/** Something of yours they attack, which has one more guard now. */
function backs(before: Chess, after: Chess, { color, to, from }: Move): Square | undefined {
  const them = color === "w" ? "b" : "w";
  return after.board().flat().find(p => p && p.color === color && p.type !== "k" && p.square !== to && after.attackers(p.square, them).length &&
    after.attackers(p.square, color).includes(to) && !before.attackers(p.square, color).includes(from))?.square;
}
/** The squares a bishop passes. */
function between(from: string, to: string) {
  const x = Math.sign(to.charCodeAt(0) - from.charCodeAt(0)), y = Math.sign(Number(to[1]) - Number(from[1])), squares: string[] = [];
  for (let at = from; at !== to;) { at = String.fromCharCode(at.charCodeAt(0) + x) + (Number(at[1]) + y); if (at !== to) squares.push(at); }
  return squares;
}
/** Their king or queen on the same line right behind a smaller piece. */
function beyond(board: Chess, from: Square, over: Square) {
  const x = Math.sign(over.charCodeAt(0) - from.charCodeAt(0)), y = Math.sign(Number(over[1]) - Number(from[1])), front = board.get(over)!;
  if (front.type === "p" || front.type === "q") return null;
  for (let file = over.charCodeAt(0) + x, rank = Number(over[1]) + y; file > 96 && file < 105 && rank > 0 && rank < 9; file += x, rank += y) {
    const piece = board.get(String.fromCharCode(file) + rank as Square);
    if (piece) return piece.color === front.color && (piece.type === "q" || piece.type === "k") ? PIECE[piece.type] : null;
  }
  return null;
}
