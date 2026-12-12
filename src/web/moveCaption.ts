import type { Color, Move } from "chess.js";

export const PIECE = { p: "pawn", n: "knight", b: "bishop", r: "rook", q: "queen", k: "king" };

export function plainMove(move: Move, owner: Color): string {
  const who = move.color === owner ? "Your" : "Their";
  if (move.isKingsideCastle() || move.isQueensideCastle()) {
    return (move.color === owner ? "You" : "They") + (move.isKingsideCastle() ? " castle kingside" : " castle queenside");
  }
  const action = move.captured ? "takes " + (move.color === owner ? "their " : "your ") + PIECE[move.captured] : "moves";
  const square = move.captured ? " on " : " to ";
  return who + " " + PIECE[move.piece] + " " + action + square + move.to
    + (move.isEnPassant() ? " en passant" : "") + (move.promotion ? " and becomes a " + PIECE[move.promotion] : "");
}

export function moveCaption(move: Move, owner: Color) {
  const check = move.san.endsWith("#") ? " Checkmate." : move.san.endsWith("+") ? " Check." : "";
  return plainMove(move, owner) + "." + check;
}
