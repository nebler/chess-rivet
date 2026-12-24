import { Chess, type Color, type Move, type Square } from "chess.js";

// King and queen against a lone king. Engine-free and exact: a small retrograde table gives the
// number of moves to mate with best play for every legal position, so every grade below is a fact
// about the position, never a guess. The lesson teaches the box method; the table only keeps the
// grades honest ("still winning", "fastest", "slower by two") and plays the defending king.

const N = 64 * 64 * 64;
const file = (s: number) => s & 7;
const rank = (s: number) => s >> 3;
const near = (a: number, b: number) => Math.max(Math.abs(file(a) - file(b)), Math.abs(rank(a) - rank(b))) <= 1;
const KING = [-9, -8, -7, -1, 1, 7, 8, 9];
const LINES = [
  [1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1],
] as const;
const at = (f: number, r: number) => (f < 0 || f > 7 || r < 0 || r > 7 ? -1 : r * 8 + f);
const steps = (s: number) =>
  KING.map((d) => s + d).filter((t) => t >= 0 && t < 64 && near(s, t));
/** Squares a queen on `q` reaches, stopping before `block` (the white king). */
function rays(q: number, block: number, stop = -1) {
  const out: number[] = [];
  for (const [df, dr] of LINES)
    for (let f = file(q) + df, r = rank(q) + dr; ; f += df, r += dr) {
      const t = at(f, r);
      if (t < 0 || t === block || t === stop) break;
      out.push(t);
    }
  return out;
}
/** Does the queen on `q` hit `t`? Only the white king blocks: the lone king never shields itself. */
function hits(q: number, t: number, block: number) {
  if (q === t) return false;
  const df = Math.sign(file(t) - file(q)),
    dr = Math.sign(rank(t) - rank(q));
  if (file(t) !== file(q) && rank(t) !== rank(q) && Math.abs(file(t) - file(q)) !== Math.abs(rank(t) - rank(q)))
    return false;
  for (let f = file(q) + df, r = rank(q) + dr; ; f += df, r += dr) {
    const s = at(f, r);
    if (s === t) return true;
    if (s === block) return false;
  }
}
const index = (wk: number, wq: number, bk: number) => (wk * 64 + wq) * 64 + bk;
const legal = (wk: number, wq: number, bk: number) => wk !== wq && wk !== bk && wq !== bk && !near(wk, bk);
/** The lone king's moves. A capture of an undefended queen is legal and draws. */
function flights(wk: number, wq: number, bk: number) {
  return steps(bk).filter((t) => t !== wk && !near(t, wk) && (t === wq ? !near(wk, wq) : !hits(wq, t, wk)));
}

let table: { white: Int8Array; black: Int8Array } | null = null;
/**
 * Moves to mate, counted in the strong side's moves, for every position. `white[i]` is White to
 * move (1 means mate now); `black[i]` is Black to move (0 means already mated). -1: no forced mate
 * (stalemate, a hanging queen) or an illegal position. Built once on first use.
 */
export function kqkTable() {
  if (table) return table;
  const white = new Int8Array(N).fill(-1);
  const black = new Int8Array(N).fill(-1);
  const left = new Int8Array(N);
  let frontier: number[] = [];
  for (let wk = 0; wk < 64; wk++)
    for (let wq = 0; wq < 64; wq++)
      for (let bk = 0; bk < 64; bk++) {
        if (!legal(wk, wq, bk)) continue;
        const i = index(wk, wq, bk);
        const n = flights(wk, wq, bk).length;
        left[i] = n;
        if (!n && hits(wq, bk, wk)) {
          black[i] = 0;
          frontier.push(i);
        }
      }
  for (let d = 0; frontier.length; d++) {
    const won: number[] = [];
    for (const i of frontier) {
      const bk = i & 63,
        wq = (i >> 6) & 63,
        wk = i >> 12;
      // White's last move: the king or the queen came from somewhere it could have moved from.
      const from = [
        ...steps(wk).filter((s) => s !== wq && s !== bk && !near(s, bk)).map((s) => index(s, wq, bk)),
        ...rays(wq, wk, bk).map((s) => index(wk, s, bk)),
      ];
      for (const j of from) {
        const k = j >> 12, q = (j >> 6) & 63;
        if (white[j]! >= 0 || !legal(k, q, bk) || hits(q, bk, k)) continue;
        white[j] = d + 1;
        won.push(j);
      }
    }
    const next: number[] = [];
    for (const j of won) {
      const bk = j & 63,
        wq = (j >> 6) & 63,
        wk = j >> 12;
      // Black's last move: the king stepped here from a square it could stand on.
      for (const s of steps(bk)) {
        if (s === wk || s === wq || near(s, wk)) continue;
        const p = index(wk, wq, s);
        if (black[p]! >= 0) continue;
        if (--left[p]! === 0) {
          black[p] = d + 1;
          next.push(p);
        }
      }
    }
    frontier = next;
  }
  table = { white, black };
  return table;
}

