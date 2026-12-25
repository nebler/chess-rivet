import { vocab } from "../vocab.ts";
import type { MatchState, PlanEvidence } from "../../domain/types.ts";
import type { Exploit } from "../../bot/strategy.ts";

export const planCopy: Record<Exploit, string> = {
  blunder: "It gives checks and looks for pieces you leave unguarded.",
  "missed-threat": "It gives checks and threatens to take your pieces.",
  "hung-material": "It takes pieces you leave unguarded.",
  "allowed-mate": "It gives checks that can lead to checkmate.",
  "thrown-win": "It looks for chances to trade pieces.",
  fork: "It attacks two of your pieces at once.",
  hangingPiece: "It takes pieces you leave unguarded.",
  discoveredAttack: "It moves one piece aside to attack with another.",
  doubleCheck: "It looks for ways to check your king with two pieces at once.",
  promotion: "It tries to get a pawn to the last rank.",
  rookEndgame: "It trades down to positions with rooks and pawns.",
  pawnEndgame: "It trades down to positions with only kings and pawns.",
  queenEndgame: "It trades down to positions with queens and pawns.",
  bishopEndgame: "It trades down to positions with bishops and pawns.",
  knightEndgame: "It trades down to positions with knights and pawns.",
  queenRookEndgame: "It trades down to positions with a queen facing a rook.",
  "missed-fork": "It gives you chances to attack two pieces at once, betting you won’t see them.",
  "missed-capture": "It leaves pieces you could take, betting you won’t see them.",
  "time-pressure": "It looks for checks and capture threats because you rushed moves in past games.",
};

export const counters: Record<Exploit, string> = {
  blunder: "Before you move, look for the strongest check or capture in reply.",
  "missed-threat": "Ask what the last move attacks and whether you can defend it.",
  "hung-material": "Check what your piece stops defending when it moves.",
  "allowed-mate": "Find a safe escape square for your king before the next check.",
  "thrown-win": "Before a trade, count the material that would remain.",
  fork: "Find the fork square. Guard it or move a target.",
  hangingPiece: "Check what your piece stops defending when it moves.",
  discoveredAttack: "Look past the piece that moved. Did it uncover a line to your king or queen?",
  doubleCheck: "Keep an escape square open. Only a king move can answer double check.",
  promotion: "Try to block the passed pawn before it reaches the seventh rank.",
  rookEndgame: "Look for a way to put your rook behind a passed pawn.",
  pawnEndgame: "Count the moves each side needs to promote before trading your last piece.",
  queenEndgame: "Before you push a pawn, make sure they can’t keep checking your king.",
  bishopEndgame: "Look for pawns on the color your bishop can attack.",
  knightEndgame: "Check for knight forks before advancing your king.",
  queenRookEndgame: "Look for checks that attack the rook at the same time.",
  "missed-fork": "Start with checks. Can the checking piece attack another target too?",
  "missed-capture": "Scan for loose pieces and count the recaptures before you take.",
  "time-pressure": "Even with seconds left, check what the last move threatens.",
};

export function openingCopy(behavior: string) {
  if (behavior.startsWith("Heads for")) return { text: "It heads for a position where you went wrong before.", counter: "" };
  return {
    text: behavior.replace(/^Replay /, "It likes to replay ").replace(/[^.!?]$/, "$&."),
    counter: "Develop a piece and protect your king before repeating the line.",
  };
}

export function planOrigin(games: number | undefined, source: PlanEvidence["source"]) {
  if (!games || !Number.isSafeInteger(games) || games < 1) return "";
  const noun = games === 1 ? "game" : "games";
  return source === "bank" ? `From ${games} imported ${noun}` : `From ${games} of your games`;
}

export function matchCopy(plan: NonNullable<MatchState["plan"]>) {
  const { id, behavior, source, gamesSeen } = plan;
  const copy = id === "opening" ? openingCopy(behavior) : { text: planCopy[id] ?? behavior, counter: counters[id] };
  const origin = planOrigin(gamesSeen, source);
  return { ...copy, label: origin && source !== "practice" ? `${vocab.nemesisPlan} · ${origin}` : vocab.nemesisPlan };
}
