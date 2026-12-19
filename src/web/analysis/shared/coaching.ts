import { Chess, type Move, type Square } from "chess.js";
import { profitableCapture } from "../../recapture.ts";
import { PIECE } from "../../moveCaption.ts";
import type { Cue } from "./lesson.ts";

const RANKS = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth"];
const FILES = "abcdefgh";

/** Squares strictly between two squares on one line, or [] when they do not share a line. */
function between(from: Square, to: Square): Square[] {
  const fx = FILES.indexOf(from[0]!), fy = Number(from[1]) - 1;
  const tx = FILES.indexOf(to[0]!), ty = Number(to[1]) - 1;
  const dx = Math.sign(tx - fx), dy = Math.sign(ty - fy);
  if (!(fx === tx || fy === ty || Math.abs(tx - fx) === Math.abs(ty - fy))) return [];
  const out: Square[] = [];
  for (let x = fx + dx, y = fy + dy; x !== tx || y !== ty; x += dx, y += dy) out.push((FILES[x]! + (y + 1)) as Square);
  return out;
}

function lineName(from: Square, to: Square) {
  if (from[1] === to[1]) return "the " + RANKS[Number(from[1]) - 1] + " rank";
  if (from[0] === to[0]) return "the " + from[0] + "-file";
  return "the diagonal";
}

const NEIGHBOURS = [[-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, -1], [1, 0], [1, 1]] as const;

/** Squares next to the mated king where its own piece stands, and the king could have fled had that piece not been there. */
function blockedExits(mated: Chess): Square[] {
  const side = mated.turn();
  const king = mated.findPiece({ type: "k", color: side })[0];
  if (!king) return [];
  const kx = FILES.indexOf(king[0]!), ky = Number(king[1]);
  const out: Square[] = [];
  for (const [dx, dy] of NEIGHBOURS) {
    const x = kx + dx, y = ky + dy;
    if (x < 0 || x > 7 || y < 1 || y > 8) continue;
    const square = (FILES[x]! + y) as Square;
    const piece = mated.get(square);
    if (!piece || piece.color !== side || piece.type === "k") continue;
    const open = new Chess(mated.fen());
    open.remove(square);
    try {
      if (open.moves({ verbose: true, square: king }).some(m => m.to === square)) out.push(square);
    } catch { /* an illegal test position proves nothing */ }
  }
  return out;
}

/**
 * When the owner's move leaves the other side exactly one legal reply and that reply allows checkmate or a
 * clean capture of a queen or rook, explain the line from the real positions: the only reply, the
 * exit it closes and the path an earlier move cleared. `history` holds earlier positions, oldest
 * first, ending with the position the move was played from. Returns null when nothing is forced.
 */
export function forcedLine(history: readonly string[], board: Chess, move: Move): Cue | null {
  if (board.isGameOver()) return null;
  const replies = board.moves({ verbose: true });
  if (replies.length !== 1) return null;
  const reply = replies[0]!;
  const next = new Chess(reply.after);
  if (next.isGameOver()) return null;
  const follow = next.moves({ verbose: true });
  const lead = (board.isCheck() ? "Check. " : "") + "Their only legal reply is " + reply.san + ". ";
  const mate = follow.find(m => m.san.endsWith("#"));
  if (mate) {
    const mated = new Chess(mate.after);
    const blocked = blockedExits(mated);
    const closed = blocked.includes(reply.to) ? reply.to : null;
    const by = PIECE[reply.promotion ?? reply.piece];
    const text = lead + (closed
      ? "That puts their " + by + " on " + closed + ", blocking the king’s exit, so " + mate.san + " is checkmate."
      : "Then " + mate.san + " is checkmate.");
    return { text, tone: "good", from: mate.from, via: mate.to, targets: closed ? [closed] : [] };
  }
  const value = { q: 0, r: 1 } as Record<string, number>;
  const capture = follow
    .filter(m => m.captured && m.captured in value && profitableCapture(m))
    .sort((a, b) => value[a.captured!]! - value[b.captured!]!)[0];
  if (!capture) return null;
  const take = "Then " + capture.san + " takes their " + PIECE[capture.captured!] + ".";
  // The path the capture travels, and which earlier move emptied a square on it.
  const positions = [...history, board.fen()].map(fen => new Chess(fen));
  const after = [...positions.slice(1), next];
  const last = positions.length - 1;
  const cleared: { square: Square; phrase: string }[] = [];
  for (const square of between(capture.from, capture.to)) {
    for (let i = last; i >= 0; i--) {
      const piece = positions[i]!.get(square);
      if (!piece) continue;
      if (after[i]!.get(square)) break;
      const name = PIECE[piece.type];
      const phrase = i === last ? "the " + name + " has to leave " + square
        : (piece.color === move.color ? "your " : "their ") + name + " left " + square
          + (i === last - 1 ? " with this move" : i === last - 2 ? " on the previous move" : " earlier");
      cleared.push({ square, phrase });
      break;
    }
  }
  const opened = cleared.length
    ? " " + cleared.map(c => c.phrase).join(", and ").replace(/^./, c => c.toUpperCase()) + ", so " + lineName(capture.from, capture.to) + " is open."
    : "";
  return {
    text: lead + take + opened,
    tone: "good", from: capture.from, via: capture.to,
    targets: [...cleared.map(c => c.square), capture.to],
  };
}