const sq = (s: Square) => (+s[1]! - 1) * 8 + "abcdefgh".indexOf(s[0]!);
const name = (s: number) => ("abcdefgh"[file(s)]! + (rank(s) + 1)) as Square;

export interface Kqk {
  /** The side with the queen. */
  strong: Color;
  /** Squares, as if the strong side were White (Black's are mirrored top to bottom). */
  wk: number;
  wq: number;
  bk: number;
}
/** The material is exactly king and queen against king. Otherwise null. */
export function kqk(fen: string): Kqk | null {
  const b = new Chess(fen);
  const all = b.board().flat().filter((p) => !!p);
  if (all.length !== 3) return null;
  const queen = all.find((p) => p.type === "q");
  if (!queen || all.filter((p) => p.type === "k").length !== 2) return null;
  const strong = queen.color;
  const flip = (s: Square) => (strong === "w" ? sq(s) : sq(s) ^ 56);
  const own = all.find((p) => p.type === "k" && p.color === strong)!;
  const lone = all.find((p) => p.type === "k" && p.color !== strong)!;
  return { strong, wk: flip(own.square), wq: flip(queen.square), bk: flip(lone.square) };
}
/** Strong-side moves to mate with best play from this position, or null: no forced mate. */
export function mateIn(fen: string): number | null {
  const k = kqk(fen);
  if (!k) return null;
  const t = kqkTable();
  const v = (new Chess(fen).turn() === k.strong ? t.white : t.black)[index(k.wk, k.wq, k.bk)]!;
  return v < 0 ? null : v;
}

/** The squares the lone king can reach if the strong side stood still: its box. */
export function box(fen: string): Square[] {
  const k = kqk(fen);
  if (!k) return [];
  const seen = new Set([k.bk]);
  const queue = [k.bk];
  while (queue.length) {
    const s = queue.pop()!;
    for (const t of steps(s))
      if (!seen.has(t) && t !== k.wk && t !== k.wq && !near(t, k.wk) && !hits(k.wq, t, k.wk)) {
        seen.add(t);
        queue.push(t);
      }
  }
  const real = (s: number) => (k.strong === "w" ? s : s ^ 56);
  return [...seen].map((s) => name(real(s)));
}

export type Grade =
  | "mate"
  | "stalemate"
  | "hangs"
  | "best"
  | "winning";
export interface Graded {
  move: Move;
  grade: Grade;
  /** Moves to mate after this move with best defence, or null when the win is gone. */
  mateIn: number | null;
  /** How many moves slower than the fastest mate. 0 for the fastest. */
  slower: number;
  /** The lone king's box after the move. */
  box: number;
}
/** Every legal move for the strong side, graded by the table. */
export function grade(fen: string): Graded[] {
  const b = new Chess(fen);
  const best = mateIn(fen);
  return b.moves({ verbose: true }).map((move) => {
    const after = new Chess(move.after);
    const left = after.isCheckmate() ? 0 : mateIn(move.after);
    const g: Grade = after.isCheckmate()
      ? "mate"
      : after.isStalemate()
        ? "stalemate"
        : left === null
          ? "hangs"
          : best !== null && left === best - 1
            ? "best"
            : "winning";
    return {
      move,
      grade: g,
      mateIn: left,
      slower: left === null || best === null ? 0 : left + 1 - best,
      box: box(move.after).length,
    };
  });
}

