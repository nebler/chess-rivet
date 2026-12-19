export const topics = [
  [
    "When to push your pawns",
    "Check the center first. What does another pawn push force? Which piece can use the open file?",
  ],
  ["Check before reacting", "Before chasing a passed pawn, check whether their king can escape."],
  ["Bring the king", "Find the square their king needs. Can you get there first?"],
  ["Keep the lead", "Before moving, check what you leave behind and what can take you."],
] as const;

export interface Lesson {
  id: string;
  topic: number;
  game?: string;
  fen: string;
  played?: [string, string];
  question: string;
  // The first plan is the target. Presentation order is shuffled once per try.
  plans: [string, string][];
  task: string;
  hint: string;
  line: [string, string][];
  mate?: boolean;
  alternatives?: Record<string, [string, string][]>;
  finishes?: Record<string, string>;
  // One verified reply to the player's choice, never a claim of a forced line.
  replies?: Record<string, [string, string]>;
  marks?: [string, string][];
}

export const course: Lesson[] = [
  {
    id: "rook-lift",
    finishes: {
      b3: "This also wins. You challenge the bishop before resuming the attack.",
      Qd2: "This also keeps a winning attack. The queen supports the rook on d4.",
    },
    replies: {
      gxh6: [
        "b4",
        "Your pawn blocks the rook. Black can attack c3 beside your king while you rearrange. Try keeping g5 as a guard.",
      ],
    },
    topic: 0,
    game: "189818701502",
    fen: "3r1rk1/2p1qp2/p3p1pp/1p2P1P1/b2R1P2/2P1P3/PP2Q3/2K2B1R w - - 0 20",
    played: ["gxh6", "The pawn takes the rook’s landing square. That gives up most of the lead."],
    question: "Black played …g6. How do you keep the attack going?",
    plans: [
      [
        "Use the open h-file",
        "The pawn on g5 can protect a rook next to the king. The queen can join behind it.",
      ],
      [
        "Take on h6 with the g-pawn",
        "The pawn would block the rook’s path. What if it stayed to guard the rook?",
      ],
      [
        "Trade the central rook first",
        "That gives Black time to bring the other rook across. Use your open file first.",
      ],
    ],
    task: "Bring a rook into the attack without giving it away.",
    hint: "The g5 pawn protects h6. Look up from the rook on h1.",
    line: [
      ["Rxh6", "The g5 pawn protects your rook on h6. That gives you time to bring another piece."],
      ["Kg7", "The king attacks the rook, but taking it would walk into the g5 pawn’s attack."],
      ["Qh2", "Queen and rook now share the file. The pawn did its job by staying put."],
    ],
    marks: [
      ["g5", "h6"],
      ["g5", "h6"],
      ["h2", "h6"],
    ],
  },
  {
    id: "push",
    topic: 0,
    game: "189817734790",
    fen: "5rk1/2p5/1p2pppP/r3P3/p6R/P3PP2/1PP3P1/4K2R w K - 0 21",
    question: "Black played …g6. How can you tie their king to the corner?",
    plans: [
      [
        "Advance the h-pawn",
        "The pawn gives check and both rooks line up behind it. If the king blocks promotion, switch to the center.",
      ],
      [
        "Take on f6 first",
        "Also strong. But that gives Black time to use the rook. Find the check that makes the king respond immediately.",
      ],
      [
        "Swing a rook to the g-file",
        "Moving the front rook leaves less support behind the pawn. Look for an immediate check.",
      ],
    ],
    task: "Find the pawn check supported by the rooks.",
    hint: "Look at the pawn on h6.",
    line: [
      ["h7+", "The rook on h4 protects the pawn. Black has to answer the check."],
      ["Kh8", "The king blocks your pawn. You can leave it tied down there."],
      ["exf6", "Your attack bought time to take on f6. The pawn on h7 still needs no help."],
    ],
    marks: [
      ["h4", "h7"],
      ["h4", "h7"],
      ["h4", "h7"],
    ],
    alternatives: {
      exf6: [
        ["exf6", "Also winning. You take a pawn and keep the threat of h7+."],
        ["Rxf6", "Black uses the rook to recapture. Your h-pawn still has support."],
        ["Rd4", "One continuation. The front rook becomes active while the other stays behind the pawn."],
      ],
    },
  },
  {
    id: "pause",
    topic: 0,
    game: "189814105462",
    fen: "r2qr1k1/ppp3pp/2n2p2/3pp3/3PnBPP/P3PN2/1PP2P2/2KRQ2R w - - 0 14",
    question: "You pushed h4. Black replied …e5. What comes first now?",
    plans: [
      [
        "Deal with the central break",
        "The pawn on e5 hits both your bishop and d4. Save the bishop or remove the pawn before pressing on the wing.",
      ],
      [
        "Push g5 to attack f6",
        "The pawn on f6 is worth less than your bishop. Black can ignore your push and take on f4.",
      ],
      [
        "Push h5 to control g6",
        "That gains space but makes no immediate threat to the king. Black can take your bishop.",
      ],
    ],
    task: "Save the bishop or remove its attacker.",
    hint: "The bishop can retreat along the diagonal to h2.",
    line: [
      ["Bh2", "The bishop steps out of danger and still looks toward e5."],
      ["b5", "Black starts a race on the other wing. Now there is no unguarded bishop on f4."],
      ["dxe5", "You break up the center. Recheck the threats before restarting your attack."],
    ],
    marks: [
      ["e5", "f4"],
      ["b5", "b4"],
      ["h2", "e5"],
    ],
    alternatives: {
      dxe5: [
        ["dxe5", "The game move. You remove the attacker, but check what can replace it."],
        ["fxe5", "The new pawn hits your bishop again."],
        ["Bg3", "The bishop steps away. If Black exchanges on g3, the f-pawn can recapture."],
      ],
    },
    replies: {
      g5: [
        "exf4",
        "Black ignores the attack on f6 and takes your bishop. A pawn capture in return won’t cover that loss.",
      ],
      h5: ["exf4", "You gained space, but Black took your bishop. Your push didn’t force a reply."],
    },
  },
  {
    id: "back-rank",
    topic: 1,
    game: "189815402164",
    fen: "8/8/P4R2/1P6/5p2/5Pk1/r7/6K1 b - - 0 44",
    played: [
      "Kxf3",
      "Taking a pawn moves your king away from the escape squares. You had mate with one rook move.",
    ],
    question: "White has two dangerous passed pawns. What takes priority?",
    plans: [
      ["Check the king’s escape squares", "Your king already covers all three exits on the second rank."],
      [
        "Get behind the passed pawns",
        "Your rook is already behind the a-pawn. White never gets another push if you mate now.",
      ],
      ["Remove the nearby pawn", "Your king is doing more on g3 than it would by capturing on f3."],
    ],
    task: "Play checkmate in one as Black.",
    hint: "Cut off the whole first rank.",
    mate: true,
    line: [
      [
        "Ra1#",
        "Your rook seals the first rank. Your king covers f2, g2 and h2. The passed pawns never move.",
      ],
    ],
    marks: [["g3", "g2"]],
  },
  {
    id: "entry",
    replies: {
      f5: ["Kb5", "White got the entry square. Compare the king move that would have kept b5 closed."],
      f6: ["Kb5", "White has slipped past. Your king needed to cover b5 first."],
    },
    topic: 2,
    game: "189819554632",
    fen: "8/2k2p1p/K5p1/8/8/8/P4P1P/8 b - - 1 44",
    played: [
      "f5",
      "White can enter on b5. Your extra kingside pawn won’t stop the king escorting the a-pawn.",
    ],
    question: "White’s king wants to escort the a-pawn. What would slow it down?",
    plans: [
      ["Close the king’s way in", "Control b5 now. That makes White go around you."],
      [
        "Race with the f-pawn",
        "White’s king can step to b5 immediately. Check its route before starting a race.",
      ],
      ["Create room with the h-pawn", "That changes the other wing and leaves b5 available."],
    ],
    task: "Keep their king out with a king move.",
    hint: "From c6 your king would cover b5.",
    line: [
      ["Kc6", "The kings cannot stand next to each other. White no longer has b5."],
      ["Ka5", "White tries to approach from the side."],
      ["Kc5", "Your king keeps the gap closed and restricts b4 as well."],
    ],
    marks: [
      ["c6", "b5"],
      ["c6", "b5"],
      ["c5", "b4"],
    ],
  },
  {
    id: "tempo",
    replies: {
      e4: ["Rxf4", "The e-pawn left f4 behind. Now the rook takes it and your winning edge disappears."],
    },
    alternatives: {
      g5: [["g5", "Also winning. You attack the other rook while e3 still protects f4."]],
      R4h3: [["R4h3", "Also winning. The rook now defends e3."]],
      R1h3: [["R1h3", "Also winning. The rook now defends e3."]],
    },
    topic: 3,
    game: "189817734790",
    fen: "7k/2p4P/1p2prp1/8/p4PPR/P1PrP3/1P6/4K2R w K - 1 26",
    played: [
      "e4",
      "The e3 pawn stopped guarding f4. Black played …Rxf4. A winning position eventually ended in a draw.",
    ],
    question: "How can you gain time and keep your pawns protected?",
    plans: [
      [
        "Activate the king with an attack",
        "The king can chase their advanced rook while the e3 pawn keeps guarding f4.",
      ],
      [
        "Push the central pawn",
        "Moving e3 gives up its defense of f4. Their rook is already looking down that file.",
      ],
      [
        "Force the h-pawn through",
        "The enemy king occupies h8. Keep it tied there while you improve your other pieces.",
      ],
    ],
    task: "Attack the rook on d3 with your king. This is one winning plan.",
    hint: "Step diagonally toward the rook on d3.",
    line: [
      ["Ke2", "The rook must deal with the attack. Your pawn on e3 still guards f4."],
      ["Rd7", "Here the rook retreats and your kingside stays intact."],
      ["Rh6", "Your rook attacks g6. Now you can press without abandoning f4."],
    ],
    marks: [
      ["e3", "f4"],
      ["e3", "f4"],
      ["h6", "g6"],
    ],
  },
  {
    id: "counter",
    topic: 0,
    game: "189814105462",
    fen: "r2qr1k1/ppp3pp/2n1pp2/3p4/3PnBPP/P3PN2/1PP2P2/2KRQ2R b - - 0 13",
    question: "Switch sides. How can Black hit two targets with one move?",
    plans: [
      ["Challenge the center", "A central pawn can challenge d4 and hit the bishop at the same time."],
      [
        "Race with the b-pawn",
        "Also playable. But a central break can force White to deal with two threats immediately.",
      ],
      ["Reposition the queen", "White’s pieces are already committed. Challenge the center while you can."],
    ],
    task: "As Black, attack both the bishop and the d4 pawn with one pawn.",
    hint: "Which pawn can advance to e5?",
    line: [
      ["e5", "Black hits f4 and d4. White won this game, but the attack had to pause."],
      ["dxe5", "White took in the game. Retreating the bishop to h2 was also possible."],
      [
        "fxe5",
        "The bishop is under attack again. Before pushing on the wing, check the opponent’s central break.",
      ],
    ],
    marks: [
      ["e5", "f4"],
      ["f6", "e5"],
      ["e5", "f4"],
    ],
  },
  {
    id: "block",
    replies: {
      "Qh7+": [
        "Kf7",
        "Your queen left the diagonal that covered f7. You’re still ahead, but you missed checkmate.",
      ],
    },
    topic: 1,
    game: "189668460418",
    fen: "r1bq1rk1/ppp3p1/5P2/3p3Q/8/4P1P1/PPp2PP1/2KR3R w - - 0 20",
    played: [
      "Qh7+",
      "The queen stopped guarding f7 and the king escaped there. This same position came back on move 22.",
    ],
    question: "How can a check close the king’s escape route?",
    plans: [
      [
        "Force a defender onto the exit",
        "A pawn check makes their own rook occupy the square the king wants.",
      ],
      ["Check with the queen right away", "On h7 the queen no longer covers f7. The king walks out."],
      ["Deal with the c-pawn first", "Check whether you can force mate before spending a move on defense."],
    ],
    task: "Find the first check of a forced mate in two.",
    hint: "Push the pawn on f6.",
    line: [
      ["f7+", "The pawn checks. The queen protects f7, so the king can’t take."],
      ["Rxf7", "The only legal reply. Their own rook has closed the exit."],
      ["Qh8#", "Your rook on h1 protects the queen. There’s no escape on f7."],
    ],
    marks: [
      ["h5", "f7"],
      ["g8", "f7"],
      ["h1", "h8"],
    ],
  },
  {
    id: "race",
    alternatives: Object.fromEntries(
      ["Kf5", "Kf4"].map((first) => [
        first,
        [
          [first, "This also draws. You are inside the pawn’s square."],
          ["b5", "White runs. Keep heading for b8."],
          ["Ke5", "The diagonal route still gets there."],
          ["b6", "Two pushes remain."],
          ["Kd6", "You’re two steps from b8."],
          ["b7", "One push left."],
          ["Kc7", "Your king covers promotion."],
          ["b8=Q+", "The queen is undefended."],
          ["Kxb8", "Draw. You caught it on the last square."],
        ] as [string, string][],
      ]),
    ),
    topic: 2,
    fen: "8/8/8/6k1/1P6/8/8/7K b - - 0 1",
    question: "Can the black king catch the pawn before it gets away?",
    plans: [
      [
        "Enter the pawn’s square",
        "Count four pawn pushes. Trace the corners b4, f4, f8 and b8. If you enter it now, you can catch the pawn.",
      ],
      ["Stay on the g-file and head up", "The pawn will keep advancing. Aim for where it is going."],
      [
        "Approach the white king",
        "Their king is far away on h1. Chasing it costs a turn you need to reach b8.",
      ],
    ],
    task: "Play a king move that catches the pawn.",
    hint: "Step onto the f-file. Count the distance to b8, including your move after promotion.",
    line: [
      ["Kf6", "You’re inside the pawn’s square. You can reach b8 in four more king moves."],
      ["b5", "The pawn has three pushes left."],
      ["Ke7", "Keep moving toward the b-file."],
      ["b6", "Two pushes left."],
      ["Kd7", "Now you’re two king steps from b8."],
      ["b7", "White is about to promote."],
      ["Kc7", "Your king covers b8."],
      ["b8=Q+", "Promotion comes with check, but the queen has no guard."],
      ["Kxb8", "Draw. You only had to reach the queen in time to take it."],
    ],
  },
  {
    id: "clearance",
    replies: {
      Rg4: [
        "Bxg4",
        "The bishop was looking straight at the rook’s landing square. Check the diagonal before adding a piece.",
      ],
    },
    topic: 3,
    game: "189668460418",
    fen: "r1bq2k1/ppp3p1/5r2/3p3Q/3R4/4P1P1/PPp2PP1/2K4R w - - 0 23",
    played: ["Rg4", "The bishop on c8 can take your rook on g4. Black did, and White resigned."],
    question: "Their rook left the back rank. What changed?",
    plans: [
      ["Use the gap to win material", "A check forces the king off the line between your queen and theirs."],
      ["Add a rook to the attack", "The bishop on c8 covers g4. Check the landing square first."],
      [
        "Repeat the old mating pattern",
        "The pawn on f6 is gone. The open eighth rank gives you a different target.",
      ],
    ],
    task: "Give a queen check that lines up both queens.",
    hint: "Look at h8, protected by your rook.",
    line: [
      ["Qh8+", "The queen checks along the eighth rank. The king must leave g8."],
      ["Kf7", "The only legal reply clears the path along the rank."],
      ["Qxd8", "You win the queen. You didn’t need to bring another rook forward."],
    ],
    marks: [
      ["h1", "h8"],
      ["h8", "d8"],
      ["d8", "d8"],
    ],
  },
];

export function matches(lesson: Lesson, san: string) {
  return lesson.mate
    ? san.endsWith("#")
    : san === lesson.line[0]![0] || Object.hasOwn(lesson.alternatives ?? {}, san);
}
