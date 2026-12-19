import type { Decision } from "./decision.ts";

/** A question asked in an example frame. The frame's text becomes the explanation after it is answered. */
export type ExampleAsk = Decision & { why: string };
export interface Example {
  title: string;
  source: string;
  fen: string;
  // Moves (space separated), explanation and board marks. The first frame is the starting position.
  steps: [moves: string, reason: string, marks: string, ask?: ExampleAsk][];
}
export const foundations: Record<string, Example[]> = {
  "rook-lift": [
    {
      title: "How the h-file opened",
      source: "Game · move 7",
      fen: "rnbqk2r/ppp2pp1/4pn1p/3p4/3P4/2P1PNb1/PP3PPP/RN1QKB1R w KQkq - 0 7",
      steps: [
        [
          "",
          "From h1 the rook now sees all the way up to Black’s pawn on h6. A file with none of your own pawns on it is a road for your rook. It still needs support before it can land there.",
          "h1h6",
          {
            kind: "move",
            question: "Black just took your bishop on g3. Play as White: recapture with the pawn that clears a file for the rook you already have.",
            answers: ["hxg3"],
            cue: "Each capture moves a pawn off its file. Which of those two files has a rook at the bottom?",
            why: "Which file did the capture clear?",
            replies: {
              fxg3:
                "fxg3 is a normal recapture too, but it clears the f-file, where you have no rook yet. The h1 rook is still stuck behind h2.",
            },
          },
        ],
      ],
    },
    {
      title: "When the route becomes useful",
      source: "Game · move 19",
      fen: "3r1rk1/2p1qpp1/p3p2p/1p2P3/b2R1PP1/2P1P3/PP2Q3/2K2B1R w - - 1 19",
      steps: [
        [
          "",
          "From g5 the pawn hits h6 and the rook backs it up from h1. Now two white pieces aim at h6, and only the g7 pawn defends it. Black also has play: …b4 against c3, beside your king.",
          "g5h6 h1h6 !g7h6",
          {
            kind: "move",
            question: "Twelve moves later the rook still sees h6. Play as White: attack h6 a second time.",
            answers: ["g5"],
            cue: "Count what attacks h6 now. A pawn can add one more.",
            why: "Who attacks h6, and who defends it?",
            replies: {
              ...Object.fromEntries(
                ["Rh2", "Rh3", "Rh4", "Rh5"].map((san) => [
                  san,
                  san + " keeps the same rook on the same file, so h6 is still attacked just once.",
                ]),
              ),
              Rxh6: "Rxh6 gives up the rook for a pawn: the g7 pawn takes it back. Add a second attacker first.",
            },
          },
        ],
        [
          "g5 g6",
          "Black answered with …g6. The g7 pawn left, so nothing black defends h6 any more. Count the white pieces that can reach it.",
          "g5h6 h1h6",
        ],
      ],
    },
  ],
  entry: [
    {
      title: "Get in front of your pawn",
      source: "Simplified ending",
      fen: "8/8/8/3p4/2k5/8/4K3/8 b - - 0 1",
      steps: [
        [
          "",
          "In this ending the key squares are c3, d3 and e3. Reach one with your king and you can force promotion. Which can you reach right now?",
          "c3 d3 e3",
        ],
        [
          "Kc3",
          "You reached c3. Your king now covers d4, the next square for the pawn. Watch one way White can resist.",
          "c3d4",
        ],
        ["Ke3", "White approaches d4 too. Is the next push safe?", "!e3d4 c3d4"],
        ["d4+", "The pawn gives check and your king protects it. White cannot take it.", "c3d4 d4e3"],
        ["Ke2", "The king retreats. It can reach d3, but so can yours.", "!e2d3 c3d3"],
        ["d3+", "One more protected check. Notice which piece is doing the work.", "c3d3"],
        ["Ke1", "Your king covers d2 but not d1. Bring it forward to guard the finish.", "!e1d2 c3c2"],
        ["Kc2", "From c2 the king protects both d2 and the promotion square d1.", "c2d2 c2d1"],
        ["Kf2", "White backs away. Your king has built the whole route.", "c2d1"],
        ["d2", "The pawn is one step away. Could the white king take it next?", "c2d2"],
        ["Ke2", "White comes close but still cannot take the pawn or step onto d1.", "c2d1 c2d2"],
        [
          "d1=Q+",
          "The pawn promotes with check. First secure the next square, then push. The exact key squares depend on the pawn’s rank and file.",
          "c2d1",
        ],
      ],
    },
    {
      title: "Make a passed pawn",
      source: "Simplified ending",
      fen: "7k/8/8/pp6/8/1P6/8/7K b - - 0 1",
      steps: [
        [
          "",
          "Two against one. Start by examining the pawn with no opponent on its file. The b5 pawn can support its advance.",
          "a5a4 b5a4",
        ],
        ["a4", "If White takes on a4, which pawn will be left after the exchange?", "!b3a4 b5a4"],
        ["bxa4", "White’s only pawn has left the b-file. Take it with the neighboring pawn.", "b5a4"],
        [
          "bxa4",
          "The b-pawn became a passed a-pawn. There’s no enemy pawn ahead that can stop it. Count the king’s distance too.",
          "a4 a1 !h1",
        ],
        ["Kg2", "White’s king needs six more moves to a1. Your pawn needs three.", "!g2 a1"],
        ["a3", "Two pushes left.", "a3 a1"],
        ["Kf3", "The king is still five files away.", "!f3 a1"],
        ["a2", "The last step is clear.", "a2a1"],
        ["Ke4", "White cannot catch the pawn, even after promotion.", "!e4 a1"],
        [
          "a1=Q",
          "The extra pawn won because the exchange created a runner and the king was too far away. In the game the kings are closer. First keep White out.",
          "a1",
        ],
      ],
    },
  ],
};
