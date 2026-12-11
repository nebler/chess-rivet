import { Chess, type Color, type PieceSymbol, type Square } from "chess.js";

/** Plain causes a 750 player recognises, in the order they are tried. */
export type StreakCause = "time" | "mate" | "threat" | "hung" | "slip" | "opening" | "other";

export const CAUSE_ORDER: readonly StreakCause[] = ["threat", "hung", "mate", "slip", "opening", "time", "other"];

export interface PieceRef {
  readonly square: Square;
  readonly type: PieceSymbol;
}

export interface ThreatFacts {
  /** The owner's piece that was taken. */
  readonly target: PieceRef;
  /** The opponent's piece that took it. */
  readonly attacker: PieceRef;
  /** How many of the owner's pieces guarded the target in the position the owner moved from (threat) or moved into (hung). */
  readonly defenders: number;
  /** How many of the opponent's pieces attacked it there. */
  readonly attackers: number;
  /** Threat only: the opponent's previous move (SAN) created the attack. */
  readonly createdBy: string | null;
  /** The opponent's capturing reply, SAN. */
  readonly replySan: string;
}

export interface MateFacts {
  readonly line: readonly string[];
  readonly backRank: boolean;
  readonly movesToMate: number;
}

export interface Classification {
  readonly cause: StreakCause;
  /** clear: confirmed on the board by the engine's line; likely: the facts point that way; unsure: no single cause found. */
  readonly confidence: "clear" | "likely" | "unsure";
  readonly threat?: ThreatFacts;
  readonly mate?: MateFacts;
  /** Was the owner winning (≥70%) before the decisive move? */
  readonly wasWinning: boolean;
  /** True when no move cost much: the game slid away in small steps. */
  readonly noSingleMove: boolean;
}

export interface ClassifyInput {
  readonly owner: Color;
  /** Position the opponent moved from before the decisive move (null at ply 0). */
  readonly fenPrev: string | null;
  /** Opponent's previous move (SAN), if any. */
  readonly prevSan: string | null;
  /** Position the owner moved from. */
  readonly fenBefore: string;
  /** The owner's decisive move, UCI. */
  readonly playedUci: string;
  /** Engine best line after the decisive move (opponent to move), UCI. */
  readonly replyPv: readonly string[];
  /** Mate in N from the opponent's side after the move (positive = opponent mates). */
  readonly replyMate: number | null;
  /** Mate score from the owner's side before the move (negative = owner was already being mated). */
  readonly beforeMate: number | null;
  readonly winBefore: number;
  readonly winAfter: number;
  readonly fullMove: number;
  readonly termination: string;
  /** Owner's win chance in the final position. */
  readonly finalWin: number;
}

const VALUE: Record<PieceSymbol, number> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 100 };

function other(color: Color): Color { return color === "w" ? "b" : "w"; }

/** A piece is en prise when it is attacked and unguarded, attacked by something cheaper, or attacked more times than it is guarded. */
export function enPrise(chess: Chess, square: Square): { attackers: Square[]; defenders: Square[]; byCountOnly: boolean } | null {
  const piece = chess.get(square);
  if (!piece || piece.type === "k") return null;
  const attackers = chess.attackers(square, other(piece.color));
  if (!attackers.length) return null;
  const defenders = chess.attackers(square, piece.color);
  const cheapest = Math.min(...attackers.map((s) => VALUE[chess.get(s)!.type]));
  const onlyKing = attackers.every((s) => chess.get(s)!.type === "k");
  const outnumbered = attackers.length > defenders.length;
  if (defenders.length && (onlyKing || (cheapest >= VALUE[piece.type] && !outnumbered))) return null;
  return { attackers, defenders, byCountOnly: defenders.length > 0 && cheapest === VALUE[piece.type] };
}

function load(fen: string) { return new Chess(fen); }

function playUci(chess: Chess, uci: string) {
  return chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), ...(uci.length > 4 ? { promotion: uci[4] } : {}) });
}

