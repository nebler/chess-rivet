import { Chess, type Square } from "chess.js";
import type { MomentDetail } from "../../../server/analysis/moment.ts";
import type { Cost, Focus } from "../../../server/analysis/story.ts";

export const PIECE = { p: "pawn", n: "knight", b: "bishop", r: "rook", q: "queen", k: "king" };

export function fallback(d: MomentDetail): { focus: Focus; cost: Cost } {
  const owner = d.owner === "white" ? "w" : "b";
  const opponent = owner === "w" ? "b" : "w";
  const after = new Chess(d.fenAfter);
  const before = new Chess(d.fenBefore);
  let capture: { focus: Focus; cost: Cost } | undefined;

  for (const [at, move] of d.punish.line.entries()) {
    const position = new Chess(at === 0 ? d.fenAfter : d.punish.line[at - 1]!.fen);
    const made = position.move(move.san);
    if (made.color !== opponent) continue;
    if (d.punish.mateIn !== null && position.isCheckmate()) {
      const king = position.board().flat().find((p) => p?.color === owner && p.type === "k")!;
      const blocked = position.board().flatMap((rank, row) => rank.map((_, file) =>
        `${"abcdefgh"[file]}${8 - row}` as Square
      )).filter((square) => square !== king.square
        && Math.abs(square.charCodeAt(0) - king.square.charCodeAt(0)) <= 1
        && Math.abs(Number(square[1]) - Number(king.square[1])) <= 1);
      return {
        focus: { kind: "mate", target: king, move, attackers: [], guards: [], blocked, stillThere: false },
        cost: { kind: "mate", at, piece: null, text: "They give checkmate." },
      };
    }
    if (!capture && made.captured) {
      const square = (made.isEnPassant() ? `${made.to[0]}${made.from[1]}` : made.to) as Square;
      const target = { square, type: made.captured };
      const attackers = after.attackers(square, opponent);
      const guards = after.attackers(square, owner);
      const previous = before.get(square);
      capture = {
        focus: {
          kind: "capture", target, move, attackers, guards, blocked: [],
          stillThere: previous?.color === owner && previous.type === target.type
            && before.attackers(square, opponent).length > before.attackers(square, owner).length
            && attackers.length > guards.length,
        },
        cost: { kind: "piece", at, piece: target, text: `You lose the ${PIECE[target.type]} on ${square}.` },
      };
    }
  }

  return capture ?? {
    focus: { kind: "none", target: null, attackers: [], guards: [], move: null, blocked: [], stillThere: false },
    cost: { kind: "position", at: -1, piece: null, text: "Your winning chances fell after this move." },
  };
}

export function describe(fen: string, san: string) {
  const chess = new Chess(fen);
  const move = chess.move(san);
  if (move.isKingsideCastle() || move.isQueensideCastle()) {
    return move.isKingsideCastle() ? "castled kingside" : "castled queenside";
  }
  const action = move.captured ? "takes on" : "moves to";
  const promotion = move.promotion ? ` and becomes a ${PIECE[move.promotion]}` : "";
  const check = chess.isCheckmate() ? ", giving checkmate" : chess.isCheck() ? ", giving check" : "";
  return `${PIECE[move.piece]} ${action} ${move.to}${promotion}${check}`;
}
