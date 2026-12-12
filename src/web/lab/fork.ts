import { Chess, type Move, type Square } from "chess.js";
import type { Color } from "../../domain/types.ts";

export interface Fork {
  fen: string;
  color: Color;
  mistake: string;
  check: string;
  defense: string;
  otherReply: string;
}

export const example: Fork = {
  fen: "2b2rk1/pp3ppp/4p3/8/1n2PN2/8/PP3PPP/R1B1KB2 w - - 0 17",
  color: "white",
  mistake: "h2h3",
  check: "b4c2",
  defense: "f1d3",
  otherReply: "c8d7",
};

function legalMove(board: Chess, uci: string) {
  if (!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(uci)) return;
  return board.moves({ square: uci.slice(0, 2) as Square, verbose: true }).find(m => m.lan === uci);
}

function knightCheck(move: Move, check: string) {
  const after = new Chess(move.after);
  if (after.isDrawByFiftyMoves()) return;
  const knight = legalMove(after, check);
  if (knight?.piece !== "n") return;
  const checked = new Chess(knight.after);
  const [king] = checked.findPiece({ color: move.color, type: "k" });
  if (!king || !checked.attackers(king, knight.color).includes(knight.to) || checked.isGameOver()) return;
  const replies = checked.moves({ verbose: true });
  const canTake = replies.some(m => m.to === knight.to && m.captured === "n");
  return { after, knight, replies, canTake };
}

// Require a playable example of the fork, without claiming the gain is forced.
function canTakeMajor(knight: Move, replies: Move[]) {
  return replies.some(reply => {
    const escaped = new Chess(reply.after);
    return !escaped.isGameOver() && escaped.moves({ square: knight.to, verbose: true })
      .some(m => m.captured === "r" || m.captured === "q");
  });
}

/** With a defense, verify that exact move. Otherwise find one for practice. */
export function findFork(fen: string, mistake: string, check: string, defense?: string): Fork | null {
  let board: Chess;
  try {
    board = new Chess(fen);
  } catch {
    return null;
  }
  const owner = board.turn();
  const opponent = owner === "w" ? "b" : "w";
  const [king] = board.findPiece({ color: opponent, type: "k" });
  if (!king || board.isAttacked(king, owner) || board.isGameOver()) return null;
  const original = legalMove(board, mistake);
  if (!original) return null;
  const old = knightCheck(original, check);
  if (!old || old.canTake || !canTakeMajor(old.knight, old.replies)) return null;

  const candidates = defense === undefined ? board.moves({ verbose: true }) : [legalMove(board, defense)];
  for (const move of candidates) {
    if (!move || move.lan === mistake) continue;
    const branch = knightCheck(move, check);
    if (!branch?.canTake) continue;
    const other = branch.after.moves({ verbose: true }).find(m => m.lan !== check);
    if (other) return {
      fen, color: owner === "w" ? "white" : "black", mistake, check, defense: move.lan, otherReply: other.lan,
    };
  }
  return null;
}
