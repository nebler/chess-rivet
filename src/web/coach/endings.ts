import { Chess, type Color, type Move, type Square } from "chess.js";
import type { Insight } from "./insight.ts";

// Endgame fundamentals found in a game without an engine. Every claim is a counted or legal fact:
// geometry (square of the pawn, passed pawns, rook files) plus lines replayed with chess.js.
// "In the game" lines replay recorded moves; "Possible" lines are legal illustrations, not best play.

type Step = Insight["steps"][number];
const FILES = "abcdefgh";
const file = (s: string) => FILES.indexOf(s[0]!);
const rank = (s: string) => +s[1]! - 1;
const sq = (f: number, r: number) => `${FILES[f]}${r + 1}` as Square;
const dist = (a: string, b: string) => Math.max(Math.abs(file(a) - file(b)), Math.abs(rank(a) - rank(b)));
const other = (c: Color): Color => (c === "w" ? "b" : "w");
const side = (c: Color) => (c === "w" ? "White" : "Black");
const placement = (fen: string) => fen.split(" ")[0]!;
const pawnsOnly = (fen: string) => !/[nbrq]/i.test(placement(fen)) && /p/i.test(placement(fen));
const rooksOnly = (fen: string) => {
  const p = placement(fen);
  return !/[nbq]/i.test(p) && /R/.test(p) && /r/.test(p) && /p/i.test(p);
};
// No queens and at most two other pieces each: a cheap "this is an ending" gate.
export const ending = (fen: string) => {
  const p = placement(fen);
  return !/q/i.test(p) && (p.match(/[NBR]/g) ?? []).length <= 2 && (p.match(/[nbr]/g) ?? []).length <= 2;
};

function find(b: Chess, color: Color, type: string) {
  const out: Square[] = [];
  for (const row of b.board())
    for (const c of row) if (c && c.color === color && c.type === type) out.push(c.square);
  return out;
}
const king = (b: Chess, c: Color) => find(b, c, "k")[0]!;
const ahead = (c: Color) => (c === "w" ? 1 : -1);
const queening = (s: string, c: Color) => sq(file(s), c === "w" ? 7 : 0);

export function isPassed(b: Chess, s: Square, c: Color) {
  const enemy = find(b, other(c), "p");
  return !enemy.some((e) => Math.abs(file(e) - file(s)) <= 1 && (rank(e) - rank(s)) * ahead(c) > 0);
}
// Pawn moves to promote, counting the double step from the starting rank.
export function pawnMoves(s: string, c: Color) {
  const d = c === "w" ? 7 - rank(s) : rank(s);
  return rank(s) === (c === "w" ? 1 : 6) ? d - 1 : d;
}
// Square rule for a lone king: can it reach the queening square in time?
export function inSquare(pawn: string, c: Color, kingSq: string, defenderToMove: boolean) {
  return dist(kingSq, queening(pawn, c)) <= pawnMoves(pawn, c) + (defenderToMove ? 1 : 0);
}
function pathClear(b: Chess, s: Square, c: Color) {
  for (let r = rank(s) + ahead(c); r >= 0 && r <= 7; r += ahead(c)) if (b.get(sq(file(s), r))) return false;
  return true;
}
const arrow = (m: Move, mine: boolean) => `${mine ? "" : "!"}${m.from}${m.to}`;
const say = (m: Move, mine: boolean, game: boolean, text: string): Step => ({
  san: m.san,
  text: `${game ? "In the game" : "Possible"}: ${text}`,
  marks: [arrow(m, mine)],
});
// Recorded continuation: the owner's move plus up to `extra` following plies.
function recorded(moves: Move[], ply: number, color: Color, extra: number, first: string): Step[] {
  const out: Step[] = [];
  for (let i = ply; i < moves.length && i <= ply + extra; i++) {
    const m = moves[i]!;
    const mine = m.color === color;
    out.push(
      say(
        m,
        mine,
        true,
        i === ply ? first : mine ? `you continued ${m.san}.` : `${side(m.color)} answered ${m.san}.`,
      ),
    );
  }
  return out;
}

function base(concept: string, moves: Move[], ply: number) {
  return { concept, ply, fen: moves[ply]!.before };
}

