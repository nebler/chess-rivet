import { Chess, type Square } from "chess.js";
import { course } from "./course.ts";

// Each diagram changes one piece or uses a different move. Replaying a legal continuation checks the
// consequence without treating a constructed position as a recorded game.
interface Contrast {
  setup: string;
  from: Square;
  to: Square;
  question: string;
  options: [string, string];
  correct: 0 | 1;
  why: string;
  marks: string;
  proof: string;
  habit: string;
}
export const transfer: Record<string, Contrast> = {
  "rook-lift": {
    setup: "Rxh6 Kg7",
    from: "g5",
    to: "g4",
    question: "The g-pawn is one step farther back. If White ignores the rook with b3, can the king take it?",
    options: ["Yes, it can take", "No, h6 is guarded"],
    correct: 0,
    why: "A pawn on g4 covers h5. It no longer protects h6. After b3 the king can take the rook without walking into check.",
    marks: "g4h5 !g7h6",
    proof: "b3 Kxh6",
    habit:
      "Before lifting a rook, trace its path, find its guard and check what can capture it. A pawn can help more by staying put.",
  },
  push: {
    setup: "h7+ Kh8 exf6 Rxf6",
    from: "h1",
    to: "a1",
    question: "The rear rook moved to a1. Is it still safe for the front rook to leave h7 behind with Rd4?",
    options: ["Yes, the pawn is advanced", "No, the king can take"],
    correct: 1,
    why: "After Rd4 the h-file is empty behind the pawn. Black can take it. A rook behind a passed pawn keeps protecting it as it moves.",
    marks: "h4h7 a1",
    proof: "Rd4 Kxh7",
    habit:
      "Ask what the rook will attack or defend on its new rank. Before moving it, find who takes over its old job.",
  },
  pause: {
    setup: "",
    from: "f6",
    to: "f5",
    question: "Black’s f-pawn is on f5. After dxe5, can that pawn attack your bishop again by taking on e5?",
    options: ["Yes, it replaces the pawn", "No, it attacks e4"],
    correct: 1,
    why: "Black pawns capture diagonally toward lower ranks. Here the knight or rook can still recapture, but the f-pawn no longer replaces the attacker.",
    marks: "!f5e4 !c6e5 !e8e5",
    proof: "dxe5 Nxe5",
    habit:
      "Before a wing push, find their central pawn break. After a trade, ask what replaces the attacker and what it hits next.",
  },
  entry: {
    setup: "Kc6 Ka5 Kc5",
    from: "a5",
    to: "a4",
    question: "White chose Ka4 instead of h3. Which job comes first?",
    options: ["Cover b3 with Kc4", "Start pushing with h5"],
    correct: 0,
    why: "Your king on c5 covers b4 but misses b3. White can approach via b3 after a pawn push. Kc4 keeps the barrier and the draw. There is no forced win here.",
    marks: "c5c4 b3 b4 b5",
    proof: "Kc4 Ka5 Kc5",
    habit:
      "Check whether their king can get around yours. When it cannot, count pawn trades, then count both races. A spare pawn alone guarantees nothing.",
  },
  race: {
    setup: "",
    from: "g5",
    to: "h5",
    question: "Black moves first, one file farther away. Can the king still catch this pawn?",
    options: ["Yes, take the diagonal", "No, one move short"],
    correct: 1,
    why: "From h5 to b8 takes at least six king moves. White needs four pushes. Even with the first move and a turn after promotion, Black gets only five.",
    marks: "h5 b8 b4",
    proof: "Kg6 b5 Kf7 b6 Ke7 b7 Kd7 b8=Q",
    habit:
      "Count the bigger distance, files or ranks. Allow a capture after promotion only if the new queen is unguarded and reachable.",
  },
  "back-rank": {
    setup: "",
    from: "f6",
    to: "e6",
    question: "White can now block Ra1+ with Re1. Does Black still have forced mate?",
    options: ["Yes, take the blocker", "No, the rook saves White"],
    correct: 0,
    why: "The e-file is open, so White gets one extra move. But the king on g1 is too far from e1 to take back. Follow the check through the block.",
    marks: "!e6e1 a2a1",
    proof: "Ra1+ Re1 Rxe1#",
    habit:
      "Test escapes, captures and blocks. If a piece blocks, calculate one move further. Can you take it with check, and can they take back?",
  },
  tempo: {
    setup: "",
    from: "g4",
    to: "g2",
    question: "The g-pawn is back on g2. After e4 and …Rxf4, can White take the rook?",
    options: ["No, e4 left f4 unguarded", "Yes, along the fourth rank"],
    correct: 1,
    why: "The e-pawn still gives up its job. This time g4 is empty, so the rook on h4 already covers f4. This tests the exchange only, not whether e4 is best.",
    marks: "h4f4 !f6f4",
    proof: "e4 Rxf4 Rxf4",
    habit:
      "Before a pawn leaves a guard duty, trace a second defender’s path. Even one piece in the way changes the exchange.",
  },
  block: {
    setup: "f7+ Rxf7",
    from: "h1",
    to: "g1",
    question: "Your rook is on g1 now. Is Qh8 still mate?",
    options: ["Yes, f7 is blocked", "No, the king can take"],
    correct: 1,
    why: "Black’s rook still closes f7. But your rook no longer protects h8, so the king can capture the queen. Blocking the exit was only half the idea.",
    marks: "g1 h8",
    proof: "Qh8+ Kxh8",
    habit:
      "When checking from next to the king, find the piece that protects the checker as well as the squares that close the exits.",
  },
  clearance: {
    setup: "",
    from: "d8",
    to: "b8",
    question: "Black’s queen is behind its bishop on b8. Does Qh8+ still win it immediately after Kf7?",
    options: ["No, the bishop blocks", "Yes, the king moves"],
    correct: 0,
    why: "The king must move, but the bishop on c8 still blocks the route to b8. The target must be on the line with no other piece in the way.",
    marks: "h5h8 c8 b8",
    proof: "Qh8+ Kf7",
    habit:
      "Before giving check, look through the king to the next target. Then check whether the king must move out of the way.",
  },
};