/** The lone king's most stubborn reply: the slowest mate, then the biggest box, then the centre. */
export function defend(fen: string): Move | null {
  const b = new Chess(fen);
  const centre = (s: string) => Math.abs(3.5 - "abcdefgh".indexOf(s[0]!)) + Math.abs(3.5 - (+s[1]! - 1));
  const scored = b.moves({ verbose: true }).map((m) => {
    const left = new Chess(m.after).isDraw() ? 99 : mateIn(m.after) ?? 99;
    return { m, key: [left, box(m.after).length, -centre(m.to)] };
  });
  scored.sort((x, y) => y.key[0]! - x.key[0]! || y.key[1]! - x.key[1]! || y.key[2]! - x.key[2]!);
  return scored[0]?.m ?? null;
}

const kingDistance = (fen: string) => {
  const k = kqk(fen)!;
  return Math.max(Math.abs(file(k.wk) - file(k.bk)), Math.abs(rank(k.wk) - rank(k.bk)));
};

/** What the lesson asks at a step. Each is a rule about the position, checked for every move. */
export type Aim = "shrink" | "spare" | "king" | "mate";
export interface Verdict {
  ok: boolean;
  /** One line about this move: what it did to the box, the king, or the win. */
  text: string;
}
const word = (n: number, one: string, many = one + "s") => n + " " + (n === 1 ? one : many);

/** Grade one strong-side move against the aim. Wrong answers say why without naming the answer. */
/** Squares a "tight" box may exceed the tightest one any safe queen move makes. */
export const SLACK = 4;
/** The smallest box any queen move makes without stalemate or losing the queen. */
export function tightest(all: Graded[]) {
  const safe = all.filter((g) => g.move.piece === "q" && (g.grade === "best" || g.grade === "winning"));
  return safe.length ? Math.min(...safe.map((g) => g.box)) : Infinity;
}
/**
 * Grade one strong-side move against the aim. `all` is every graded move in the position. Wrong
 * answers say why without naming the answer.
 */
export function judgeAim(fen: string, aim: Aim, g: Graded, all: Graded[] = grade(fen)): Verdict {
  const before = box(fen).length;
  const after = new Chess(g.move.after);
  const them = after.turn() === "w" ? "White" : "Black";
  if (g.grade === "mate") return { ok: true, text: g.move.san + " is checkmate. The king is attacked and has no escape." };
  if (g.grade === "stalemate")
    return {
      ok: false,
      text: g.move.san + " leaves " + them + " no legal move, and the king is not in check. That is stalemate. The game is drawn.",
    };
  if (g.grade === "hangs")
    return { ok: false, text: g.move.san + " lets the king take your queen. Keep the queen away from it or guarded." };
  if (aim === "mate")
    return {
      ok: false,
      text: g.move.san + " keeps the win, but the king still has " + word(after.moves().length, "legal move") + ". Try again for mate in one.",
    };
  if (aim === "shrink") {
    const best = tightest(all);
    if (g.move.piece === "k")
      return {
        ok: false,
        text: g.move.san + " is safe, but the box is still " + word(g.box, "square") +
          ". Use the queen first to cut off a row and a column.",
      };
    if (g.box <= best + SLACK && g.box < before)
      return { ok: true, text: g.move.san + " shrinks the box from " + before + " to " + word(g.box, "square") + "." };
    return {
      ok: false,
      text: g.move.san + (g.box > before ? " lets the king out. Its box grows to " : g.box === before ? " leaves the box at " : " shrinks the box only to ") +
        word(g.box, "square") + ". The tightest queen move leaves " + word(best, "square") + ". Cut off a row and a column together.",
    };
  }
  if (aim === "spare") {
    if (g.box <= before)
      return {
        ok: true,
        text: g.move.san + " keeps the king in " + word(g.box, "square") + " and leaves it " +
          word(after.moves().length, "legal move") + ".",
      };
    return { ok: false, text: g.move.san + " keeps a move for the king but opens the box to " + word(g.box, "square") + "." };
  }
  // aim === "king"
  const closer = kingDistance(g.move.after) < kingDistance(fen);
  if (g.move.piece === "k" && closer && g.box <= before)
    return { ok: true, text: g.move.san + " brings your king one step closer while the queen holds the box." };
  if (g.move.piece === "k")
    return { ok: false, text: g.move.san + (closer ? " opens the box to " + word(g.box, "square") + "." : " does not bring your king closer.") };
  return {
    ok: false,
    text: g.move.san + (g.box > before ? " opens the box." : " keeps the box, but the queen cannot mate alone.") +
      " Walk your king toward theirs.",
  };
}