/** Play a PV from a FEN, returning the SAN line and the final position (stops at the first illegal move). */
export function playLine(fen: string, pv: readonly string[]) {
  const chess = load(fen);
  const san: string[] = [];
  for (const uci of pv) {
    try { san.push(playUci(chess, uci).san); } catch { break; }
  }
  return { san, chess };
}

function mateFacts(input: ClassifyInput, fenAfter: string): MateFacts | null {
  if (input.replyMate === null || input.replyMate <= 0 || input.replyMate > 3) return null;
  if (input.beforeMate !== null && input.beforeMate < 0) return null;
  const { san, chess } = playLine(fenAfter, input.replyPv.slice(0, input.replyMate * 2));
  if (!chess.isCheckmate()) return null;
  const king = chess.board().flat().find((p) => p?.type === "k" && p.color === input.owner);
  const backRankNo = input.owner === "w" ? "1" : "8";
  const last = chess.history({ verbose: true }).at(-1);
  const backRank = !!king && king.square[1] === backRankNo && !!last && (last.piece === "r" || last.piece === "q") && last.to[1] === backRankNo;
  return { line: san, backRank, movesToMate: input.replyMate };
}

export function classify(input: ClassifyInput): Classification {
  const drop = input.winBefore - input.winAfter;
  const wasWinning = input.winBefore >= 70;
  const noSingleMove = drop < 12;
  const base = { wasWinning, noSingleMove };

  if (/on time|timeout/i.test(input.termination) && input.finalWin >= 40) {
    return { ...base, cause: "time", confidence: "clear" };
  }

  const before = load(input.fenBefore);
  const played = playUci(load(input.fenBefore), input.playedUci);
  const fenAfter = played.after;

  const mate = mateFacts(input, fenAfter);
  if (mate) return { ...base, cause: "mate", confidence: "clear", mate };

  // The opponent's best reply: does it take one of our pieces?
  const after = load(fenAfter);
  const reply = input.replyPv[0];
  let replyMove: ReturnType<typeof playUci> | null = null;
  if (reply) { try { replyMove = playUci(load(fenAfter), reply); } catch { replyMove = null; } }

  const captured = replyMove?.captured;
  if (replyMove && captured && !noSingleMove && (captured !== "p" || drop >= 25)) {
    const square = replyMove.to as Square;
    const target: PieceRef = { square, type: captured };
    const attacker: PieceRef = { square: replyMove.from as Square, type: replyMove.piece };
    const afterPrise = enPrise(after, square);
    const movedHere = played.to === square;
    const beforePiece = before.get(square);
    const beforePrise = !movedHere && beforePiece?.color === input.owner ? enPrise(before, square) : null;

    if (beforePrise && afterPrise) {
      let createdBy: string | null = null;
      if (input.fenPrev) {
        const prev = load(input.fenPrev);
        const prevPiece = prev.get(square);
        const wasPrise = prevPiece?.color === input.owner && prevPiece.type === beforePiece!.type ? enPrise(prev, square) : null;
        if (!wasPrise) createdBy = input.prevSan;
      }
      return {
        ...base, cause: "threat", confidence: beforePrise.byCountOnly ? "likely" : "clear",
        threat: { target, attacker, defenders: beforePrise.defenders.length, attackers: beforePrise.attackers.length, createdBy, replySan: replyMove.san },
      };
    }
    if (afterPrise) {
      return {
        ...base, cause: "hung", confidence: afterPrise.byCountOnly ? "likely" : "clear",
        threat: { target, attacker, defenders: afterPrise.defenders.length, attackers: afterPrise.attackers.length, createdBy: null, replySan: replyMove.san },
      };
    }
    // A capture we can't explain from simple attack counts (pins, overloads, a trade gone wrong).
  }

  if (wasWinning && !noSingleMove) return { ...base, cause: "slip", confidence: "clear" };
  if (input.fullMove < 12 && !noSingleMove) return { ...base, cause: "opening", confidence: "clear" };
  return { ...base, cause: "other", confidence: "unsure" };
}
