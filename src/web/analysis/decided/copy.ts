import { cause, vocab } from "../../vocab.ts";
import { Chess } from "chess.js";
import { captureExchange } from "../../../domain/threats.ts";
import type { Cause, DecidedMoment, DecidedResult, Guess } from "../../../server/analysis/decided-analyse.ts";

/** The words for "What decided it?": pure, so they can be tested without a page. */

export const GUESSES: ReadonlyArray<{ id: Guess; label: string }> = [
  { id: "blunder", label: `${cause.piece} or checkmate` },
  { id: "threat", label: cause.threat },
  { id: "slip", label: cause.slip },
  { id: "clock", label: cause.time },
  { id: "tactic", label: cause.tactic },
  { id: "unsure", label: "Not sure" },
];

export const guessLabel = (g: Guess) => GUESSES.find((x) => x.id === g)?.label ?? g;

/** "6:40", "0:09". */
export function clockText(seconds: number) {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** "12.e4" for White's move, "12…e4" for Black's. */
export function moveText(ply: number, san: string) {
  return `${Math.floor((ply - 1) / 2) + 1}${ply % 2 === 1 ? "." : "…"}${san}`;
}

/** A line of SAN starting at `ply`, numbered as a book prints it: "12…Nxf4 13.d5 Nxd3". */
export function lineText(ply: number, sans: readonly string[]) {
  return sans.map((san, i) => {
    const p = ply + i;
    const white = p % 2 === 1;
    if (white) return `${Math.floor((p - 1) / 2) + 1}.${san}`;
    return i === 0 ? `${Math.floor((p - 1) / 2) + 1}…${san}` : san;
  }).join(" ");
}

function list(items: readonly string[]) {
  return items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

function worth(pawns: number) {
  return pawns >= 8 ? "about a queen's worth of material" : pawns >= 4 ? "about a rook's worth of material" : pawns >= 2 ? "about a piece's worth of material" : "a pawn";
}

/** One true sentence about what happened at the decisive move. */
export function finding(m: DecidedMoment) {
  const played = moveText(m.ply, m.san);
  const reply0 = m.reply[0] ? moveText(m.ply + 1, m.reply[0]) : null;
  const t = m.threat;
  const extra = t && t.forks.length ? `, then hits your ${list(t.forks)} too` : "";
  if (m.mateIn !== null && (m.mateIn <= 3 || !t || m.materialLost < 2)) {
    const mate = m.mateIn === 1 && reply0 ? `${reply0} is mate` : `they have a forced mate in ${m.mateIn}`;
    if (t && t.existedBefore && !t.movedThere) return `Their ${t.attacker} on ${t.from} was already aiming at ${t.to}. You played ${played}, and ${mate}.`;
    return `${played} let them mate: ${mate}.`;
  }
  if (t && t.existedBefore && !t.movedThere) {
    const guard = t.defenders === 0 ? " Nothing guarded it." : "";
    let check = "";
    try { if (m.fenBefore && new Chess(m.fenBefore).inCheck()) check = "You were in check. "; } catch { /* no position */ }
    return `${check}Their ${t.attacker} on ${t.from} already attacked your ${t.target} on ${t.to}.${guard} You played ${played}; ${reply0 ?? "the capture"} takes it${extra}.`;
  }
  if (t && t.at > 0 && reply0) {
    return `${played} allowed ${reply0}. After ${lineText(m.ply + 1, m.reply.slice(0, t.at + 1))}, their ${t.attacker} takes your ${t.target} on ${t.to}${extra}.`;
  }
  if (t && t.movedThere) {
    return `${played} put your ${t.target} on ${t.to}, where their ${t.attacker} on ${t.from} takes it${extra}.`;
  }
  if (t) {
    return `${played} left your ${t.target} on ${t.to} ${t.defenders === 0 ? "unguarded" : "short of guards"}: their ${t.attacker} on ${t.from} takes it${extra}.`;
  }
  if (m.materialLost >= 2 && reply0) return `${played} allowed ${reply0}. The line below wins them ${worth(m.materialLost)}.`;
  return `${played} lost no piece straight away, but it let them take over${reply0 ? ` with ${reply0}` : ""}.`;
}

/** The finding in a few words, for the headline: "their knight already attacked your bishop". */
export function short(m: DecidedMoment) {
  const t = m.threat;
  if (m.mateIn !== null && (m.mateIn <= 3 || !t || m.materialLost < 2)) return t && t.existedBefore && !t.movedThere ? `their ${t.attacker} already threatened mate on ${t.to}` : "your move allowed a forced mate";
  if (t && t.existedBefore && !t.movedThere) return `their ${t.attacker} already attacked your ${t.target}`;
  if (t && t.at > 0 && m.reply[0]) return `your move allowed ${moveText(m.ply + 1, m.reply[0])}`;
  if (t && t.movedThere) return `you put your ${t.target} where their ${t.attacker} takes it`;
  if (t && m.materialLost >= 2) return `your move left your ${t.target} ${t.defenders === 0 ? "unguarded" : "short of guards"}`;
  return `one move took you from ${m.winBefore}% to ${m.winAfter}%`;
}

/** The headline: the engine's answer, set against the owner's guess. [bold, grey] */
export function verdict(guess: Guess, r: DecidedResult): [string, string] {
  const m = r.decisive;
  const has = (c: Cause) => r.causes.includes(c);
  const turned = m ? `move ${m.moveNumber}` : "";
  const left = m?.clockLeft != null ? clockText(m.clockLeft) : null;
  const drop = m ? `${m.winBefore}% → ${m.winAfter}%` : "";
  const peakAt = r.peak.ply ? `move ${Math.ceil(r.peak.ply / 2)}` : "move 1";
  const lostWhat = m?.mateIn != null && (m.mateIn <= 3 || !m.threat || m.materialLost < 2) ? "the game to a mate"
    : m && m.materialLost >= 2 ? (m.threat && ["knight", "bishop", "rook", "queen"].includes(m.threat.target) && !m.threat.forks.length ? `your ${m.threat.target}` : "material")
    : null;
  switch (guess) {
    case "clock":
      if (r.clock.lostOnTime && r.clock.finalWin >= 30) return ["You said the clock, and it was.", `You ran out of time with ${r.clock.finalWin}% still on the board.`];
      if (has("clock") && left) return ["You said the clock, and it played a part.", `You had ${left} left when it turned on ${turned}.`];
      if (!r.clock.has || !left) return ["You said the clock.", "This game has no clock times, so it can't be checked."];
      return [`Not the clock. You had ${left} left when it turned.`, `It was ${turned}: ${short(m!)}.`];
    case "blunder":
      if (has("blunder") && lostWhat) return [`You did. You lost ${lostWhat} on ${turned}.`, `${vocab.winChance} ${drop}.`];
      if (has("threat") && lostWhat) return [`Close: you lost ${lostWhat} on ${turned},`, "but the attack was already on the board before you moved."];
      if (m && m.winBefore - m.winAfter >= 20) return ["No piece went straight away.", `But one move, ${moveText(m.ply, m.san)}, took you from ${drop}.`];
      return ["No single mistake lost this one.", "It slipped away a little at a time."];
    case "threat":
      if (has("threat")) return [`Yes, you missed their threat on ${turned}.`, `${vocab.winChance} ${drop}.`];
      if (has("blunder") && lostWhat) return [`Not quite: your own move made the threat.`, `You lost ${lostWhat} on ${turned}.`];
      if (m && m.winBefore - m.winAfter >= 20) return ["No piece was hanging.", `${moveText(m.ply, m.san)} took you from ${drop}.`];
      return ["There was no one threat to miss.", "It slipped away a little at a time."];
    case "slip":
      if (has("slip")) return [`Yes, you were at ${r.peak.win}% on ${peakAt}.`, m ? `It turned on ${turned}: ${drop}.` : "Then you lost the lead."];
      return [`You were never clearly winning.`, `Your best was ${r.peak.win}%, on ${peakAt}.`];
    case "tactic":
      return [has("tactic") ? "You missed a tactic." : "No confirmed tactic.", m ? `${vocab.winChance} ${drop}.` : ""];
    case "outplayed":
      if (has("outplayed")) return ["Yes, no single move lost it.", m ? `${vocab.winChance} on ${turned} · ${drop}.` : ""];
      return [`Not really. You were at ${m!.winBefore}% until ${turned}.`, `One move took you to ${m!.winAfter}%.`];
    case "unsure":
    default:
      if (r.clock.lostOnTime && r.clock.finalWin >= 30) return ["The clock decided it.", `You ran out of time with ${r.clock.finalWin}% still on the board.`];
      if (!m || has("outplayed")) return ["No single move decided it.", m ? `${vocab.winChance} on ${turned} · ${drop}.` : ""];
      return [`It was ${turned}:`, `${short(m)}.`];
  }
}

/** What the clock says about the decisive move, or null without clock times. */
export function clockLine(r: DecidedResult) {
  const m = r.decisive;
  if (!m || m.clockLeft == null) return null;
  const spent = m.spent != null ? `, and you spent ${m.spent < 60 ? `${Math.round(m.spent)} s` : clockText(m.spent)} on this move` : "";
  return `You had ${clockText(m.clockLeft)} left${spent}.`;
}

/** A resignation in a game that was not lost yet is worth saying. */
export function resignNote(r: DecidedResult) {
  const end = r.curve.at(-1) ?? 0;
  return r.termination === "resigned" && end >= 35 ? `You resigned with ${end}% on the board: the game wasn't lost yet.` : null;
}

/** ONE rule for over the board, for the headline cause. */
export function rule(r: DecidedResult) {
  const m = r.decisive;
  const main = r.causes.find((c) => c !== "slip") ?? r.causes[0];
  if (main === "clock" && !(r.clock.lostOnTime && r.clock.finalWin >= 30) && m?.threat) return "Even with seconds left, ask one thing before each move: can they take what I'm moving?";
  if (main === "clock") return "Play the first ten moves quickly, and still have half your time at move 20.";
  if (main === "threat") return "Before every move, ask: what does their last move attack?";
  if (main === "blunder" && m?.mateIn != null && !m.threat) return "Before every move, look at every check they could give.";
  if (main === "blunder" && m?.threat?.movedThere) return "Before you let go of a piece, ask: what can take it on that square?";
  if (main === "blunder") return "Before every move, ask: what does this move stop guarding?";
  if (main === "outplayed") return "When nothing is attacked, improve your worst piece before you push pawns.";
  if (r.causes.includes("slip")) return "When you're ahead, look at their checks and captures before every move, and trade pieces.";
  return "Before every move, look at their checks, captures and threats first.";
}

const WORTH: Record<string, number> = { p: 1, n: 3, b: 3, r: 5, q: 9 };

/**
 * Every guess the board supports. A threat you missed that takes a piece on the next move also
 * leaves that piece hanging, so a player who says so is right.
 */
export function answers(r: DecidedResult): readonly Cause[] {
  const m = r.decisive;
  if (!m || !r.causes.includes("threat") || r.causes.includes("blunder") || m.threat?.at !== 0) return r.causes;
  try {
    const board = new Chess(m.fenBefore);
    const took = board.move(m.san).captured;
    const reply = board.moves({ verbose: true }).find(move => move.from === m.threat!.from && move.to === m.threat!.to);
    const cost = reply?.captured && reply.captured !== "p" ? captureExchange(board, reply) / 100 - (took ? WORTH[took]! : 0) : 0;
    return cost >= 2 ? [...r.causes, "blunder"] : r.causes;
  } catch { return r.causes; }
}

const NOUN: Record<Exclude<Guess, "unsure">, string> = {
  tactic: "a missed tactic",
  blunder: `a ${cause.piece.toLowerCase()} or checkmate`,
  threat: "a missed threat",
  slip: "letting a win slip",
  clock: "the clock",
  outplayed: "them playing better",
};

/** Score guesses with an analysed cause and count the most frequent wrong answer. */
export function tally(guesses: Record<string, Guess>, causes: Record<string, readonly Cause[]>): string | null {
  let total = 0;
  let matched = 0;
  const misses = new Map<Exclude<Guess, "unsure">, number>();
  for (const { id } of GUESSES) {
    if (id === "unsure") continue;
    for (const [game, guess] of Object.entries(guesses)) {
      if (guess !== id || !Array.isArray(causes[game]) || !causes[game]!.some(c => c !== "move")) continue;
      total++;
      if (causes[game]!.includes(id)) matched++;
      else misses.set(id, (misses.get(id) ?? 0) + 1);
    }
  }
  if (total < 3) return null;
  const miss = [...misses.entries()].sort((a, b) => b[1] - a[1])[0];
  const score = `Your first guess matched in ${matched} of ${total} losses.`;
  return miss ? `${score} Most common miss was guessing ${NOUN[miss[0]]} (${miss[1]}).` : score;
}