/** One lesson position. Answers are computed from the aim, never listed by hand. */
export interface Stop {
  id: string;
  title: string;
  /** Short name in the path. */
  short: string;
  fen: string;
  aim: Aim;
  question: string;
  cue: string;
  /** How many moves in a row the reader plays here, the lone king answering each. */
  rounds: number;
  /** The idea in a sentence, shown with the answer. */
  idea: string;
}

/**
 * The path. Every position is legal, King and queen against king, with at least one right answer
 * and at least one tempting wrong one: test/web/coach-conversion.test.ts checks each.
 */
export const stops: Stop[] = [
  {
    id: "shrink",
    title: "Shrink the box",
    short: "Box",
    fen: "8/8/8/4k3/8/8/8/1Q2K3 w - - 0 1",
    aim: "shrink",
    question: "Shrink the green box with your queen.",
    cue: "Place the queen a knight’s move from the king. Count two squares one way and one across.",
    rounds: 2,
    idea: "The queen draws lines the king cannot cross. Make its box smaller each move. Checks often just chase it out.",
  },
  {
    id: "spare",
    title: "Leave it a move",
    short: "Spare",
    fen: "7k/4Q3/8/8/8/8/8/K7 w - - 0 1",
    aim: "spare",
    question: "Keep the king on the edge. Leave it one move.",
    cue: "Keep g8 open. The queen has done her job, so move your king.",
    rounds: 1,
    idea: "Once the king is on the edge the queen has done her job. Squeezing further only risks stalemate.",
  },
  {
    id: "king",
    title: "Bring your king",
    short: "King",
    fen: "6k1/4Q3/8/8/8/2K5/8/8 w - - 0 1",
    aim: "king",
    question: "Move your king one step closer.",
    cue: "A queen cannot mate alone. Step your king closer each move, and check the box stays shut.",
    rounds: 3,
    idea: "The queen holds the fence while your king walks up. The king guards the mating square.",
  },
  {
    id: "mate",
    title: "Deliver mate",
    short: "Mate",
    fen: "7k/4Q3/5K2/8/8/8/8/8 w - - 0 1",
    aim: "mate",
    question: "Give checkmate in one move.",
    cue: "Your king guards g7. Check from there so the king can’t take your queen.",
    rounds: 1,
    idea: "The queen checks diagonally and covers both exits. Your king guards the queen.",
  },
];

/** Starting positions for the full practice game. Each is a mate in at least eight with best play. */
export const starts = [
  "8/8/8/3k4/8/8/8/Q3K3 w - - 0 1",
  "8/8/3k4/8/8/8/8/K6Q w - - 0 1",
  "8/8/4k3/8/8/8/8/Q6K w - - 0 1",
];

/** The moves the aim accepts in this position. */
export function answers(fen: string, aim: Aim) {
  const all = grade(fen);
  return all.filter((g) => judgeAim(fen, aim, g, all).ok);
}

/** A legal position where it is the strong side's turn with a forced mate. */
export function playable(fen: string) {
  try {
    const k = kqk(fen);
    return !!k && new Chess(fen).turn() === k.strong && mateIn(fen) !== null;
  } catch {
    return false;
  }
}

/** Squares the queen could move to that would stalemate. Shown as the trap after an answer. */
export function traps(fen: string): Square[] {
  return [...new Set(grade(fen).filter((g) => g.grade === "stalemate").map((g) => g.move.to as Square))];
}

/** In practice every hint must reduce the table distance. Prefer the familiar quiet
 * squeeze or a king approach over checks when several wins take the same time. */
export function coachMove(fen: string, moves = grade(fen)): Graded {
  const best = moves.filter(g => g.grade === "mate" || g.grade === "best");
  const distance = kingDistance(fen);
  const score = (g: Graded) =>
    (g.move.san.endsWith("+") ? 100 : 0) +
    (g.move.piece === "k" && kingDistance(g.move.after) >= distance ? 64 : 0) + g.box;
  return best.sort((a, b) => score(a) - score(b))[0]!;
}