// 1. A passed pawn the enemy king can no longer catch.
function unstoppable(moves: Move[], color: Color): Insight | null {
  for (const [ply, m] of moves.entries()) {
    if (m.color !== color || !pawnsOnly(m.before)) continue;
    const b = new Chess(m.before);
    if (b.inCheck()) continue;
    const their = king(b, other(color));
    for (const p of find(b, color, "p")) {
      if (!isPassed(b, p, color) || !pathClear(b, p, color) || inSquare(p, color, their, false)) continue;
      const q = queening(p, color);
      const line = race(b, p, color, q);
      if (!line) continue;
      const played = line[0]!.san === m.san;
      const opponentPawns = find(b, other(color), "p").length;
      const promotedLater = moves.slice(ply).some((x) => x.color === color && x.promotion);
      const outcome = played ? "found" : !opponentPawns && !promotedLater ? "missed" : "example";
      const n = pawnMoves(p, color);
      const game = played
        ? ` In the game you pushed ${m.san}.`
        : outcome === "missed"
          ? ` In the game you played ${m.san}, and none of your pawns promoted afterward.`
          : ` In the game you played ${m.san}.`;
      return {
        ...base("unstoppable-pawn", moves, ply),
        title: "A pawn the king can’t catch",
        question: "Which passed pawn has a clear path and lies outside the enemy king’s reach?",
        answers: find(b, color, "p").filter(
          (x) => isPassed(b, x, color) && pathClear(b, x, color) && !inSquare(x, color, their, false),
        ),
        hint: "Draw a square from the pawn to its promotion rank. Is their king inside it?",
        why: `Your ${p} pawn needs ${n} move${n > 1 ? "s" : ""} to reach ${q}. Their king on ${their} is ${dist(their, q)} steps from ${q}, so it stays outside the pawn’s square even if it walks straight there.${game}`,
        habit:
          "In king-and-pawn endings, count before you move: pawn moves to promote against king steps to the queening square.",
        steps: played
          ? [
              { ...line[0]!, text: `In the game: you pushed ${m.san}. The king can’t enter the square.` },
              ...line.slice(1),
            ]
          : line,
        outcome,
      };
    }
  }
  return null;
}
// Push the pawn; the defender walks its king straight at the queening square. Returns null if the
// illustration fails for any reason (check, capture, blocked path).
function race(start: Chess, p: Square, color: Color, q: Square): Step[] | null {
  const b = new Chess(start.fen());
  const steps: Step[] = [];
  let at: Square = p;
  for (let i = 0; i < 6; i++) {
    const push = b
      .moves({ verbose: true })
      .find(
        (x) =>
          x.from === at &&
          x.piece === "p" &&
          file(x.to) === file(at) &&
          (!x.promotion || x.promotion === "q"),
      );
    if (!push) return null;
    b.move(push);
    at = push.to;
    if (push.promotion) {
      steps.push({
        san: push.san,
        text: "Possible: the pawn promotes and the new queen is safe.",
        marks: [arrow(push, true), q],
      });
      return b.moves({ verbose: true }).some((x) => x.to === q) ? null : steps;
    }
    steps.push({
      san: push.san,
      text: "Possible: push. The king still can’t enter the square.",
      marks: [arrow(push, true), q],
    });
    const replies = b.moves({ verbose: true });
    if (!replies.length) return null;
    const k = replies.filter((x) => x.piece === "k");
    const reply = (k.length ? k : replies).sort((x, y) => dist(x.to, q) - dist(y.to, q))[0]!;
    if (reply.captured || reply.san.includes("+")) return null;
    b.move(reply);
    steps.push({
      san: reply.san,
      text: `Possible: ${side(reply.color)} runs toward ${q}, but it is a step too slow.`,
      marks: [arrow(reply, false), q],
    });
  }
  return null;
}

