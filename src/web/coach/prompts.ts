import { Chess } from "chess.js";
import { course } from "./course.ts";
import type { Branch, Decision } from "./decision.ts";

/**
 * A question bound to a position in a guide, never to a route index. `at` is the moves from the
 * lesson start, so the binding survives reordered or re-split beats. `then` names the moves the
 * line continues with, which picks the route the question belongs to when two routes share a
 * position. Questions are unscored. A square tap never commits a move; a move answer is judged
 * on the board and then taken back.
 */
export type GuidePrompt = Decision & {
  guide: string;
  at: string;
  then?: string;
  why: string;
  proof: string;
  marks: string;
};
const split = (moves: string) => moves.split(" ").filter(Boolean);
export const promptKey = (p: GuidePrompt) => p.guide + "@" + p.at + (p.then ? " > " + p.then : "");

/** The position a prompt is asked in. Throws if its moves are not legal from the lesson start. */
export function promptPosition(p: GuidePrompt) {
  const lesson = course.find((l) => l.id === p.guide);
  if (!lesson) throw Error("No guide " + p.guide);
  const b = new Chess(lesson.fen);
  for (const san of split(p.at)) b.move(san);
  return b;
}

/** The prompt for a guide position, given the moves played to reach it and the moves still to come. */
export function promptFor(guide: string, played: string[], upcoming: string[]) {
  const at = played.join(" ");
  return prompts.find(
    (p) => p.guide === guide && p.at === at && split(p.then ?? "").every((san, i) => upcoming[i] === san),
  );
}

/** The prompt for step `i` of a walked route. Commentary steps without a move share their position's prompt. */
export function promptAtStep(
  guide: string,
  steps: readonly { steps: readonly { san: string }[] }[],
  i: number,
) {
  const sans = (from: number, to?: number) => steps.slice(from, to).flatMap((s) => s.steps.map((m) => m.san));
  return promptFor(guide, sans(0, i + 1), sans(i + 1));
}

