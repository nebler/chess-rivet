import { Chess, type Move } from "chess.js";
import { course } from "./course.ts";

export type Beat = [moves: string, title: string, reason: string, marks?: string];
export interface Guide {
  id: string;
  title: string;
  rule: string;
  routes: { label: string; beats: Beat[] }[];
}

// Each beat starts where the previous one ended. The reader can stop on every ply.
export const guides: Guide[] = [
  {
    id: "rook-lift",
    title: "When the pawn should stop",
    rule: "Before pushing, look at the square your pawn already protects. A piece may need it more.",
    routes: [
      {
        label: "Can the rook take?",
        beats: [
          [
            "",
            "Two pieces want h6",
            "Take with the pawn and it blocks the rook. Take with the rook and the g5 pawn guards it.",
            "g5h6 h1h6",
          ],
          [
            "Rxh6",
            "The rook lands on a guarded square",
            "The g5 pawn guards the rook. Black’s king can come close, but it can’t take.",
            "g5h6",
          ],
          [
            "Kg7",
            "The king attacks, but can’t take",
            "A king can never capture onto a square your pawn attacks. You have a free move.",
            "g5h6 !g7h6",
          ],
          [
            "Qh2",
            "Queen behind rook",
            "Your queen backs up the rook along the h-file. Rh7+ is the next threat.",
            "h2h6 h6h7",
          ],
          [
            "Rh8",
            "Black challenges h6 with a rook",
            "Unlike the king, a rook may take on a guarded square. It just costs the rook.",
            "!h8h6 g5h6 h2h6",
          ],
          [
            "Rxd8 Qxd8",
            "Black’s queen comes to d8",
            "Black had to take back. Now the queen and the a4 bishop both reach d1, next to your king.",
            "!d8d1 !a4d1",
          ],
          [
            "b3 Rxh6",
            "The rook takes on a guarded square",
            "Black chose the trade on h6. Taking on b3 was the other way to save material. Either way your recapture comes with check.",
            "!h8h6 g5h6 h2h6",
          ],
          [
            "gxh6+",
            "What the exchange bought",
            "All four rooks are gone. You won the h6 pawn with check, and the a4 bishop is still unguarded. The g5 pawn earned that by staying put.",
            "h2h6 h6g7 b3a4",
          ],
        ],
      },
      {
        label: "Pawn first",
        beats: [
          [
            "",
            "Same starting position",
            "Watch where the rook could land and what protects that square.",
            "h1h6 g5h6",
          ],
          [
            "gxh6",
            "The game move",
            "Your pawn reached h6 but your rook is stuck behind it. The pawn can no longer protect a rook on h6.",
            "h1h6",
          ],
          [
            "b4",
            "Black has time to hit back",
            "Both captures won a pawn. Here Black gets the first threat near your king, attacking c3. In the rook line you kept the initiative by giving check.",
            "!b4c3",
          ],
        ],
      },
    ],
  },
  {
    id: "push",
    title: "When a pawn push buys time",
    rule: "A rook belongs where it has a job. Leave a guard behind before moving the other rook.",
    routes: [
      {
        label: "Why not take on f6?",
        beats: [
          [
            "",
            "Which rook is doing the work?",
            "The rook on h4 protects h6. The rook on h1 sits behind it. When a pawn advances, see whether the rook will still have a clear path to it.",
            "h4h6 h1h4",
          ],
          [
            "h7+ Kh8",
            "Black chooses the corner",
            "The rook guards h7. Black can go to f7 or g7, but chooses h8 to block promotion. You get a turn to work elsewhere.",
            "h4h7",
          ],
          [
            "exf6",
            "The pawn on f6 can be taken",
            "Black can absolutely take it. The point was to remove Black’s f-pawn while the king stays stuck. Watch the rook on f8.",
            "!f8f6",
          ],
          [
            "Rxf6",
            "Black did take it in the game",
            "One pawn each has gone. The h7 pawn still holds the king near the corner. Now ask whether you need both rooks to protect one pawn.",
            "h4h7 h1h4",
          ],
          [
            "Rd4",
            "One rook can leave",
            "The front rook attacks the pawn on a4. The rear rook now protects h7 directly. If you had just one rook, this same move would leave the pawn exposed.",
            "h1h7 d4a4",
          ],
          [
            "Rf8 Rd2",
            "What does the second rank buy?",
            "A rank is a row. On your second rank a rook can defend pawns sideways. Here d2 guards c2. Keep the other rook behind your passed pawn so it can advance safely.",
            "d2c2 h1h7",
          ],
        ],
      },
      {
        label: "Capture first",
        beats: [
          [
            "exf6 Rxf6",
            "This order works too",
            "In this line Black takes back. Now h7 gives check. Black could instead have played Kh7 to stand in front of the pawn.",
            "h4h6 h6h7",
          ],
          [
            "h7+ Kh8",
            "Same position, different order",
            "Compare this with the other line after the rook takes on f6. The same pieces end up on the same squares if Black chooses these replies.",
            "h4h7",
          ],
        ],
      },
    ],
  },
  {
    id: "pause",
    title: "Who replaces the pawn on e5?",
    rule: "After a capture, count the pieces that can take back. Then check what each replacement attacks.",
    routes: [
      {
        label: "Knight takes",
        beats: [
          [
            "",
            "Black just struck the center",
            "The e5 pawn attacks both the bishop and the d4 pawn. A wing push gives Black time to take the bishop.",
            "!e5f4 !e5d4",
          ],
          [
            "Bh2 b5",
            "First get the bishop clear",
            "From h2 the bishop still looks down the diagonal toward e5. Black’s b-pawn push gives White a chance to trade in the center.",
            "h2e5 d4e5",
          ],
          [
            "dxe5",
            "Count the recaptures",
            "Black can take with the c6 knight, f6 pawn or e8 rook. Your knight on f3 and bishop on h2 cover e5. Check the price of each trade before counting pieces.",
            "!c6e5 !f6e5 !e8e5 f3e5 h2e5",
          ],
          [
            "Nxe5",
            "The knight has arrived",
            "Black’s knight took your pawn. It can be taken in turn. Follow the L from f3, not just the straight line through the pawns.",
            "f3e5",
          ],
          [
            "Nxe5 fxe5",
            "Count again",
            "Both sides exchanged a knight and a pawn. The new pawn on e5 attacks f4, but your bishop already moved to h2. That was the reason for retreating.",
            "h2 e5",
          ],
        ],
      },
      {
        label: "Pawn takes",
        beats: [
          [
            "dxe5",
            "What if you take immediately?",
            "Now the bishop is still on f4. Black can still take with a pawn, knight or rook, but the pawn recapture will hit the bishop again.",
            "!c6e5 !f6e5 !e8e5 f3e5 f4e5",
          ],
          [
            "fxe5",
            "New pawn, same threat",
            "The f-pawn replaces the e-pawn. The original attacker is gone, yet your bishop is still attacked.",
            "!e5f4",
          ],
          [
            "Bg3",
            "Look one capture further",
            "Black’s other knight on e4 can take the bishop, but the f2 pawn can recapture. A trade is different from giving the bishop away.",
            "!e4g3 f2g3",
          ],
        ],
      },
    ],
  },
  {
    id: "entry",
    title: "When can my king stop defending?",
    rule: "First shut the king out. If the opponent spends a turn on a pawn, check whether you can start a race without letting the king in.",
    routes: [
      {
        label: "Hold the draw",
        beats: [
          [
            "",
            "Black has no forced win here",
            "You have three pawns against two on the right, but White has a distant a-pawn. Your first job is to stop the king escorting it through b5.",
            "!a6b5 c7c6",
          ],
          [
            "Kc6",
            "Use your king as a barrier",
            "From c6 your king covers b5, b6 and b7. White cannot step onto any of them. A pawn push instead would have left b5 open.",
            "c6b5 c6b6 c6b7",
          ],
          [
            "Ka5 Kc5",
            "You have the opposition",
            "The kings face each other with one square between them. White must move first. This is direct opposition. White must give ground or spend a pawn move.",
            "c5b4 c5b5 c5b6",
          ],
          [
            "Ka4 Kc4",
            "If the king keeps coming, follow",
            "White spent a turn moving the king. Moving yours keeps the three entry squares closed. A draw is a successful defense here.",
            "c4b3 c4b4 c4b5",
          ],
          [
            "Ka5 Kc5",
            "The same position returns",
            "There is no need to gamble on a race. Switch to the other line to see the exact moment you can start pushing.",
            "c5b5",
          ],
        ],
      },
      {
        label: "Play for a win",
        beats: [
          [
            "Kc6 Ka5 Kc5",
            "Same barrier, different choice",
            "White could keep moving the king and hold. In this example White will spend a turn moving a pawn instead.",
            "c5b5",
          ],
          [
            "h3",
            "White gives you a spare turn",
            "In this example White errs with h3. Your king still blocks b4, b5 and b6. You can push because the king needs no help. Count your three pawns against two.",
            "c5b5 h7h5",
          ],
          [
            "h5 f4 h4",
            "Give one pawn a head start",
            "The pawn on h4 cannot advance through h3. Instead of pushing it again, plan to lure the white h-pawn off its file.",
            "!h3g4 h4g3",
          ],
          [
            "Ka4 f6 Kb3",
            "Prepare the trade",
            "The king is coming back. Black’s f-pawn now supports g5. You want to force White to choose which file to abandon.",
            "f6g5 g6g5",
          ],
          [
            "g5 fxg5 fxg5",
            "Remove the first defender",
            "White’s f-pawn is gone. Black still has two pawns against one on this wing. The next pawn push offers a trade.",
            "g5g4 !h3g4",
          ],
          [
            "Kb2 g4 hxg4",
            "The road is clear",
            "White took the offer. The h-pawn left h3, so your h4 pawn has a clear path to promotion. Count three moves to h1.",
            "h4h1",
          ],
          [
            "h3 g5 h2 g6",
            "Who arrives first?",
            "Both sides have a passed pawn. White needs two moves to promote. Black needs one, and it’s Black’s turn.",
            "h2h1 !g6g8",
          ],
          [
            "h1=Q",
            "Now you have a queen",
            "This is a winning example after White’s mistake. The trick was to trade away the pawn blocking h4 while your king kept White far away.",
            "h1g2",
          ],
        ],
      },
    ],
  },
  {
    id: "back-rank",
    title: "A king can do a rook’s job",
    rule: "Before chasing a passed pawn, check whether the other king has a safe exit.",
    routes: [
      {
        label: "Close the exits",
        beats: [
          [
            "",
            "Start with the three exits",
            "Black’s king already covers f2, g2 and h2. The white king can move sideways, but cannot leave the first rank.",
            "g3f2 g3g2 g3h2",
          ],
          [
            "Ra1#",
            "One rook closes the row",
            "The rook controls every square along the first rank. White cannot block the check or take the rook. The passed pawns never get a turn.",
            "a1g1 g3g2",
          ],
        ],
      },
      {
        label: "Take the pawn",
        beats: [
          [
            "Kxf3",
            "A pawn gained, a barrier lost",
            "The king no longer guards h2. That is why the same rook check will no longer be mate.",
            "!g1h2",
          ],
          [
            "a7 Ra1+ Kh2",
            "The king slips out",
            "This example shows the cost of the missing guard. The king escapes and White’s pawn is one step from promotion.",
            "!a7a8",
          ],
        ],
      },
    ],
  },
  {
    id: "tempo",
    title: "Keep the pawn that holds things together",
    rule: "Before moving a pawn, check what it protects now and what could take that piece after you move.",
    routes: [
      {
        label: "Leave it",
        beats: [
          [
            "",
            "Trace the f-file",
            "Black’s rook attacks f4. The pawn on e3 protects it. Moving that pawn gives the rook a target.",
            "!f6f4 e3f4",
          ],
          [
            "Ke2 Rd7",
            "Make the other rook move",
            "The king attacks d3, so here the rook retreats. You improved the king while keeping the defense of f4.",
            "e3f4",
          ],
          [
            "Rh6",
            "Now attack a new target",
            "The rook reaches g6 from the side. The pawn on h7 still ties the king down and e3 still covers f4.",
            "h6g6 e3f4",
          ],
        ],
      },
      {
        label: "Push it",
        beats: [
          [
            "e4",
            "The guard is gone",
            "On e4 the pawn attacks f5 instead of f4. Look down the f-file again.",
            "!f6f4 e4f5",
          ],
          [
            "Rxf4",
            "This happened in the game",
            "White lost the pawn and much of the lead. The two rook positions matter more than the rank number.",
            "!f4g4",
          ],
        ],
      },
    ],
  },
  {
    id: "block",
    title: "Get their rook to shut the door",
    rule: "Before checking, find the escape square your checking piece will stop guarding.",
    routes: [
      {
        label: "Queen check",
        beats: [
          [
            "",
            "Find the escape first",
            "Your queen covers f7 along the diagonal. The rook covers the h-file. A queen check looks tempting, but watch f7.",
            "h5f7 h1h4",
          ],
          [
            "Qh7+",
            "The queen left its post",
            "The black pawn on g7 now blocks your queen’s path to f7. The king can step out.",
            "!g8f7",
          ],
          [
            "Kf7",
            "The attack continues, but mate is gone",
            "Black answered the check by using the very square your queen used to cover. Rewind and keep the queen at home for one move.",
            "f7",
          ],
        ],
      },
      {
        label: "Pawn check",
        beats: [
          [
            "f7+",
            "Spend the pawn instead",
            "The queen still guards f7. The king cannot capture there. The rook must take the checking pawn.",
            "h5f7 !f8f7",
          ],
          [
            "Rxf7",
            "The escape is occupied",
            "The king cannot land on its own rook. Only now should the queen leave its diagonal.",
            "f7 h5h8",
          ],
          [
            "Qh8#",
            "A rook can protect from far away",
            "Your rook on h1 protects the queen. Black’s own rook blocks f7. Moving to f8 would still leave the king on the queen’s rank.",
            "h1h8 f7",
          ],
        ],
      },
    ],
  },
  {
    id: "race",
    title: "Count the race before chasing",
    rule: "Count to the promotion square, including the move when the king can take the new queen.",
    routes: [
      {
        label: "Inside the square",
        beats: [
          [
            "",
            "Four pushes to b8",
            "From b4 count four steps toward promotion and four files sideways. The corners show the square. Black can enter it now on f4, f5 or f6.",
            "b4 b8 f8 f4",
          ],
          [
            "Kf5 b5",
            "Count to the finish",
            "The pawn needs three more pushes. The king needs four steps to b8, including the capture immediately after promotion. Black moves first.",
            "b5b8 f5e6",
          ],
          [
            "Ke6 b6 Kd7 b7 Kc7",
            "Promotion won’t save it",
            "The king reaches c7 as the pawn reaches b7. White has no piece guarding b8.",
            "c7b8",
          ],
          [
            "b8=Q+ Kxb8",
            "Draw",
            "White made a queen, but it never got another turn. The two kings cannot mate each other.",
            "b8",
          ],
        ],
      },
      {
        label: "One step short",
        beats: [
          [
            "Kg6 b5",
            "Going up wasn’t enough",
            "The king moved toward the last rank but stayed on the g-file. It still needs five moves to reach b8.",
            "g6f7 b5b8",
          ],
          [
            "Kf7 b6 Ke7 b7 Kd7 b8=Q",
            "The queen survives",
            "White’s new queen already covers c7 and c8. Black cannot even step there now. That one extra file cost the draw.",
            "!b8c7 !b8c8",
          ],
        ],
      },
    ],
  },
  {
    id: "clearance",
    title: "A check that uncovers a queen",
    rule: "When a piece leaves a line, look all the way to the far end. Can a check move the last blocker?",
    routes: [
      {
        label: "Look behind the king",
        beats: [
          [
            "",
            "What did the rook leave behind?",
            "Black’s rook is on f6. The square it left on f8 is clear. Only the king stands between h8 and the queen on d8.",
            "f8 g8 d8",
          ],
          [
            "Qh8+",
            "Force the king off the line",
            "The rook on h1 guards your queen. Black has only one move. Follow the king as it leaves g8.",
            "h1h8 !g8f7",
          ],
          [
            "Kf7",
            "Look through both empty squares",
            "No piece now blocks the eighth rank. This is a skewer. The king had to move and expose the queen behind it.",
            "h8d8",
          ],
          [
            "Qxd8",
            "The attack became material",
            "A queen is enough of a reward. You don’t need to keep chasing mate to benefit from an attack.",
            "d8",
          ],
        ],
      },
      {
        label: "Bring another rook",
        beats: [
          [
            "Rg4",
            "Where can the bishop go?",
            "The rook looks close to Black’s king. Trace the diagonal from c8 before counting it as an attacker.",
            "!c8g4",
          ],
          [
            "Bxg4",
            "Black takes first",
            "The queen could take back, but a rook for a bishop is a bad bargain here. The check on h8 was more urgent.",
            "h5g4",
          ],
        ],
      },
    ],
  },
];

export function frames(g: Guide, route: number) {
  const lesson = course.find((l) => l.id === g.id)!;
  const b = new Chess(lesson.fen);
  return g.routes[route]!.beats.map(([moves, title, reason, marks]) => {
    const steps: Move[] = [];
    if (moves) for (const san of moves.split(" ")) steps.push(b.move(san));
    return { fen: b.fen(), steps, title, reason, marks: marks?.split(" ") ?? [] };
  });
}