// 2. The defender's version: your king was inside the square of their passed pawn.
function catchPawn(moves: Move[], color: Color): Insight | null {
  const them = other(color);
  for (const [ply, m] of moves.entries()) {
    if (m.color !== color || !pawnsOnly(m.before)) continue;
    const b = new Chess(m.before);
    if (b.inCheck()) continue;
    const mine = king(b, color);
    // With a passer of your own, racing may beat chasing; don't claim which.
    if (find(b, color, "p").some((p) => isPassed(b, p, color))) continue;
    for (const p of find(b, them, "p")) {
      if (!isPassed(b, p, them) || !pathClear(b, p, them) || !inSquare(p, them, mine, true)) continue;
      // Only on the edge of the square, where any move that doesn't approach lets the pawn escape.
      if (dist(mine, queening(p, them)) !== pawnMoves(p, them) + 1) continue;
      const line = chase(b, p, color);
      if (!line) continue;
      const fate = follow(moves, ply, p, them);
      const q0 = queening(p, them);
      const approach = b
        .moves({ verbose: true })
        .filter((x) => x.piece === "k" && dist(x.to, q0) < dist(mine, q0));
      const played = approach.some((x) => x.san === m.san);
      if (!played && fate !== "promoted") continue;
      if (played && fate === "promoted") continue;
      const q = queening(p, them);
      return {
        ...base("catch-the-pawn", moves, ply),
        title: "Step into the square",
        question: `Their ${p} pawn is running. Where should your king step?`,
        answers: [...new Set(approach.map((x) => x.to))],
        hint: "Draw the square from the pawn to its promotion rank. Your king must stay inside it.",
        why: `The pawn needs ${pawnMoves(p, them)} moves to reach ${q}; your king on ${mine} is ${dist(mine, q)} steps away and moves first. Walking straight toward ${q} keeps it inside the square. A move that doesn’t bring the king closer to ${q} lets the pawn out of the square.${played ? "" : ` In the game you played ${m.san} and the pawn later promoted.`}`,
        habit:
          "When a passed pawn runs, count before you do anything else: your king steps against its pawn moves.",
        steps: played
          ? recorded(moves, ply, color, 2, `you stepped toward ${q} and stayed in the square.`)
          : line,
        outcome: played ? "found" : "missed",
      };
    }
  }
  return null;
}
function chase(start: Chess, p: Square, color: Color): Step[] | null {
  const b = new Chess(start.fen());
  const them = other(color);
  const q = queening(p, them);
  const steps: Step[] = [];
  let at: Square = p;
  for (let i = 0; i < 7; i++) {
    const legal = b.moves({ verbose: true }).filter((x) => x.piece === "k");
    const take = legal.find((x) => x.to === at);
    const move =
      take ?? legal.sort((x, y) => dist(x.to, q) - dist(y.to, q) || dist(x.to, at) - dist(y.to, at))[0];
    if (!move) return null;
    b.move(move);
    if (take) {
      steps.push({ san: move.san, text: "Possible: the king takes the pawn.", marks: [arrow(move, true)] });
      return steps;
    }
    const blocks = file(move.to) === file(at) && (rank(move.to) - rank(at)) * ahead(them) > 0;
    steps.push({
      san: move.san,
      text: blocks ? "Possible: the king stands in front of the pawn." : `Possible: head for ${q}.`,
      marks: [arrow(move, true), q],
    });
    if (blocks) return steps;
    const push = b
      .moves({ verbose: true })
      .find((x) => x.from === at && file(x.to) === file(at) && (!x.promotion || x.promotion === "q"));
    if (!push) return steps;
    b.move(push);
    if (push.promotion) {
      const take = b.moves({ verbose: true }).find((x) => x.piece === "k" && x.to === q);
      if (!take) return null;
      steps.push({
        san: push.san,
        text: "Possible: the pawn promotes, but the new queen is unprotected.",
        marks: [arrow(push, false), q],
      });
      b.move(take);
      steps.push({
        san: take.san,
        text: "Possible: the king takes the new queen.",
        marks: [arrow(take, true)],
      });
      return steps;
    }
    at = push.to;
    steps.push({ san: push.san, text: "Possible: the pawn keeps running.", marks: [arrow(push, false), q] });
  }
  return null;
}
// Follow one pawn through the recorded moves.
function follow(moves: Move[], ply: number, start: Square, c: Color): "promoted" | "captured" | "alive" {
  let at: string = start;
  for (const m of moves.slice(ply)) {
    if (m.color !== c && m.to === at) return "captured";
    if (m.color === c && m.from === at) {
      if (m.promotion) return "promoted";
      at = m.to;
    }
  }
  return "alive";
}

// 3. A recorded move that created a passed pawn.
function createPasser(moves: Move[], color: Color): Insight | null {
  for (const [ply, m] of moves.entries()) {
    if (m.color !== color || !ending(m.before) || !(m.piece === "p" || m.captured === "p")) continue;
    const before = new Chess(m.before);
    const after = new Chess(m.after);
    const was = new Set(find(before, color, "p").filter((p) => isPassed(before, p, color)));
    const origin = (p: Square) => (m.piece === "p" && m.to === p ? m.from : p);
    const fresh = find(after, color, "p").filter((p) => isPassed(after, p, color) && !was.has(origin(p)));
    const safe = fresh.filter((p) => !after.moves({ verbose: true }).some((x) => x.to === p));
    const p = safe[0];
    if (!p) continue;
    return {
      ...base("create-passed-pawn", moves, ply),
      title: "Making a passed pawn",
      question: `You played ${m.san}. Tap a pawn on its starting square here that became passed after this move and could not be taken immediately.`,
      answers: safe.map(origin),
      hint: "Look along each pawn’s file and the two files beside it, all the way to the promotion rank.",
      why: `After ${m.san}, no enemy pawn stands ahead of the ${p} pawn on its own or a neighbouring file, so no pawn can stop or capture it. Only pieces can.`,
      habit:
        "In endings, look for the pawn trade or push that leaves one of your pawns with a clear road. Then ask which piece must stop it.",
      steps: recorded(moves, ply, color, 2, `${m.san} left the ${p} pawn passed.`).map((s, i) =>
        i ? s : { ...s, marks: [...s.marks, p] },
      ),
      outcome: "found",
    };
  }
  return null;
}