/** Replies for every legal move in a guide position that matches `when`. Keeps feedback specific without listing moves by hand. */
function elsewhere(
  guide: string,
  at: string,
  when: (san: string, after: Chess) => boolean,
  text: (san: string) => string,
) {
  const b = promptPosition({ guide, at } as GuidePrompt);
  const replies: Record<string, string> = {};
  for (const m of b.moves()) {
    const san = m.replace(/[+#]+$/, "");
    const after = new Chess(b.fen());
    after.move(m);
    if (when(san, after)) replies[san] = text(san);
  }
  return replies;
}

/** A branch for every legal move in a guide position that matches `when`, built like `elsewhere`. */
function branchesWhere(
  guide: string,
  at: string,
  when: (san: string, after: Chess) => boolean,
  make: (san: string) => Branch,
) {
  const branches: Record<string, Branch> = {};
  for (const san of Object.keys(elsewhere(guide, at, when, () => ""))) branches[san] = make(san);
  return branches;
}

export const prompts: GuidePrompt[] = [
  {
    guide: "rook-lift",
    at: "",
    then: "Rxh6",
    question:
      "Two white pieces can take on h6. Which capture keeps the attack going?",
    kind: "move",
    answers: ["Rxh6"],
    why: "What does each capture do to the other piece?",
    proof:
      "Push when it adds an attacker. That was g5. Now stop. The pawn stays behind to guard the rook on h6. Taking with the pawn would block the rook.",
    cue: "After the capture, which piece should still be guarding h6?",
    marks: "g5h6 h1h6",
    replies: {
      ...elsewhere(
        "rook-lift",
        "",
        (san) => !san.includes("xh6"),
        (san) => san + " doesn’t take on h6. Right now no black piece defends that pawn.",
      ),
      gxh6: "gxh6 wins the pawn but blocks the rook on h1. How can Black use the free move?",
    },
    branches: {
      gxh6: {
        label: "Play Black’s reply",
        setup: "gxh6",
        ask: "Play as Black: White’s rook is stuck behind h6. Use the free move against White’s king.",
        answers: ["b4"],
        explain:
          "…b4 hits c3. With the h1 rook blocked, White’s winning attack is gone. The game is roughly level. Black actually played …Kh7.",
        marks: "!b4c3",
      },
      Rxh6: {
        optional: true,
        label: "What if Black trades on d4?",
        setup: "Rxh6 Rxd4",
        ask: "Black isn’t forced to do this. Suppose Black trades rooks with …Rxd4. Play as White: take back.",
        answers: ["exd4", "cxd4"],
        explain:
          "Either pawn can take back. White’s g5 pawn still guards the rook on h6. The guide follows …Kg7 instead.",
        marks: "g5h6",
      },
    },
  },
  {
    guide: "rook-lift",
    at: "Rxh6",
    then: "Kg7",
    question: "Black’s king can step next to your rook. Which white pawn stops the king from taking it?",
    kind: "square",
    answers: ["g5"],
    why: "Why can a rook take a guarded piece when a king can’t?",
    proof:
      "The pawn on g5 attacks h6. A king can never move into check. A rook can give itself up there, but you get to take it back.",
    cue: "Look one diagonal step back from the rook.",
    marks: "g5h6",
    replies: {
      e5: "The e5 pawn guards d6 and f6. Look closer to the rook.",
      f4: "The f4 pawn guards e5 and g5. Look one step farther up.",
    },
  },
  {
    guide: "rook-lift",
    at: "Rxh6 Kg7",
    then: "Qh2",
    question:
      "Your pawn guards the rook. How can your queen protect it too without being taken?",
    kind: "move",
    answers: ["Qh2"],
    why: "What does the queen add behind the rook?",
    proof:
      "From h2 the queen backs up the rook along the file. Now Rh7+ is threatened, and if a black rook ever takes on h6, you have two ways to take back.",
    cue: "The queen on e2 reaches two squares on the h-file. One of them is guarded by a black pawn.",
    marks: "h2h6 h6h7",
    replies: {
      Qh5: "Qh5 reaches the h-file, but check which black pawn sees h5.",
      ...Object.fromEntries(
        ["Qg2", "Qf2", "Qd2"].map((san) => [
          san,
          san +
            " keeps a good game, but from there the queen doesn’t back up the rook. Find a safe square on the h-file.",
        ]),
      ),
    },
    branches: {
      Qh5: {
        label: "Play Black’s reply",
        setup: "Qh5",
        ask: "Play as Black: punish the queen on h5.",
        answers: ["gxh5"],
        explain: "…gxh5 wins White’s queen. The g6 pawn guards h5. On the h-file only h2 is safe.",
        marks: "!g6h5",
      },
    },
  },
  {
    guide: "rook-lift",
    at: "Rxh6 Kg7 Qh2",
    then: "Rh8",
    question: "White threatens Rh7+. Play as Black: find the only move that keeps Black in the game.",
    kind: "move",
    answers: ["Rh8"],
    why: "Why does Black need a rook on the h-file?",
    proof:
      "The rook on h8 guards h7 and attacks your rook. It can do what the king could not: take on a guarded square, giving up the rook for yours.",
    cue: "Rh7+ only works while nothing black covers h7. Which black piece can reach the h-file?",
    marks: "!h8h7 !h8h6",
    replies: {
      ...elsewhere(
        "rook-lift",
        "Rxh6 Kg7 Qh2",
        (san) => !["Rh8", "Rg8", "Kg8", "Qf6"].includes(san),
        (san) => "After " + san + ", Rh7+ starts a forced mate. The king runs out of squares.",
      ),
      Rg8: "Rg8 frees f8 for the king, but Rh7+ Kf8 Qh6+ drives it into the open and White wins material.",
      Kg8: "Kg8 walks into Rh8+ Kg7 Qh6, which is mate.",
      Qf6: "gxf6+ takes the queen with check, and Rh8 mates soon after.",
    },
  },
  {
    guide: "rook-lift",
    at: "Rxh6 Kg7 Qh2 Rh8",
    then: "Rxd8",
    question: "Black’s rook hits h6. Your plan?",
    kind: "choice",
    options: [
      {
        label: "Trade rooks on d8 first",
        correct: true,
        reason:
          "Earlier you needed to get onto h6 first. Now Black has committed a rook to h8. Trade on d8 and it becomes Black’s last rook.",
      },
      {
        label: "Trade rooks on h8 now",
        correct: false,
        reason: "Rxh8 Rxh8 hands the h-file to Black’s other rook. A small edge stays; the attack is gone.",
      },
      {
        label: "Swing the d4 rook to b4 or e4",
        correct: false,
        reason: "Either move opens the d-file, and …Rd1 is mate. That rook shields your king.",
      },
    ],
    why: "Which trade keeps your attack?",
    proof:
      "Trade the rook that isn’t part of your attack first. Black has to take back, and the h-file fight happens on your terms.",
    cue: "Look at both black rooks. One attacks h6, the other faces your rook on d4.",
    marks: "d4d8 !h8h6 g5h6",
  },
  {
    guide: "rook-lift",
    at: "Rxh6 Kg7 Qh2 Rh8 Rxd8 Qxd8",
    then: "b3",
    question: "Black threatens mate in one. Play as White: stop it while keeping your lead.",
    kind: "move",
    answers: ["b3", "Be2", "Qe2"],
    why: "How did one pawn move solve two problems?",
    proof: "…Qd1 was mate: the a4 bishop guards d1. b3 shuts that diagonal and hits the bishop.",
    cue: "Find the square next to your king that Black’s queen and bishop both reach.",
    marks: "b3a4 !d8d1",
    replies: {
      ...elsewhere(
        "rook-lift",
        "Rxh6 Kg7 Qh2 Rh8 Rxd8 Qxd8",
        (_, after) => after.moves().includes("Qd1#"),
        (san) => "After " + san + ", Black has mate in one. Play it as Black to see why, or try another move.",
      ),
      Be2: "Be2 works too: it covers d1. The guide follows b3.",
      Qe2: "Qe2 stops mate and White is still better. Leaving the h-file costs most of your lead. Compare b3, which keeps the queen attacking.",
      b4: "b4 gives your king b2, but …Qd1+ Kb2 brings Black’s queen into your camp. The game is about level.",
      Qd2: "Qd2 covers d1, but …Qxd2+ Kxd2 trades queens. Your attack is gone and the game is about level.",
      Bd3: "Bd3 blocks the d-file, but …Qxd3 takes the bishop.",
      Qc2: "…Bxc2 takes your queen.",
      Qh5: "…gxh5 takes your queen.",
    },
    branches: branchesWhere(
      "rook-lift",
      "Rxh6 Kg7 Qh2 Rh8 Rxd8 Qxd8",
      (_, after) => after.moves().includes("Qd1#"),
      (san) => ({
        label: "Play Black’s mate",
        setup: san,
        ask: "Play as Black: mate in one.",
        answers: ["Qd1#"],
        // Only a king next to d1 could take the queen; say so only when it stands there.
        explain: promptPosition({ guide: "rook-lift", at: "Rxh6 Kg7 Qh2 Rh8 Rxd8 Qxd8 " + san } as GuidePrompt)
          .findPiece({ type: "k", color: "w" })
          .some((k) => Math.abs(k.charCodeAt(0) - "d".charCodeAt(0)) <= 1 && Number(k[1]) <= 2)
          ? "…Qd1 is mate. The bishop on a4 guards d1, so White’s king can’t take the queen, and it has no free square. That’s why the answer must cover d1 or block the bishop."
          : "…Qd1 is mate. The queen checks along the first rank and White’s king has no free square. Moving the king doesn’t solve the threat; covering d1 or blocking the bishop does.",
        marks: "!a4d1 !d8d1",
      }),
    ),
  },
  {
    guide: "rook-lift",
    at: "Rxh6 Kg7 Qh2 Rh8 Rxd8 Qxd8 b3 Rxh6",
    then: "gxh6+",
    question: "Black took your rook on h6. Play as White: take back with check.",
    kind: "move",
    answers: ["gxh6", "Qxh6"],
    why: "What does the check buy you?",
    proof: "Black must answer the check, so the a4 bishop stays loose. b3 can take it next move.",
    cue: "Two white pieces guard h6.",
    marks: "h6g7 b3a4",
    replies: {
      Qxh6: "Qxh6+ is safe too. The g5 pawn protects your queen. Black must play Kg8, leaving the bishop on a4 for you.",
      bxa4: "Black’s rook on h6 now attacks your queen on h2. Take back first.",
    },
  },
  {
    guide: "rook-lift",
    at: "gxh6",
    then: "b4",
    question: "Which white piece has lost its route to h6?",
    kind: "square",
    answers: ["h1"],
    why: "What changed even though you won the same pawn?",
    proof:
      "The rook can’t pass through its own pawn. The pawn capture took away the landing square you wanted to use.",
    cue: "Look along the outside file.",
    marks: "h1h6",
  },
  {
    guide: "push",
    at: "h7+ Kh8 exf6 Rxf6",
    then: "Rd4",
    question: "If the front rook leaves, which piece will guard h7?",
    kind: "square",
    answers: ["h1"],
    why: "What must be true about the squares in between?",
    proof:
      "When h4 clears, the rear rook has an uninterrupted file to h7. A rook can leave when another piece can take over its job.",
    cue: "Look behind the rook on h4.",
    marks: "h1h4 h4h7",
    replies: { h4: "That’s the current guard. Look behind it for its replacement." },
  },
  {
    guide: "pause",
    at: "Bh2 b5",
    then: "dxe5",
    question: "After your pawn takes on e5, which black knight could take it?",
    kind: "square",
    answers: ["c6"],
    why: "What else can reach e5?",
    proof:
      "The c6 knight jumps. The f6 pawn and e8 rook can also take. Your knight on f3 and bishop on h2 support e5. A rook costs more than a pawn, so these trades differ.",
    cue: "A knight jumps two squares one way and one across.",
    marks: "!c6e5 !f6e5 !e8e5 f3e5 h2e5",
    replies: {
      e4: "The e4 knight is close, but e5 is one step straight ahead. A knight cannot make that move.",
      f6: "That pawn can take too. Find the knight with the L-shaped route.",
    },
  },
  {
    guide: "pause",
    at: "dxe5",
    then: "fxe5",
    question: "If the f-pawn recaptures, which white piece is attacked again?",
    kind: "square",
    answers: ["f4"],
    why: "Why didn’t the trade remove the problem?",
    proof:
      "A different pawn takes the same job. From e5 it attacks your bishop on f4. Look at what will replace the piece you capture.",
    cue: "Follow the black pawn from f6 to e5, then one diagonal farther.",
    marks: "!f6e5 !e5f4",
  },
  {
    guide: "entry",
    at: "Kc6 Ka5",
    then: "Kc5 Ka4",
    question: "Which square should your king occupy to keep White out of b4, b5 and b6?",
    kind: "square",
    answers: ["c5"],
    why: "Why does moving the king help more than a pawn push here?",
    proof:
      "On c5 your king covers all three entry squares. White cannot step next to your king. The pawn majority can wait while you close the door.",
    cue: "Stand level with the other king, leaving one square between.",
    marks: "c6c5 b4 b5 b6",
  },
  {
    guide: "entry",
    at: "Kc6 Ka5 Kc5 h3",
    then: "h5",
    question: "Which black piece is already keeping the white king out?",
    kind: "square",
    answers: ["c5"],
    why: "Which side just spent a turn without moving its king?",
    proof:
      "White played h3. Your king on c5 still covers the way in. Now your three pawns can race their two. Against a king advance you had to check the barrier again.",
    cue: "Look at the piece covering b4, b5 and b6.",
    marks: "c5b4 c5b5 c5b6",
  },
  {
    guide: "entry",
    at: "Kc6 Ka5 Kc5 h3 h5 f4 h4 Ka4 f6 Kb3 g5 fxg5 fxg5 Kb2",
    then: "g4",
    question: "Which white pawn is blocking the path to h1?",
    kind: "square",
    answers: ["h3"],
    why: "How could you tempt it away without moving the h-pawn?",
    proof:
      "Offer the g-pawn on g4. If White takes, the h-file opens. Giving up a pawn is worthwhile when the remaining pawn can promote first.",
    cue: "Trace straight from h4 to h1.",
    marks: "g5g4 !h3g4",
  },
  {
    guide: "back-rank",
    at: "Kxf3",
    then: "a7",
    question: "Which square on the second rank has the black king stopped covering?",
    kind: "square",
    answers: ["h2"],
    why: "What happens if the rook gives the same check now?",
    proof: "From f3 your king still controls f2 and g2. It’s too far from h2, so the white king has an exit.",
    cue: "Look at the edge next to White’s king.",
    marks: "f3f2 f3g2 !g1h2",
  },
  {
    guide: "tempo",
    at: "",
    then: "e4",
    question: "Which white pawn would lose its guard if you push e4?",
    kind: "square",
    answers: ["f4"],
    why: "Which black piece is waiting for that change?",
    proof:
      "The rook on f6 is lined up with f4. On e3 your pawn can take it back. On e4 that pawn guards f5 instead.",
    cue: "Follow the black rook down the f-file.",
    marks: "e3f4 !f6f4",
  },
  {
    guide: "block",
    at: "",
    then: "Qh7+",
    question: "If your queen checks from h7, where can the king escape?",
    kind: "square",
    answers: ["f7"],
    why: "What does the queen cover now that she will no longer cover?",
    proof:
      "From h5 the queen controls f7. From h7 the black g7 pawn blocks that line. A check can take away your own guard.",
    cue: "Look at the diagonal from h5 toward the king.",
    marks: "h5f7 g7",
  },
  {
    guide: "race",
    at: "",
    then: "Kf5",
    question: "Play a first king step that catches the pawn, even after it promotes.",
    kind: "move",
    answers: ["Kf4", "Kf5", "Kf6"],
    why: "Why can three different king moves work?",
    proof:
      "Four pawn moves give a square from b4 to f8. From the f-file you reach b8 in four steps, catching the new queen.",
    cue: "Enter the square bounded by b4, f4, f8 and b8.",
    marks: "g5f4 g5f5 g5f6",
    replies: {
      Kf4: "Kf4 works too. Four pushes give a square from b4 to f8. From its corner you reach b8 in four diagonal steps.",
      Kf6: "Kf6 works too. Four pushes give a square from b4 to f8. From f6 you reach b8 in four steps.",
      Kg6: "Straight up the g-file gains no file. You arrive one step short of b8.",
      Kh6: "That steps away from the b-file. Count the files from h to b.",
      Kh5: "That steps away from the b-file. Count the files from h to b.",
      Kh4: "That steps away from the b-file. Count the files from h to b.",
      Kg4: "Moving down the g-file gains no file. The pawn runs the other way.",
    },
    branches: {
      Kg6: {
        label: "Try to catch the pawn",
        setup: "Kg6 b5",
        ask: "Bring Black’s king one step closer to b8.",
        chase: "b8",
        answers: ["Kf6", "Kf5", "Kf7"],
        then: "b6 Ke6 b7 Kd7 b8=Q",
        explain:
          "Black is still two steps from b8. To take the new queen immediately, the king had to be just one step away. Kg6 cost that step.",
        marks: "!b8",
      },
    },
  },
  {
    guide: "push",
    at: "",
    then: "h7+",
    question: "Why check with h7+ before exf6?",
    kind: "choice",
    options: [
      {
        label: "The king can’t step to h7",
        correct: true,
        reason:
          "The king must go to f7, g7 or h8. The rook guards h7. Capture on f6 first and Kh7 stops your pawn.",
      },
      {
        label: "The check wins the f6 pawn",
        correct: false,
        reason: "The check doesn’t touch f6. Look at where the king can go.",
      },
      {
        label: "The check forces Kh8",
        correct: false,
        reason: "Kh8 is one reply. The king can also move to g7 or f7. Which square is missing?",
      },
    ],
    why: "Which reply does the check take away?",
    proof:
      "A pawn check limits the replies. Here it keeps the king out of h7, the one square where it would block your pawn.",
    cue: "Compare Black’s king moves after h7+ with those after exf6.",
    marks: "h6h7 h4h7",
  },
  {
    guide: "clearance",
    at: "Qh8+",
    then: "Kf7",
    question: "When Black’s king moves, what valuable piece will be exposed?",
    kind: "square",
    answers: ["d8"],
    why: "Why could you not win it while the rook was on f8?",
    proof:
      "The h1 rook guards your queen. Black’s only reply is Kf7. With the rook gone from f8, the path to d8 opens.",
    cue: "Look past the king along the same rank.",
    marks: "h1h8 !g8f7 f8 d8",
  },
  {
    guide: "push", at: "h7+ Kh8 exf6 Rxf6 Rd4 Rf8", then: "Rd2",
    kind: "move", answers: ["Rd2"],
    question: "Keep one rook behind the runner. Slide the other down its file to defend c2.",
    cue: "Find the intersection of the d-file and the pawn’s rank.",
    why: "What did the second rank buy you?",
    proof: "The rook on d2 guards c2 sideways. The rook on h1 still guards h7. Before choosing a rank, give each rook a job.",
    marks: "d2c2 h1h7",
    replies: { Rg1: "That takes the rear rook away from h7. Keep that guard in place." },
  },
  {
    guide: "pause", at: "dxe5 fxe5", then: "Bg3",
    kind: "move", answers: ["Bg3", "Bh2"],
    question: "Save the bishop by retreating along the diagonal that still points at e5.",
    cue: "Trace the line from e5 through f4 toward the edge.",
    why: "Why leave the bishop on this diagonal?",
    proof: "The bishop steps out of the pawn’s attack but still helps your knight fight for e5. Check what a retreat keeps defending.",
    marks: "g3e5 f3e5",
    replies: { Bh2: "From h2 the bishop still sees e5 through g3 and f4." },
  },
  {
    guide: "back-rank", at: "", then: "Ra1#",
    kind: "move", answers: ["Ra1#"],
    question: "White is one step from a7. Can you end the game before that pawn moves?",
    cue: "Your king already guards the three exits on the second rank. Check along the first.",
    why: "Why can’t the white rook block?",
    proof: "The f4 pawn blocks the white rook’s path to f1. Your rook covers the first rank and your king seals f2, g2 and h2. That’s checkmate.",
    marks: "g3f2 g3g2 g3h2 f4",
    replies: { Kxf3: "The pawn is free, but leaving g3 opens an escape. Find a check first." },
  },
  {
    guide: "back-rank", at: "Kxf3 a7 Ra1+", then: "Kh2",
    kind: "move", answers: ["Kh2"],
    question: "Play White. Can the king escape the same rook check now?",
    cue: "The black king moved one file farther from the edge.",
    why: "Which job did Black abandon?",
    proof: "The king on f3 no longer covers h2. Taking one pawn cost Black the mating net, and White’s a-pawn is one push from promotion.",
    marks: "f3g2 a7a8",
  },
  {
    guide: "tempo", at: "", then: "Ke2",
    kind: "move", answers: ["Ke2"],
    question: "Activate the king with a threat while keeping your pawn chain intact.",
    cue: "Which enemy rook is close enough for your king to attack?",
    why: "How do you gain time without pushing a pawn?",
    proof: "From e2 the king attacks d3. If Black spends a turn saving the rook, your king has moved closer for free. The pawn on e3 still guards f4.",
    marks: "e2d3 e3f4",
    replies: { e4: "That leaves f4 without its pawn guard. Look for an active king move.", g5: "That attacks the f6 rook too. Here practise making the king useful without moving a pawn." },
  },
  {
    guide: "tempo", at: "Ke2 Rd7", then: "Rh6",
    kind: "move", answers: ["Rh6"],
    question: "Use the front rook to attack g6 from the side without moving a pawn.",
    cue: "Look along the row of the g6 pawn. Which square can the h4 rook reach?",
    why: "Why switch targets now?",
    proof: "Black used a turn to retreat. Now g6 needs attention. The e3 pawn still guards f4 and the h1 rook supports the front rook.",
    marks: "h6g6 h1h6 e3f4",
  },
  {
    guide: "block", at: "", then: "f7+",
    kind: "move", answers: ["f7+"],
    question: "Give check while keeping the queen in charge of f7.",
    cue: "A pawn can give check too. Find the square the king wants to use.",
    why: "Why can’t the king take the pawn?",
    proof: "Your queen guards f7 from h5. Black must use the rook to take the pawn, filling the very square the king needs.",
    marks: "h5f7 !f8f7",
    replies: { "Qh7": "The g7 pawn blocks your queen’s view of f7. The king can run there." },
  },
  {
    guide: "block", at: "f7+ Rxf7", then: "Qh8#",
    kind: "move", answers: ["Qh8#"],
    question: "Black’s rook has moved. Finish the attack before it can move again.",
    cue: "The rook on h1 can protect your queen all the way up the file.",
    why: "Why is it safe to leave f7 now?",
    proof: "Black’s own rook blocks f7, the queen covers f8 and the h1 rook stops the king taking the queen. All three conditions make this mate.",
    marks: "h1h8 f7 f8",
  },
  {
    guide: "race", at: "Kf5 b5 Ke6 b6", then: "Kd7",
    kind: "square", answers: ["b8"],
    question: "White has two pushes left. Tap the square your king must be ready to capture on.",
    cue: "Count to the end of the file, even if a queen appears there.",
    why: "How can three king steps match two pushes?",
    proof: "Black moves first. Two steps get the king to c7. White promotes, then Black gets one last turn to take the queen.",
    marks: "e6d7 d7c7 !b6b7 !b7b8",
  },
  {
    guide: "race", at: "Kf5 b5 Ke6 b6 Kd7 b7 Kc7 b8=Q+", then: "Kxb8",
    kind: "move", answers: ["Kxb8"],
    question: "White made a queen with check. Play the move that saves the draw.",
    cue: "A checking piece can be captured if nothing guards it.",
    why: "What decided the race?",
    proof: "The king reached c7 in time to take on b8. White’s king was too far away to guard the new queen. Two kings alone can never give mate.",
    marks: "b8",
  },
  {
    guide: "clearance", at: "", then: "Qh8+",
    kind: "move", answers: ["Qh8+"],
    question: "Check along the back rank from a square your rook guards. Line up the king and queen.",
    cue: "Trace the back rank from d8 past the king. Which square can your rook support?",
    why: "What makes this a skewer?",
    proof: "The king is in front, so it must move first. Then your queen can take the piece behind it. The rook on h1 makes the checking square safe.",
    marks: "h1h8 g8 d8",
    replies: { Qe8: "Black can take your queen on e8. Check from a guarded square.", Rg4: "The bishop on c8 sees g4. Look for a move that forces the king to respond." },
  },
  {
    guide: "clearance", at: "Rg4", then: "Bxg4",
    kind: "move", answers: ["Bxg4"],
    question: "Play Black. Which capture makes White trade a rook for a cheaper piece if they take back?",
    cue: "Trace the diagonal from the bishop on c8.",
    why: "Does the queen’s protection make g4 safe?",
    proof: "White can play Qxg4, but a rook is worth about five pawns and a bishop about three. A guarded square can still be a bad destination.",
    marks: "h5g4",
  },
];