export function twin(id: string, changed: boolean) {
  const t = transfer[id]!;
  const b = new Chess(course.find((l) => l.id === id)!.fen);
  for (const san of t.setup.split(" ").filter(Boolean)) b.move(san);
  if (!changed) return b;
  if (id === "entry") {
    b.move("Ka4");
    return b;
  }
  const piece = b.remove(t.from)!;
  b.put(piece, t.to);
  return new Chess(b.fen());
}

export const consequences: Record<string, string[]> = {
  "rook-lift": [
    "The pawn attacks a4. Black can ignore that threat for a move.",
    "The king takes the rook. A pawn on g4 attacks h5, one square too low.",
  ],
  push: [
    "The rook now attacks a4 but leaves no guard behind the h-pawn.",
    "Black’s king takes the passed pawn. On a1 your rook is seven files away.",
  ],
  pause: [
    "Taking removes the first attacker. The f5 pawn can’t move diagonally backwards.",
    "The knight recaptures instead. From e5 a knight doesn’t attack f4.",
  ],
  entry: [
    "The new king position closes b3, b4 and b5.",
    "White returns to a5. Now b6 is the hole to cover.",
    "Kc5 restores the same barrier. The kings can keep repeating for a draw.",
  ],
  race: [
    "Five files remain.",
    "White has three pushes left.",
    "Four files remain.",
    "Two pushes left.",
    "Three files remain.",
    "White needs one move.",
    "Black cannot reach b8 in one step.",
    "The queen survives. She controls c7 and c8.",
  ],
  "back-rank": [
    "The king has no exit. Can anything stand between a1 and g1?",
    "The rook blocks on e1. White has no piece guarding that square. Can you renew the check?",
    "Checkmate. Your rook covers f1 and h1. Your king on g3 covers f2, g2 and h2. Nothing can block or capture again.",
  ],
  tempo: [
    "The pawn leaves e3. Trace the fourth rank before assuming f4 is loose.",
    "Black takes the pawn. Unlike in the game, g4 is clear.",
    "White takes the rook. The second guard made the same capture costly for Black.",
  ],
  block: [
    "Check, but there’s nothing on the h-file to protect the queen.",
    "The king takes the queen. Blocking f7 was only half the mating net.",
  ],
  clearance: [
    "Check still forces the king to leave the eighth rank.",
    "The first piece you reach is the bishop on c8. Its queen on b8 guards it.",
  ],
};
