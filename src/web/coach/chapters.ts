export interface Chapter {
  id: string;
  piece: string;
  name: string;
  concept: string;
  intro: string;
  // The recorded continuation, verified against the PGN. Other branches are examples.
  game: string;
  event: string;
  lesson: string;
}
export const chapters: Chapter[] = [
  {
    id: "rook-lift",
    piece: "wR",
    name: "When to stop pushing",
    concept: "Keep the way open for your rook",
    intro:
      "A file is a column, and rooks need an empty path up it. In this game a pawn and a rook can both capture on the same square. You’ll choose, then see what each capture leaves behind.",
    game: "gxh6 Kh7 b3 Qa3+",
    event: "White won a pawn but blocked the rook. Three moves later Black was the one giving check.",
    lesson: "Both captures win a pawn. The difference is who gets to make the next threat.",
  },
  {
    id: "push",
    piece: "wP",
    name: "When to push again",
    concept: "Give check first",
    intro:
      "A check forces an answer. When two rooks share a file, the back rook can take over the front rook’s job. That frees one piece to work elsewhere.",
    game: "h7+ Kh8 exf6 Rxf6",
    event:
      "White got this right. The check tied down the king, then White traded a pawn without moving the guard.",
    lesson:
      "Both move orders reach the same position here. The check first limits Black’s choices. The rook’s job matters more than its rank.",
  },
  {
    id: "pause",
    piece: "bN",
    name: "What can hit back?",
    concept: "Before you take in the middle",
    intro:
      "A pawn break attacks another pawn to change the structure. Here Black also attacks a bishop. Follow the pieces that can replace the pawn on e5.",
    game: "dxe5 fxe5 Bg5 Nxg5 Nxg5",
    event:
      "Taking on e5 did not end the attack on the bishop. White traded it for a knight and went on to win.",
    lesson:
      "Move the bishop first and the new pawn hits an empty square. Capture first and you still have to rescue the bishop.",
  },
  {
    id: "entry",
    piece: "bK",
    name: "When the king can stop reacting",
    concept: "King against king with pawns left",
    intro:
      "Your king can build a wall because the other king may never stand next to it. Your extra kingside pawn only matters if that wall holds.",
    game: "f5 Kb5 h6 a4",
    event: "Black advanced before closing b5. White’s king got through and started escorting the a-pawn.",
    lesson:
      "Best play holds a draw here. The winning line is conditional. White gives you time with h3 and later helps open the h-file.",
  },
  {
    id: "race",
    piece: "bP",
    name: "Will the king catch it?",
    concept: "Count to the last row",
    intro:
      "A passed pawn has no enemy pawn ahead on its file or the two neighboring files that can stop it. A king still can. Count moves to the promotion square, even if a queen appears.",
    game: "",
    event:
      "A simplified ending isolates the race. Both sides start only one move away from changing the result.",
    lesson:
      "Moving diagonally gains a file and a rank in one turn. Going straight up leaves the king one file short.",
  },
  {
    id: "back-rank",
    piece: "bR",
    name: "When the pawns don’t matter",
    concept: "Mate before you take a pawn",
    intro:
      "A mating net needs a check, no safe king move, no way to block, and no way to capture the checker. The king can quietly do half the work.",
    game: "Kxf3 Rc6 Ke4 b6",
    event: "Black took a pawn instead of mating. White got time to push another pawn.",
    lesson:
      "The rook check only mates if the king still covers h2. Winning a pawn cost the chance to end the game.",
  },
  {
    id: "tempo",
    piece: "wK",
    name: "Leave the guard at home",
    concept: "Don’t move a piece that is needed",
    intro:
      "Imagine your piece missing from its square. What could they take now? Gain time by attacking a piece while keeping a needed guard in place.",
    game: "e4 Rxf4 e5 Re4+",
    event:
      "The pawn push gave up f4. Black’s rook went from defending to giving check. The game ended in a draw.",
    lesson:
      "A king move can improve your position and attack a rook without spending the pawn that holds f4.",
  },
  {
    id: "block",
    piece: "wQ",
    name: "Close the last exit",
    concept: "Which check leads to mate",
    intro:
      "A forcing move limits the opponent’s choices. Compare two checks. Only one forces their rook to stand where their king wants to go.",
    game: "Qh7+ Kf7 Qh5+ Kg8 Rd4",
    event: "The king escaped. The same position returned two moves later and White missed mate again.",
    lesson: "Your queen must guard f7 until their rook occupies it. Only then is it free to give mate.",
  },
  {
    id: "clearance",
    piece: "wQ",
    name: "Look through the king",
    concept: "Win the piece behind the king",
    intro:
      "A skewer attacks the front piece to expose the piece behind it. It is the game of “Close the last exit”, a little later. That mate is gone. Look for a new target.",
    game: "Rg4 Bxg4",
    event: "White tried to add a rook to the attack. Black’s bishop took it and White resigned.",
    lesson: "The rook move lost material. Checking first moved the last blocker and won the queen.",
  },
];

// One observation per recorded move, with the outcome reserved for the last move.
export const observations: Record<string, string[]> = {
  "rook-lift": [
    "White takes with the pawn. Trace the rook’s path up the h-file. Where must it stop?",
    "Black uses the corner square. White’s pawn now runs straight into the king.",
    "The b-pawn attacks the bishop on a4. Find a check Black can give before moving it.",
  ],
  push: [
    "The pawn gives check. Which rook keeps the king from taking it?",
    "Black blocks the pawn. Both rooks are still on the same file.",
    "White removes the f-pawn. Can Black take back without letting the h-pawn promote?",
  ],
  pause: [
    "The pawn that attacked the bishop is gone. Which pawn can replace it?",
    "Black’s f-pawn now attacks f4 from e5. White has to deal with the same problem twice.",
    "The bishop steps onto the e4 knight’s route. Check whether a white piece can take back.",
    "Black trades a knight for the bishop. Follow the white knight on f3.",
  ],
  entry: [
    "The pawn advances, but the king is still on c7. Does it reach b5?",
    "White enters b5 and can now help the a-pawn advance.",
    "Another pawn move. Compare how far the two kings are from a4.",
  ],
  "back-rank": [
    "The king wins a pawn. What happened to its control of h2?",
    "White’s rook moves to c6, ready to help on the sixth rank.",
    "The black king has moved even farther from h2. Would the rook check on a1 still mate?",
  ],
  tempo: [
    "Watch the square the e-pawn used to guard. Can the h4 rook reach it through g4?",
    "Black takes on f4. The g4 pawn blocks your rook’s path to the capture.",
    "The advanced pawn leaves e4 empty. Look down the e-file toward your king.",
  ],
  block: [
    "The queen gives check but g7 cuts off her sideways line to f7.",
    "The king uses the exit. Which white piece covered f7 before the check?",
    "White checks again from the original square. Black has more than one reply.",
    "The position repeats. Look for a different check that keeps f7 closed.",
  ],
  clearance: [
    "White tries to add an attacker. Trace the diagonal from Black’s bishop on c8 to the new rook square.",
  ],
};
