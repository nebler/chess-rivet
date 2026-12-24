import { Chess, type Move } from "chess.js";
import { frames, type Guide } from "./guides.ts";
import { course } from "./course.ts";

// The intermediate positions matter most in a race. Never skip an exchange.
const between: Record<string, string[]> = {
  race: [
    "You entered the square. A diagonal route can still catch the pawn.",
    "One file and one row closer in a single step. Your target is b8, not the pawn’s current square.",
    "The pawn has two advances left. You also get one move immediately after it promotes.",
    "Keep closing the file gap. The king needs two more moves.",
    "White is one step away. You need to stand next to b8 before promotion.",
    "The new queen checks, but no white piece protects it. Take it immediately.",
  ],
  "race:1": [
    "This step gains a rank but no file. You still need five moves to cross to b8.",
    "You’re closer to the top but still too far to the right.",
    "White needs two pushes. Count the files from f to b.",
    "One file gained. Three files still separate you from b8.",
    "After the next push the queen will control the nearby squares.",
    "You needed to be on c7 by now to take the new queen.",
  ],

  "rook-lift": [
    "You trade off the rook that could take on d4. Black must take back, and the queen lands on d8.",
    "The pawn shuts the bishop’s diagonal to d1 and attacks the bishop. Now Black has to deal with a4 and h6 at once.",
  ],
  push: [
    "The pawn gives check. The rook behind it makes a king capture illegal.",
    "Black has put the rook back on the eighth rank. The rook on h1 already has the h-pawn covered.",
  ],
  pause: [
    "The bishop leaves the attacked square and keeps looking at e5.",
    "Your knight trades for their knight. Both the e8 rook and the f6 pawn can take back. Watch which piece replaces the knight.",
  ],
  entry: [
    "White approaches b4. Stay close enough to keep it closed.",
    "White comes one step closer. Can you close b3 as well?",
    "White retreats. Match the king again to keep b5 closed.",
  ],
  "entry:1": [
    "Cover b5 before worrying about the other wing.",
    "White tries to reach b4. Stay level with the king.",
    "You have time because your king already blocks the way.",
    "White gains space but weakens the square g3.",
    "White’s king steps back toward b2. You can spend the time on a pawn.",
    "The f-pawn will replace the g-pawn if White takes it.",
    "Offer a pawn to remove a defender.",
    "White takes. Black’s f-pawn can replace its neighbor.",
    "White’s king is too far from the h-file to help quickly.",
    "Offer the second trade. If the h-pawn takes, its file opens.",
    "No pawn blocks the path to h1 anymore.",
    "White has a runner too. Compare their distances.",
    "A single push remains. White cannot check you with a queen yet.",
  ],
  "back-rank:1": [
    "White’s rook steps away from your king. See whether your check still covers every exit.",
    "Your rook checks, but your king no longer covers h2.",
  ],
  tempo: ["Your king attacks the rook on d3. The pawn on e3 still covers f4."],
  "push:1": [
    "Black can play Kh7 now, blocking the pawn. Starting with h7+ would have taken that choice away. Here we’ll see what happens if Black takes back.",
    "The h-pawn still has the rook behind it. This check is safe.",
  ],
};
export function walk(g: Guide, route: number) {
  const base = course.find((l) => l.id === g.id)!;
  const notes = between[g.id + (route ? ":1" : "")] ?? [];
  let k = 0;
  const steps = frames(g, route).flatMap((f) => {
    if (!f.steps.length) return [f];
    return f.steps.map((m, i) => {
      if (i === f.steps.length - 1) return { ...f, steps: [m] };
      return {
        fen: m.after,
        title: moveText(m),
        reason:
          notes[k++] ??
          (g.id === "race"
            ? "Count again after this move. The king needs only to reach b8 immediately after promotion."
            : "Look at the squares this move opened. Which reply is now possible?"),
        steps: [m],
        marks: [] as string[],
      };
    });
  });
  if (steps[0]!.steps.length)
    steps.unshift({
      fen: base.fen,
      steps: [],
      title: "Start from the same position",
      reason: g.rule,
      marks: [],
    });
  return steps;
}
export function moveText(m: Move) {
  const piece = { p: "pawn", n: "knight", b: "bishop", r: "rook", q: "queen", k: "king" }[m.piece];
  if (m.promotion)
    return (
      (m.color === "b" ? "Black" : "White") +
      " promotes on " +
      m.to +
      (m.san.endsWith("+") ? " with check" : "")
    );
  return (
    (m.color === "w" ? "White" : "Black") + "’s " + piece + (m.captured ? " takes on " : " moves to ") + m.to
  );
}
export function countRace(b: Chess) {
  const king = b.findPiece({ color: "b", type: "k" })[0]!;
  const pawn = b.findPiece({ color: "w", type: "p" })[0];
  const distance = Math.max(Math.abs(king.charCodeAt(0) - 98), 8 - Number(king[1]));
  return (
    "Black king · " +
    distance +
    " to b8   /   " +
    (pawn ? "White pawn · " + (8 - Number(pawn[1])) + " to b8" : distance ? "White promoted" : "Draw")
  );
}
