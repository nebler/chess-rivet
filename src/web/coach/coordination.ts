import { Chess, type Move } from "chess.js";
import type { Insight } from "./insight.ts";

// Compare two captures only when both are legal and the rook can stay for a move.
// This is a question about cooperation, never a claim about the best move.
export function supportedEntry(m: Move, ply: number): Insight | null {
  if (!m.captured || !["p", "r"].includes(m.piece) || !/^[gh][2367]$/.test(m.to)) return null;
  const b = new Chess(m.before);
  const king = b.findPiece({ color: m.color === "w" ? "b" : "w", type: "k" })[0]!;
  if (Math.abs(+king[1]! - +m.to[1]!) > 2 || Math.abs(king.charCodeAt(0) - m.to.charCodeAt(0)) > 2)
    return null;
  const takes = b.moves({ verbose: true }).filter((x) => x.to === m.to && x.captured && !x.isEnPassant());
  const rook = takes.find((x) => x.piece === "r" && x.from[0] === m.to[0]);
  const pawns = takes.filter((x) => x.piece === "p").map((x) => x.from);
  if (!rook || !pawns.length || (m.piece === "r" && rook.from !== m.from)) return null;
  b.move(rook);
  if (b.isGameOver() || b.moves({ verbose: true }).some((x) => x.to === m.to || x.san.endsWith("#")))
    return null;
  const played = m.from === rook.from;
  return {
    concept: "supported-entry",
    ply,
    fen: m.before,
    title: "A pawn can guard instead of taking",
    outcome: played ? "found" : "example",
    question: `If your rook takes on ${m.to}, tap a pawn that would guard it there.`,
    answers: pawns,
    hint: "Look one diagonal step back from the landing square, toward your side.",
    why: `Your rook on ${rook.from} and the pawn on ${pawns[0]} can both take on ${m.to}. If the pawn takes, your own pawn blocks the rook. Let the rook go first and the pawn still has a job.`,
    habit:
      "Before a pawn capture near their king, look down the file. Could a rook use that square while the pawn protects it? Check their counterplay before choosing.",
    steps: [
      {
        san: rook.san,
        marks: [rook.from + rook.to, ...pawns.map((p) => p + rook.to), rook.to],
        text: `${played ? "In your game" : "Possible line"} · ${rook.san}. The pawn on ${pawns[0]} guards ${rook.to}. They have no immediate capture of the rook. Now look for a second piece that can join the attack.`,
      },
    ],
  };
}