// 4. Rook behind your own passed pawn in a rook ending.
function rookBehind(moves: Move[], color: Color): Insight | null {
  let example: Insight | null = null;
  for (const [ply, m] of moves.entries()) {
    if (m.color !== color || !rooksOnly(m.before)) continue;
    const b = new Chess(m.before);
    const passers = find(b, color, "p").filter((p) => isPassed(b, p, color));
    if (!passers.length) continue;
    const behind = (r: string, p: string) => {
      if (file(r) !== file(p) || (rank(p) - rank(r)) * ahead(color) <= 0) return false;
      for (let x = rank(r) + ahead(color); x !== rank(p); x += ahead(color))
        if (b.get(sq(file(p), x))) return false;
      return true;
    };
    if (find(b, color, "r").some((r) => passers.some((p) => behind(r, p)))) continue;
    const good = b.moves({ verbose: true }).filter((x) => {
      if (x.piece !== "r" || x.captured) return false;
      const p = passers.find((p) => behind(x.to, p));
      if (!p) return false;
      const next = new Chess(x.after);
      return !next.moves({ verbose: true }).some((y) => y.to === x.to);
    });
    if (!good.length) continue;
    const chosen = good.find((x) => x.san === m.san) ?? good[0]!;
    const p = passers.find((p) => behind(chosen.to, p))!;
    const played = chosen.san === m.san;
    const insight: Insight = {
      ...base("rook-behind-passer", moves, ply),
      title: "Rook behind the passed pawn",
      question: `Where can a rook move without capturing to guard your passed ${p} pawn from behind and avoid immediate capture?`,
      answers: [...new Set(good.filter((x) => file(x.to) === file(p)).map((x) => x.to))],
      hint: "Find your passed pawn, then look down its file toward your own side.",
      why: `From ${chosen.to} the rook guards ${p} along the file, and it keeps guarding the pawn on every square it advances to. The rook gets more active as the pawn runs. No enemy piece can take it there next move.`,
      habit:
        "Try a rook behind your passed pawn. Check whether it can stay there safely as the pawn advances.",
      steps: played
        ? recorded(moves, ply, color, 2, `${m.san} put the rook behind the pawn.`)
        : [
            {
              san: chosen.san,
              text: `Possible: ${chosen.san} guards the pawn from behind. In the game you played ${m.san}.`,
              marks: [arrow(chosen, true), p, queening(p, color)],
            },
          ],
      outcome: played ? "found" : "example",
    };
    if (played) return insight;
    example ??= insight;
  }
  return example;
}

// 5. Taking the opposition in a king-and-pawn ending (recorded only).
function opposition(moves: Move[], color: Color): Insight | null {
  for (const [ply, m] of moves.entries()) {
    if (m.color !== color || m.piece !== "k" || !pawnsOnly(m.before)) continue;
    const b = new Chess(m.after);
    const theirs = king(b, other(color));
    const facing = (a: string, c: string) =>
      (file(a) === file(c) && Math.abs(rank(a) - rank(c)) === 2) ||
      (rank(a) === rank(c) && Math.abs(file(a) - file(c)) === 2);
    const before = new Chess(m.before);
    if (!facing(m.to, theirs) || facing(king(before, color), king(before, other(color)))) continue;
    const between = sq((file(m.to) + file(theirs)) / 2, (rank(m.to) + rank(theirs)) / 2);
    const options = before
      .moves({ verbose: true })
      .filter((x) => x.piece === "k" && facing(x.to, king(before, other(color))));
    return {
      ...base("opposition", moves, ply),
      title: "Taking the opposition",
      question:
        "Where can your king stand so the kings face each other with one square between, and it’s their move?",
      answers: [...new Set(options.map((x) => x.to))],
      hint: "Look for a square on the same file or rank as their king, two steps away.",
      why: `After ${m.san} the kings face each other across ${between}. Kings can never stand next to each other, so their king can’t step to ${between} or beside it toward you. It must give ground sideways or back. That is the opposition. It’s a tool, not a guaranteed win.`,
      habit:
        "When kings meet in a pawn ending, try to make the move that leaves them face to face with one square between.",
      steps: recorded(moves, ply, color, 2, `${m.san} took the opposition.`).map((s, i) =>
        i ? s : { ...s, marks: [...s.marks, between] },
      ),
      outcome: "found",
    };
  }
  return null;
}

export const endingConcepts = [
  "unstoppable-pawn",
  "catch-the-pawn",
  "create-passed-pawn",
  "rook-behind-passer",
  "opposition",
] as const;

export function endings(moves: Move[], color: Color): Insight[] {
  // Cheap gate: skip whole games that never reach an ending.
  if (!moves.some((m) => ending(m.before))) return [];
  return [unstoppable, catchPawn, createPasser, rookBehind, opposition]
    .map((f) => f(moves, color))
    .filter((x): x is Insight => !!x);
}
