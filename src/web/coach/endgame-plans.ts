import { Chess, type Color, type Move, type PieceSymbol, type Square } from "chess.js";
import type { Branch, ChoiceDecision, MoveDecision } from "./decision.ts";
import type { DrillStep, Insight } from "./insight.ts";
import { exchange, replies, type Reply } from "./central.ts";
import { ending, isPassed } from "./endings.ts";
import { grade as tableGrade, kqk } from "./conversion.ts";

// Endgame plans for the side that can't simply push: what to check, in which order, and when a
// famous rule (rook on the second rank, push the passed pawn) applies. Engine-free. Every answer is
// a legal move that keeps material in a short count of captures; every condition is read off the
// legal moves of the position. Nothing here claims a plan wins. The engine checks the answer later.

const VALUE: Record<PieceSymbol, number> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const NAME: Record<PieceSymbol, string> = {
  p: "pawn",
  n: "knight",
  b: "bishop",
  r: "rook",
  q: "queen",
  k: "king",
};
const SIDE: Record<Color, string> = { w: "White", b: "Black" };
const other = (c: Color): Color => (c === "w" ? "b" : "w");
const bare = (san: string) => san.replace(/[+#]+$/, "");
const FILES = "abcdefgh";
const fileOf = (s: string) => FILES.indexOf(s[0]!);
const rankOf = (s: string) => +s[1]!;
/** Rank counted from `c`'s side, 1 to 8. */
const rel = (s: string, c: Color) => (c === "w" ? rankOf(s) : 9 - rankOf(s));
const dist = (a: string, b: string) =>
  Math.max(Math.abs(fileOf(a) - fileOf(b)), Math.abs(rankOf(a) - rankOf(b)));
const points = (n: number) => n + (n === 1 ? " point" : " points");
const list = (xs: string[]) =>
  xs.length < 2 ? (xs[0] ?? "") : xs.slice(0, -1).join(", ") + " and " + xs.at(-1);
/** Positions checked per concept per game. Keeps the history scan fast on long endings. */
const BUDGET = 24;
const BRANCHES = 8;

function pieces(b: Chess, c: Color) {
  const out: { square: Square; type: PieceSymbol }[] = [];
  for (const row of b.board())
    for (const p of row) if (p && p.color === c) out.push({ square: p.square, type: p.type });
  return out;
}
function material(b: Chess, c: Color) {
  let sum = 0;
  for (const row of b.board()) for (const p of row) if (p) sum += (p.color === c ? 1 : -1) * VALUE[p.type];
  return sum;
}
/** The same position with the other side to move. Null when either side would be in check. */
function pass(b: Chess) {
  if (b.isCheck()) return null;
  const parts = b.fen().split(" ");
  parts[1] = parts[1] === "w" ? "b" : "w";
  parts[3] = "-";
  try {
    const flipped = new Chess(parts.join(" "));
    return flipped.isCheck() ? null : flipped;
  } catch {
    return null;
  }
}
/** What the opponent could do if the side to move passed: pieces won, mates in one. */
function danger(b: Chess) {
  const p = pass(b);
  if (!p) return null;
  const hits = pieces(b, b.turn())
    .filter((t) => t.type !== "k")
    .map((t) => ({ ...t, gain: exchange(p, t.square) }))
    .filter((t) => t.gain > 0)
    .sort((a, z) => z.gain - a.gain);
  return { hits, mate: p.moves().filter((s) => s.endsWith("#")) };
}
/** After a move, nothing of the mover's can be won and there is no mate in one. */
function holds(after: Chess, mover: Color) {
  if (after.moves().some((s) => s.endsWith("#"))) return false;
  return pieces(after, mover).every((t) => t.type === "k" || exchange(after, t.square) <= 0);
}
/** The side to move can win material at once or mate. Then no quiet plan is the lesson. */
function opportunity(b: Chess) {
  for (const m of b.moves({ verbose: true })) {
    if (m.san.endsWith("#")) return true;
    if (!m.captured) continue;
    const after = new Chess(m.after);
    if (VALUE[m.captured] - exchange(after, m.to as Square) > 0) return true;
  }
  return false;
}
const describe = (b: Chess, sq: Square) => NAME[b.get(sq)!.type] + " on " + sq;
/** An enemy pawn two steps or less from promotion makes every quiet plan a race. Skip those. */
const racing = (b: Chess, c: Color) => pieces(b, c).some((p) => p.type === "p" && rel(p.square, c) >= 6);

/** Notes and playable refutations for the moves that lose material in the count. */
function refutations(all: Reply[], them: string) {
  const notes: Record<string, string> = {};
  const branches: Record<string, Branch> = {};
  for (const r of all) {
    if (r.sound || !r.punish) continue;
    const k = bare(r.move.san);
    const p = r.punish;
    if (p.mate.length) {
      notes[k] = r.move.san + " allows mate in one. Check every forcing reply first.";
      if (Object.keys(branches).length < BRANCHES) branches[k] = refute(r, them);
      continue;
    }
    const first = p.firsts[0]!;
    notes[k] =
      (p.firsts.some((f) => bare(f.san) === k) ? "That move" : r.move.san) +
      " leaves your " + NAME[first.captured!] + " on " + first.to + " to be won. Try again.";
    if (Object.keys(branches).length < BRANCHES)
      branches[k] = refute(r, them);
  }
  return { notes, branches };
}
function refute(r: Reply, them: string): Branch {
  const p = r.punish!;
  if (p.mate.length)
    return {
      label: "Play " + them + "’s reply",
      setup: r.move.san,
      ask: "Play as " + them + ". Finish the game.",
      answers: p.mate,
      explain: "That is checkmate. A quiet ending still has forcing moves.",
    };
  return {
    label: "Play " + them + "’s reply",
    setup: r.move.san,
    ask: "Play as " + them + ". What can you win now?",
    answers: p.firsts.map((m) => m.san),
    explain: them + " comes out " + points(p.gain) + " ahead in this count of captures. This counts captures only.",
  };
}

function recorded(moves: Move[], ply: number, color: Color, first: string, extra = 2) {
  const out: Insight["steps"] = [];
  for (let i = ply; i < moves.length && i <= ply + extra; i++) {
    const m = moves[i]!;
    const mine = m.color === color;
    out.push({
      san: m.san,
      text:
        "In the game: " +
        (i === ply ? first : mine ? "you continued " + m.san + "." : SIDE[m.color] + " answered " + m.san + "."),
      marks: [(mine ? "" : "!") + m.from + m.to],
    });
  }
  return out;
}
const gameNote = (played: Move, san: string) =>
  bare(played.san) === bare(san) ? " You played it in the game." : " In the game you played " + played.san + ".";

// 1. "Do I just keep reacting?" Check their threat first. With none, and no pawn that can move
// safely, the free move goes to the king.

function nearestPawn(b: Chess, from: string, c: Color) {
  const ps = pieces(b, c).filter((p) => p.type === "p");
  return ps.sort((a, z) => dist(from, a.square) - dist(from, z.square))[0]?.square;
}

export function checklist(moves: Move[], color: Color): Insight | null {
  const them = other(color);
  let best: { insight: Insight; score: number } | null = null;
  let budget = BUDGET;
  for (const [ply, m] of moves.entries()) {
    if (m.color !== color || !ending(m.before)) continue;
    if (budget-- <= 0) break;
    const b = new Chess(m.before);
    if (b.inCheck() || racing(b, them) || opportunity(b)) continue;
    if (!pieces(b, color).some((p) => p.type === "p")) continue;
    const d = danger(b);
    // A material-only filter may reject the one sacrifice that avoids forced mate.
    if (!d || d.mate.length) continue;
    const all = replies(b);
    // A promotion is its own lesson, and a passed pawn that can move belongs to the push-or-prepare one.
    if (all.some((r) => r.move.promotion)) continue;
    if (all.some((r) => r.move.piece === "p" && !r.move.captured && isPassed(b, r.move.from as Square, color)))
      continue;
    const pushes = all.filter((r) => r.move.piece === "p" && !r.move.captured);
    // The question is for positions where no pawn can step forward and survive the count.
    if (pushes.some((r) => r.sound)) continue;
    const threatened = d.hits.length > 0 || d.mate.length > 0;
    const king = pieces(b, color).find((p) => p.type === "k")!.square;
    const targetSide = pieces(b, them).some((p) => p.type === "p") ? them : color;
    const target = nearestPawn(b, king, targetSide);
    if (!target) continue;
    const active = threatened ? [] : all.filter((r) => r.sound && rookTarget(r.move));
    const answers = threatened
      ? all.filter((r) => r.sound)
      : active.length ? active : all.filter((r) => r.sound && r.move.piece === "k" && dist(r.move.to, target) < dist(king, target));
    if (!answers.length || answers.length === all.length) continue;
    const played = all.find((r) => r.move.san === m.san)!;
    const ok = answers.some((r) => r.move.san === m.san);
    const outcome: Insight["outcome"] = ok ? "found" : !played.sound ? "missed" : "example";
    // The improving case is the one the question is about; misses teach most.
    const score = { missed: 4, example: 2, found: 1 }[outcome] + (threatened ? 0 : 2);
    if (best && best.score >= score) continue;
    best = { insight: checklistInsight(moves, ply, color, b, all, d, answers, pushes, target, outcome), score };
    if (score >= 6) break;
  }
  return best?.insight ?? null;
}

// Ask about a concrete new attack, without assuming the opponent will allow the capture.
function rookTarget(move: Move) {
  if (move.piece !== "r") return;
  const before = new Chess(move.before);
  const after = new Chess(move.after);
  const again = pass(after);
  if (!again) return;
  return pieces(after, other(move.color)).find(({ square, type }) =>
    type === "p" && !before.attackers(square, move.color).includes(move.from as Square) &&
    again.moves({verbose: true, square: move.to as Square}).some((m) => m.to === square) &&
    exchange(again, square) > 0)?.square;
}

function checklistInsight(
  moves: Move[],
  ply: number,
  color: Color,
  b: Chess,
  all: Reply[],
  d: NonNullable<ReturnType<typeof danger>>,
  answers: Reply[],
  pushes: Reply[],
  target: Square,
  outcome: Insight["outcome"],
): Insight {
  const them = other(color);
  const m = moves[ply]!;
  const threatened = d.hits.length > 0 || d.mate.length > 0;
  const king = pieces(b, color).find((p) => p.type === "k")!.square;
  const active = !threatened && answers[0]!.move.piece === "r";
  const hit = d.hits[0];
  const threatText = d.mate.length
    ? SIDE[them] + " has a mate in one"
    : hit
      ? "your " + NAME[hit.type] + " on " + hit.square + " can be won for " + points(hit.gain)
      : "";
  const losing = pushes.find((r) => r.punish);
  const pushReason = pushes.length
    ? "Every pawn push here loses material to a capture."
    : "Every one of your pawns is blocked. None can move.";
  const choice: ChoiceDecision = {
    kind: "choice",
    question: "Before you move: what does this position ask for?",
    cue: "Pretend you pass. What could they take? Then check each pawn push. Only then pick a quiet move.",
    options: [
      {
        label: "Prevent a material loss or mate",
        correct: threatened,
        reason: threatened
          ? "Yes. If you pass, " + threatText + ". Answer that first."
          : "If you passed, no capture would win them material, and they have no mate in one.",
      },
      {
        label: "Push a pawn anyway to make something happen",
        correct: false,
        reason: pushReason,
      },
      {
        label: active ? "No immediate loss: attack a pawn with the rook" : "No immediate loss: bring the king closer to the pawns",
        correct: !threatened,
        reason: threatened
          ? "Not yet. " + threatText[0]!.toUpperCase() + threatText.slice(1) + ". A king walk can wait one move."
          : active ? "A rook can make them defend a pawn. Check for an active rook move before walking the king." : "No immediate loss, and no pawn can advance safely. That free move goes to the king.",
      },
    ],
    ...(losing ? { branches: { "1": refute(losing, SIDE[them]) } } : {}),
  };
  const { notes, branches } = refutations(all, SIDE[them]);
  const ownKey = (r: Reply) => bare(r.move.san);
  const explain: DrillStep["explain"] = {};
  for (const r of answers) {
    const mv = r.move;
    const text = threatened
      ? hit && mv.from === hit.square
        ? mv.san + " moves your " + NAME[hit.type] + " away from the attack."
        : d.mate.length && !hit
          ? mv.san + " stops the mate in one, and no capture wins them anything next."
          : mv.san + " answers it. No capture wins them anything next."
      : active ? mv.san + " attacks the pawn on " + rookTarget(mv) + ". They can respond, so count this as pressure, not a pawn won."
      : mv.san +
        " brings the king to " +
        mv.to +
        ", " +
        dist(mv.to, target) +
        (dist(mv.to, target) === 1 ? " step" : " steps") +
        (b.get(target)!.color === color ? " from your pawn on " : " from their pawn on ") +
        target +
        ". No capture wins them anything next.";
    explain[ownKey(r)] = {
      text: text + gameNote(m, mv.san),
      marks: [mv.from + mv.to, ...(threatened ? [] : active ? [mv.to + rookTarget(mv)!] : [target])],
    };
  }
  if (!threatened)
    for (const r of all)
      if (r.sound && !answers.includes(r))
        notes[ownKey(r)] ??=
          active ? "That is safe. For this exercise, find a new rook attack on a pawn." : r.move.piece === "k"
            ? r.move.san + " keeps material but doesn’t bring the king closer to " + target + ". Try again."
            : r.move.san + " keeps material, but the king still stands on " + king + ". Find a king step toward the pawns.";
  const play: DrillStep = {
    setup: [],
    source: "game",
    title: threatened ? "Answer the threat" : "Use the free move",
    verifyReply: true,
    decision: threatened
      ? {
          kind: "move",
          question: "Keep everything safe: answer the threat.",
          cue: hit
            ? "Your " + NAME[hit.type] + " on " + hit.square + " is the problem. Move it, guard it, or block."
            : "They have a mate in one. Find the move that stops it.",
          miss: "That still leaves something to be won. Try again.",
          answers: answers.map((r) => r.move.san),
          replies: notes,
          branches,
        }
      : {
          kind: "move",
          question: active ? "Create a new rook attack on a loose pawn." : "Walk your king toward the pawns without losing material.",
          cue: active ? "Look along open files and ranks for a pawn without a guard." : "The pawn on " + target + " is closest. Which king steps shorten the walk and stay safe?",
          answers: answers.map((r) => r.move.san),
          replies: notes,
          branches,
        },
    explain,
  };
  const shown = answers.find((r) => r.move.san === m.san) ?? answers[0]!;
  const drill: DrillStep = {
    setup: [],
    source: "game",
    title: "Your game · " + SIDE[color] + " to move",
    decision: choice,
    explain: {
      "0": { text: choice.options[0]!.reason, marks: hit ? ["!" + hit.square] : [] },
      "2": { text: choice.options[2]!.reason, marks: active ? [] : [king, target] },
    },
    next: { [threatened ? "0" : "2"]: play },
  };
  return {
    concept: "endgame-checklist",
    ply,
    fen: m.before,
    title: threatened ? "React first, then improve" : active ? "Give the rook a target" : "No threat? Improve the king",
    question: threatened
      ? "Which square can a piece go to so nothing is left to be won?"
      : active ? "Where can your rook attack a loose pawn?" : "Where can your king step toward the pawns without losing material?",
    answers: [...new Set(answers.map((r) => r.move.to as Square))],
    hint: choice.cue,
    why: threatened
      ? "If you passed here, " + threatText + ". Check whether they can win material or mate. " +
        list(answers.slice(0, 3).map((r) => r.move.san)) + (answers.length > 3 ? " and others" : "") +
        (answers.length === 1 ? " keeps" : " keep") + " your material safe for now."
      : active ? "When pawns are blocked, look for a rook attack that makes them defend. Compare it with a king step." : "No immediate loss or mate threatened, and no pawn could advance safely. Bring your king closer so it can help your pawns. " +
        "It does not by itself win the game.",
    habit:
      "Each move in an ending: what do they threaten? Can a pawn advance safely? If neither, improve your worst piece, usually the king.",
    steps:
      outcome === "found"
        ? recorded(moves, ply, color, m.san + " was one of the safe answers.")
        : [{ san: shown.move.san, text: "Possible: " + explain[ownKey(shown)]!.text, marks: [shown.move.from + shown.move.to] }],
    outcome,
    drill,
  };
}

// 2. "Is a rook on the second rank always better?" Only when it does a job there: a loose pawn to
// win, or their king to keep on the back rank. Not when the rook is needed against a passed pawn.

interface SeventhCheck {
  move: Move;
  targets: { square: Square; gain: number }[];
  cut: { king: Square; before: number } | null;
  job: { pawn: Square; push: Move; covered: Square } | null;
  /** Enemy pawns on the rank the rook would hit but not win. */
  guarded: Square[];
  /** Enemy pawns on the rank behind something, out of the rook's line. */
  hidden: Square[];
  /** Their king is on the back rank and already has no step off it. */
  stuck: boolean;
}

function kingSteps(b: Chess, onRank: string) {
  return b.moves({ verbose: true }).filter((x) => x.piece === "k" && x.to[1] === onRank).length;
}

function seventhCheck(b: Chess, move: Move, color: Color): SeventhCheck | null {
  const them = other(color);
  const r7 = color === "w" ? "7" : "2";
  const r8 = color === "w" ? "8" : "1";
  const after = new Chess(move.after);
  if (after.isCheck()) return null;
  const again = pass(after);
  if (!again) return null;
  const onRank = pieces(after, them).filter((p) => p.type !== "k" && p.square[1] === r7);
  const seen = onRank
    .filter((p) => again.attackers(p.square, color).includes(move.to as Square))
    .map((p) => ({ square: p.square, gain: exchange(again, p.square) }));
  const targets = seen.filter((t) => t.gain > 0);
  const guarded = seen.filter((t) => t.gain <= 0).map((t) => t.square);
  const hidden = onRank.map((p) => p.square).filter((s) => !seen.some((t) => t.square === s));
  const theirKing = pieces(b, them).find((p) => p.type === "k")!.square;
  let cut: SeventhCheck["cut"] = null;
  let stuck = false;
  if (theirKing[1] === r8) {
    const now = pass(b);
    const before = now ? kingSteps(now, r7) : 0;
    stuck = before === 0;
    if (before > 0 && kingSteps(after, r7) === 0) cut = { king: theirKing, before };
  }
  // The rook's job at home: covering a square on the path of their passed pawn. It is lost when the
  // rook no longer covers any of those squares and the pawn can then step forward without being won.
  let job: SeventhCheck["job"] = null;
  for (const p of pieces(b, them)) {
    if (p.type !== "p" || !isPassed(b, p.square, them)) continue;
    const path = ahead(p.square, them);
    const covered = path.filter((x) => b.attackers(x, color).includes(move.from as Square));
    if (!covered.length || path.some((x) => after.isAttacked(x, color))) continue;
    const push = after
      .moves({ verbose: true })
      .find((x) => x.from === p.square && x.to[0] === p.square[0] && !x.captured);
    if (!push || exchange(new Chess(push.after), push.to as Square) > 0) continue;
    job = { pawn: p.square, push, covered: covered[0]! };
    break;
  }
  return { move, targets, cut, job, guarded, hidden, stuck };
}
/** Squares in front of a pawn up to its promotion square. */
function ahead(pawn: Square, c: Color) {
  const out: Square[] = [];
  const step = c === "w" ? 1 : -1;
  for (let r = rankOf(pawn) + step; r >= 1 && r <= 8; r += step) out.push((pawn[0]! + r) as Square);
  return out;
}
const useful = (c: SeventhCheck) => c.targets.length > 0 || !!c.cut;

export function seventhRank(moves: Move[], color: Color): Insight | null {
  const them = other(color);
  const r7 = color === "w" ? "7" : "2";
  let best: { insight: Insight; score: number } | null = null;
  let budget = BUDGET;
  for (const [ply, m] of moves.entries()) {
    if (m.color !== color || !ending(m.before)) continue;
    // Cheap filter before any counting: a rook can reach the rank from elsewhere.
    const b = new Chess(m.before);
    if (b.inCheck()) continue;
    // Pawn captures on the rank are the job itself; taking a piece there is a trade, not this question.
    const reach = b
      .moves({ verbose: true })
      .filter((x) => x.piece === "r" && x.to[1] === r7 && x.from[1] !== r7 && (!x.captured || x.captured === "p"));
    if (!reach.length || !pieces(b, them).some((p) => p.type === "p")) continue;
    if (budget-- <= 0) break;
    const d = danger(b);
    if (!d || d.hits.length || d.mate.length || racing(b, them) || opportunity(b)) continue;
    const all = replies(b);
    const sound = new Set(all.filter((r) => r.sound).map((r) => r.move.san));
    const checks = reach
      .filter((x) => sound.has(x.san))
      .map((x) => seventhCheck(b, x, color))
      .filter((c): c is SeventhCheck => !!c && !((useful(c)) && c.job));
    if (!checks.length) continue;
    // A passed pawn of theirs that no rook watches makes every rook move a race. Skip.
    const theirPassers = pieces(b, them).filter((p) => p.type === "p" && isPassed(b, p.square, them));
    if (theirPassers.length && !checks.some((c) => c.job || (useful(c) &&
      theirPassers.every((p) => ahead(p.square, them).some((sq) => new Chess(c.move.after).isAttacked(sq, color)))))) continue;
    const played = checks.find((c) => c.move.san === m.san);
    const main = played ?? checks.find((c) => c.job) ?? checks.find(useful) ?? checks[0]!;
    const outcome: Insight["outcome"] = played
      ? main.job
        ? "missed"
        : useful(main)
          ? "found"
          : "example"
      : "example";
    const score = { missed: 4, found: 3, example: 1 }[outcome] + (main.job || !useful(main) ? 1 : 0);
    if (best && best.score >= score) continue;
    best = { insight: seventhInsight(moves, ply, color, b, all, checks, main, outcome), score };
    if (score >= 5) break;
  }
  return best?.insight ?? null;
}

function seventhInsight(
  moves: Move[],
  ply: number,
  color: Color,
  b: Chess,
  all: Reply[],
  checks: SeventhCheck[],
  c: SeventhCheck,
  outcome: Insight["outcome"],
): Insight {
  const them = SIDE[other(color)];
  const m = moves[ply]!;
  const to = c.move.to;
  const theirRank = "their second rank";
  const good = useful(c);
  const theirKing = pieces(b, other(color)).find((p) => p.type === "k")!.square;
  const targetNames = (x: SeventhCheck) => list(x.targets.map((t) => NAME[b.get(t.square)!.type] + " on " + t.square));
  const targetText = c.targets.length
    ? "From " + to + " the rook attacks the " + targetNames(c) + ". They have a turn to respond before you take."
    : c.guarded.length
      ? "The target is guarded. Taking on " + list(c.guarded) + " wins nothing: they take back."
      : c.hidden.length
        ? "The rook cannot see " + list(c.hidden) + " through the pieces in between."
        : "There is no target on that rank.";
  const cutText = c.cut
    ? "Their king on " + c.cut.king + " can step off the back rank to " + c.cut.before +
      (c.cut.before === 1 ? " square" : " squares") + " now, and to none after " + c.move.san + "."
    : theirKing[1] === (color === "w" ? "8" : "1")
      ? c.stuck
        ? "Their king on " + theirKing + " can’t step off the back rank anyway."
        : "Their king on " + theirKing + " can still step off the back rank after " + c.move.san + "."
      : "Their king on " + theirKing + " is already off the back rank, so there is nothing to shut in.";
  const jobText = c.job
    ? "Your rook on " + c.move.from + " covers " + c.job.covered + ", on the path of their passed pawn on " +
      c.job.pawn + ". From " + to + " it covers none of that path, and the pawn can step forward without being won."
    : "No passed pawn of theirs depends on that rook staying where it is.";
  const choice: ChoiceDecision = {
    kind: "choice",
    question: "Your rook can go to " + to + ", on " + theirRank + ". Is it worth it here?",
    cue: "A rook there needs a job: a loose piece to attack, or a king to keep on the back rank. Check what it leaves behind.",
    options: [
      { label: "Yes: a loose pawn or piece to attack", correct: c.targets.length > 0, reason: targetText },
      { label: "Yes: it shuts their king in", correct: !!c.cut, reason: cutText },
      { label: "No: it’s needed against their passer", correct: !!c.job, reason: jobText },
      {
        label: "No: nothing to attack or shut in",
        correct: !good,
        reason: good ? (c.targets.length ? targetText : cutText) : targetText + " " + cutText,
      },
    ],
  };
  if (c.job) {
    const br: Branch = {
      label: "Play " + them + "’s reply",
      setup: c.move.san,
      ask: "Play as " + them + ". The rook has left. Move your passed pawn.",
      answers: [c.job.push.san],
      explain:
        "The pawn steps forward and nothing of theirs covers its path any more. How will you stop it now?",
      marks: c.job.push.from + c.job.push.to + " " + c.job.covered,
    };
    choice.branches = { "0": br, "1": br };
  }
  const { notes, branches } = refutations(all, them);
  const goodMoves = checks.filter((x) => useful(x) && !x.job);
  const explain: DrillStep["explain"] = {};
  for (const x of goodMoves) {
    const reasons = [
      ...(x.targets.length ? ["hits the loose " + targetNames(x)] : []),
      ...(x.cut ? ["keeps the king on " + x.cut.king + " off the next rank"] : []),
    ];
    explain[bare(x.move.san)] = {
      text: x.move.san + " " + list(reasons) + ". No capture wins them anything back." + gameNote(m, x.move.san),
      marks: [x.move.from + x.move.to, ...x.targets.map((t) => "!" + t.square)],
    };
  }
  for (const r of all)
    if (r.sound && !goodMoves.some((x) => x.move.san === r.move.san))
      notes[bare(r.move.san)] ??=
        r.move.piece === "r" && r.move.to[1] === to[1]
          ? r.move.san + " reaches the rank, but there it has no loose target and no king to shut in. Try another square."
          : r.move.san + " keeps material, but the question is about the rook on " + theirRank + ".";
  const goStep: DrillStep | null = goodMoves.length
    ? {
        setup: [],
        source: "game",
        title: "Give the rook a job",
        verifyReply: true,
        decision: {
          kind: "move",
          question: "Put a rook on " + theirRank + " where it has a job.",
          cue: "Look for a piece of theirs on that rank with no guard, or their king stuck behind it.",
          answers: goodMoves.map((x) => x.move.san),
          replies: notes,
          branches,
        },
        explain,
      }
    : null;
  // Draw what the answer means: the useful rook move, or the job at home with the rejected move in red.
  const marks = good
    ? [c.move.from + to, ...c.targets.map((t) => "!" + t.square)]
    : c.job
      ? [c.move.from + c.job.covered, "!" + c.job.pawn + c.job.push.to]
      : ["!" + c.move.from + to, ...c.guarded.map((x) => "!" + x)];
  const drill: DrillStep = {
    setup: [],
    source: "game",
    title: "Your game · " + SIDE[color] + " to move",
    decision: choice,
    explain: Object.fromEntries(
      choice.options.flatMap((o, i) => (o.correct ? [[String(i), { text: o.reason, marks }]] : [])),
    ),
    ...(goStep ? { next: Object.fromEntries(choice.options.flatMap((o, i) => (o.correct && i < 2 ? [[String(i), goStep]] : []))) } : {}),
  };
  const steps: Insight["steps"] =
    c.move.san === m.san
      ? recorded(moves, ply, color, m.san + " put the rook on " + theirRank + ".")
      : c.job
        ? [
            { san: c.move.san, text: "Possible: " + c.move.san + " leaves the file.", marks: [c.move.from + to] },
            {
              san: c.job.push.san,
              text: "Possible: " + them + " answers " + c.job.push.san + ". The passed pawn is free.",
              marks: ["!" + c.job.push.from + c.job.push.to],
            },
          ]
        : good
          ? [{ san: c.move.san, text: "Possible: " + explain[bare(c.move.san)]!.text, marks }]
          : recorded(moves, ply, color, "you played " + m.san + ".", 0);
  return {
    concept: "seventh-rank",
    ply,
    fen: m.before,
    title: good ? "A rook with a job on their second rank" : c.job ? "The rook was needed at home" : "Not every rank is a job",
    question: "Where can your rook go on " + theirRank + " and have a job there?",
    answers: goodMoves.length ? [...new Set(goodMoves.map((x) => x.move.to as Square))] : [to as Square],
    hint: choice.cue,
    why:
      (good
        ? targetText + (c.cut ? " " + cutText : "")
        : c.job
          ? jobText
          : "The rook can reach " + to + ", but " + targetText.charAt(0).toLowerCase() + targetText.slice(1) + " " + cutText) +
      " A rook on the second rank is strong because of what it attacks, not because of the rank.",
    habit: "Before a rook goes to the second rank, name its job there and the job it leaves behind.",
    steps,
    outcome,
    drill,
  };
}

// 3. Converting a passed pawn: push when the next square survives the count, otherwise add a guard
// first. Waiting for their move is never the plan when nothing is attacked.

function pushOf(b: Chess, pawn: Square) {
  return b
    .moves({ verbose: true })
    .find((x) => x.from === pawn && x.piece === "p" && !x.captured && Math.abs(rankOf(x.to) - rankOf(pawn)) === 1);
}

/** What a preparing move does for the square in front of the pawn, read from attackers. */
function prepares(b: Chess, mv: Move, sq: Square, color: Color, pushedFen: string) {
  const after = new Chess(mv.after);
  const pushed = new Chess(pushedFen);
  const theirs = (x: Chess) => x.attackers(sq, other(color)).length;
  if (mv.captured && theirs(after) < theirs(b)) return mv.san + " removes a piece that covered " + sq + ".";
  if (pushed.attackers(sq, color).includes(mv.to as Square))
    return after.attackers(sq, color).includes(mv.to as Square)
      ? mv.san + " adds a guard to " + sq + "."
      : mv.san + " puts a piece behind the pawn. It guards " + sq + " once the pawn steps there.";
  if (theirs(after) < theirs(b)) return mv.san + " blocks a line onto " + sq + ".";
  return mv.san + " makes the push safe in the count.";
}

export function passerTiming(moves: Move[], color: Color): Insight | null {
  const them = other(color);
  let best: { insight: Insight; score: number } | null = null;
  let budget = BUDGET;
  for (const [ply, m] of moves.entries()) {
    if (m.color !== color || !ending(m.before)) continue;
    const b = new Chess(m.before);
    if (b.inCheck() || racing(b, them)) continue;
    const passers = pieces(b, color)
      .filter((p) => p.type === "p" && isPassed(b, p.square, color))
      .map((p) => ({ pawn: p.square, push: pushOf(b, p.square) }))
      .filter((p): p is { pawn: Square; push: Move } => !!p.push && !p.push.promotion)
      .sort((a, z) => rel(z.pawn, color) - rel(a.pawn, color));
    if (!passers.length) continue;
    if (budget-- <= 0) break;
    const d = danger(b);
    if (!d || d.hits.length || d.mate.length || opportunity(b)) continue;
    const all = replies(b);
    const byKey = new Map(all.map((r) => [r.move.san, r]));
    // Talk about the pawn that moved in the game when that push was safe, so the
    // question and the game move are about the same pawn.
    const { pawn, push: firstPush } =
      passers.find((p) => p.pawn === m.from && !m.captured && byKey.get(m.san)?.sound) ?? passers[0]!;
    // A starting pawn can cross a defended square and land safely beyond it.
    const push = all.find((r) => r.sound && r.move.from === pawn && !r.move.captured)?.move ?? firstPush;
    const safe = byKey.get(push.san)!.sound;
    let answers: { reply: Reply; next?: string; pushed?: string }[];
    const passerSquares = new Set(passers.map((p) => p.pawn));
    if (safe)
      answers = all
        .filter((r) => r.sound && r.move.piece === "p" && !r.move.captured && passerSquares.has(r.move.from as Square))
        // The plan just named this pawn and destination. Show that push first,
        // while still accepting other safe passed-pawn advances.
        .sort((a, b) => Number(b.move.san === push.san) - Number(a.move.san === push.san))
        .map((reply) => ({ reply }));
    else
      answers = all.flatMap((reply) => {
        if (!reply.sound || reply.move.from === pawn) return [];
        const after = pass(new Chess(reply.move.after));
        const again = after && pushOf(after, pawn);
        if (!again) return [];
        const pushed = new Chess(again.after);
        return holds(pushed, color) ? [{ reply, next: again.san, pushed: pushed.fen() }] : [];
      });
    if (!answers.length || answers.length === all.length) continue;
    const ok = answers.some((a) => a.reply.move.san === m.san);
    const outcome: Insight["outcome"] = ok
      ? "found"
      : m.from === pawn && !byKey.get(m.san)!.sound
        ? "missed"
        : "example";
    const score = { missed: 4, found: 2, example: 1 }[outcome] + (safe ? 0 : 1);
    if (best && best.score >= score) continue;
    best = { insight: timingInsight(moves, ply, color, b, all, pawn, push, safe, answers, outcome), score };
    if (score >= 5) break;
  }
  return best?.insight ?? null;
}

function timingInsight(
  moves: Move[],
  ply: number,
  color: Color,
  b: Chess,
  all: Reply[],
  pawn: Square,
  push: Move,
  safe: boolean,
  answers: { reply: Reply; next?: string; pushed?: string }[],
  outcome: Insight["outcome"],
): Insight {
  const them = SIDE[other(color)];
  const m = moves[ply]!;
  const sq = push.to as Square;
  // Count after the push: the pawn itself may have blocked a line onto the square.
  const pushed = new Chess(push.after);
  const ours = pushed.attackers(sq, color);
  const theirs = pushed.attackers(sq, other(color));
  const pushReply0 = all.find((r) => r.move.san === push.san)!;
  const lost = pushReply0.punish?.firsts[0];
  const cover =
    "On " + sq + " the pawn would be attacked by " +
    (theirs.length ? "their " + list(theirs.map((x) => describe(pushed, x))) : "none of their pieces") +
    " and guarded by " +
    (ours.length ? "your " + list(ours.map((x) => describe(pushed, x))) : "none of yours") + "." +
    (!safe && lost && lost.to !== sq
      ? " The push also leaves your " + NAME[lost.captured!] + " on " + lost.to + " to be won."
      : "");
  const pushReply = pushReply0;
  const choice: ChoiceDecision = {
    kind: "choice",
    question: "Your passed pawn on " + pawn + " wants to go to " + sq + ". Can they win it there next move?",
    cue: "Count who can take on " + sq + ". Then count who can take back.",
    options: [
      {
        label: "Push now: they can’t win it on " + sq + " next move",
        correct: safe,
        reason: safe
          ? cover + " After " + push.san + " no capture wins them anything next move."
          : cover + " After the push they can win material.",
      },
      {
        label: "Prepare: " + sq + " needs another guard first",
        correct: !safe,
        reason: safe
          ? cover + " It needs no more help to go there."
          : cover + " Add a guard first, then push.",
      },
      {
        label: "Wait and see what they do",
        correct: false,
        reason:
          "They have no threat you must stop. Use the time to help the pawn.",
      },
    ],
    ...(!safe && pushReply.punish ? { branches: { "0": refute(pushReply, them) } } : {}),
  };
  const { notes, branches } = refutations(all, them);
  const explain: DrillStep["explain"] = {};
  for (const a of answers) {
    const mv = a.reply.move;
    explain[bare(mv.san)] = {
      text:
        (safe
          ? mv.san + " advances the pawn from " + mv.from + ". No capture wins them anything next move."
          : prepares(b, mv, sq, color, a.pushed!) + " If they do nothing about it, " + a.next + " is safe next.") +
        gameNote(m, mv.san),
      marks: safe ? [mv.from + mv.to] : [mv.from + mv.to, sq],
    };
  }
  for (const r of all)
    if (r.sound && !answers.some((a) => a.reply === r))
      notes[bare(r.move.san)] ??= safe
        ? r.move.san + " keeps material, but a passed pawn could move now. Try again."
        : r.move.san + " keeps material, but " + sq + " would still not be safe for the pawn. Try again.";
  const play: DrillStep = {
    setup: [],
    source: "game",
    title: safe ? "Push it" : "Prepare the push",
    verifyReply: true,
    decision: {
      kind: "move",
      question: safe ? "Push a passed pawn to a square where they can’t win it." : "Add a guard so the pawn can reach " + sq + " next.",
      cue: safe
        ? "Which passed pawn can step forward and still not be won?"
        : "Bring the king or a rook so " + sq + " has more of your guards than their attackers.",
      answers: answers.map((a) => a.reply.move.san),
      replies: notes,
      branches,
    },
    explain,
  };
  const key = safe ? "0" : "1";
  const shown = answers.find((a) => a.reply.move.san === m.san) ?? answers[0]!;
  return {
    concept: "passer-timing",
    ply,
    fen: m.before,
    title: safe ? "The pawn can go" : "Prepare, then push",
    question: safe
      ? "Where can your passed pawn go without being won next move?"
      : "Where can a piece go to guard " + sq + " before the push?",
    answers: [...new Set(answers.map((a) => a.reply.move.to as Square))],
    hint: choice.cue,
    why:
      cover +
      (safe
        ? " So the pawn can go there now."
        : " Pushing now loses material. Guard " + sq + " first, then push.") +
      " This looks one move ahead. After each push, check again.",
    habit: "Before you push a passed pawn, count who can take it on the next square. If they win it, add a guard first.",
    steps:
      outcome === "found"
        ? recorded(moves, ply, color, m.san + (safe ? " pushed while it was safe." : " prepared the push."))
        : [{ san: shown.reply.move.san, text: "Possible: " + explain[bare(shown.reply.move.san)]!.text, marks: [shown.reply.move.from + shown.reply.move.to, sq] }],
    outcome,
    drill: {
      setup: [],
      source: "game",
      title: "Your game · " + SIDE[color] + " to move",
      decision: choice,
      explain: { [key]: { text: choice.options[+key]!.reason, marks: [pawn + sq, ...theirs.map((s) => "!" + s + sq)] } },
      next: { [key]: play },
    },
  };
}

// 4. Converting a big lead: the game move left them no legal move and no check. Stalemate.

/** For king and queen against king: how fast the move mates, from the exact table. */
function speed(g: ReturnType<typeof tableGrade>[number] | undefined) {
  if (!g || g.mateIn === null) return "";
  return g.slower === 0
    ? " With best defense it is mate in " + g.mateIn + ", the fastest."
    : " It still wins, but slower: mate in " + g.mateIn + " with best defense, " + g.slower + (g.slower === 1 ? " move" : " moves") + " more than the fastest.";
}

export function stalemateCheck(moves: Move[], color: Color): Insight | null {
  const ply = moves.length - 1;
  const m = moves[ply];
  if (!m || m.color !== color || !new Chess(m.after).isStalemate()) return null;
  const b = new Chess(m.before);
  // A stalemate is a good result for the side behind. Only teach it when you were ahead.
  if (material(b, color) < 3) return null;
  const them = SIDE[other(color)];
  const all = replies(b);
  const keeps = (r: Reply) => r.move.san.endsWith("#") || !new Chess(r.move.after).isDraw();
  const keepers = all.filter((r) => (r.sound || r.move.san.endsWith("#")) && keeps(r));
  const mates = keepers.filter((r) => r.move.san.endsWith("#"));
  // With mate on the board, only mate finishes the game. Any other move only postpones it.
  const answers = mates.length ? mates : keepers;
  if (!answers.length) return null;
  // King and queen against king: the exact distance to mate, so a slow move is named as slow.
  const table = kqk(m.before) ? new Map(tableGrade(m.before).map((g) => [bare(g.move.san), g])) : null;
  const notes: Record<string, string> = {};
  for (const r of all)
    if (mates.length && keepers.includes(r) && !mates.includes(r))
      notes[bare(r.move.san)] =
        r.move.san + " keeps the win, but there is checkmate on the board now. Look at every check.";
    else if (!keeps(r) && !new Chess(r.move.after).isStalemate())
      notes[bare(r.move.san)] = r.move.san + " allows a draw. Try a different move.";
    else if (!keeps(r))
      notes[bare(r.move.san)] =
        r.move.san + " leaves " + them + " with no legal move while not in check. That is stalemate, a draw.";
    else if (!r.sound && !r.move.san.endsWith("#"))
      notes[bare(r.move.san)] = r.move.san + " keeps the game going but gives material back. Try again.";
  const explain: DrillStep["explain"] = {};
  for (const r of answers) {
    const after = new Chess(r.move.after);
    const free = after.moves({ verbose: true });
    explain[bare(r.move.san)] = {
      text: r.move.san.endsWith("#")
        ? r.move.san + " is checkmate. The king is attacked and has nowhere to go."
        : "After " + r.move.san + " " + them + " still has " + free.length + (free.length === 1 ? " legal move" : " legal moves") +
          ", so the game goes on and you keep your extra material." + speed(table?.get(bare(r.move.san))),
      marks: [r.move.from + r.move.to, ...[...new Set(free.filter((x) => x.piece === "k").map((x) => x.to))]],
    };
  }
  // With no mate, show the answer that leaves them the most room: the point is their legal moves.
  const room = (r: Reply) => new Chess(r.move.after).moves().length;
  // King and queen against king: the example is the fastest win, not merely the roomiest move.
  const slow = (r: Reply) => table?.get(bare(r.move.san))?.slower ?? 0;
  const shown = mates[0] ?? answers.slice().sort((a, z) => slow(a) - slow(z) || room(z) - room(a))[0]!;
  return {
    concept: "stalemate-check",
    ply,
    fen: m.before,
    title: "Leave the king a move",
    question: mates.length
      ? "Where can a piece go to give checkmate?"
      : "Where can a piece go so they still have a legal move, or are checkmated?",
    answers: [...new Set(answers.map((r) => r.move.to as Square))],
    hint: "After your move, list every legal move they have. Zero, and not in check, is a draw.",
    why:
      "In the game " + m.san + " left " + them + " no legal move and no check: stalemate, a draw, with you " +
      points(material(b, color)) + " ahead." + (mates.length ? " Checkmate was available." : ""),
    habit: "When far ahead, before every move count their legal replies. No moves and no check means a draw.",
    steps: [{ san: shown.move.san, text: "Possible: " + explain[bare(shown.move.san)]!.text, marks: [shown.move.from + shown.move.to] }],
    outcome: "missed",
    drill: {
      setup: [],
      source: "game",
      title: "Your game · " + SIDE[color] + " to move",
      decision: {
        kind: "move",
        question: mates.length
          ? "Finish the game. Don’t allow a draw."
          : "Keep your extra material without allowing a draw, or give checkmate.",
        cue: "After your move, can their king or any other piece still move? If none can and it isn’t check, it’s a draw.",
        answers: answers.map((r) => r.move.san),
        replies: notes,
      },
      explain,
    },
  };
}

export const planConcepts = ["endgame-checklist", "seventh-rank", "passer-timing", "stalemate-check"] as const;

export function endgamePlans(moves: Move[], color: Color): Insight[] {
  const out = [stalemateCheck(moves, color)];
  if (moves.some((m) => m.color === color && ending(m.before)))
    out.push(checklist(moves, color), seventhRank(moves, color), passerTiming(moves, color));
  return out.filter((x): x is Insight => !!x);
}
