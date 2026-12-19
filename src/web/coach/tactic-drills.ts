import { Chess, type Color, type Move, type PieceSymbol, type Square } from "chess.js";
import { validate, type Branch, type Decision } from "./decision.ts";
import type { DrillStep } from "./insight.ts";

// Playable decisions for generated tactics: find the move, see what the opponent does, then keep
// the material. Engine-free. Every claim is a short count of captures, one square at a time, plus
// mate in one; nothing here says a move is best. The engine checks the played answer afterwards.

const VALUE: Record<PieceSymbol, number> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
export const NAME: Record<PieceSymbol, string> = {
  p: "pawn",
  n: "knight",
  b: "bishop",
  r: "rook",
  q: "queen",
  k: "king",
};
export const SIDE: Record<Color, string> = { w: "White", b: "Black" };
const other = (c: Color): Color => (c === "w" ? "b" : "w");
export const bare = (san: string) => san.replace(/[+#]+$/, "");
const points = (n: number) => n + (n === 1 ? " point" : " points");
/** Playable refutations per question. More are noted in words only. */
const BRANCHES = 3;
/** Wrong answers explained by name per question. The rest get the question's `miss`. */
const NOTES = 8;
const MATE = 100;

function pieces(b: Chess, c: Color) {
  const out: { square: Square; type: PieceSymbol }[] = [];
  for (const row of b.board())
    for (const p of row) if (p && p.color === c) out.push({ square: p.square, type: p.type });
  return out;
}

// A plain board array for counting captures. chess.js builds a FEN and a SAN for every move it
// plays, which makes a capture count over every legal move too slow for a history scan.
type Grid = ({ type: PieceSymbol; color: Color } | null)[];
const idx = (sq: string) => (sq.charCodeAt(0) - 97) + (+sq[1]! - 1) * 8;
const at = (i: number) => (String.fromCharCode(97 + (i & 7)) + ((i >> 3) + 1)) as Square;
const grid = (b: Chess): Grid => {
  const g: Grid = Array(64).fill(null);
  for (const row of b.board()) for (const p of row) if (p) g[idx(p.square)] = { type: p.type, color: p.color };
  return g;
};
const KNIGHT = [[1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1], [-2, 1], [-1, 2]];
const KING = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
const ROOK_DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const BISHOP_DIRS = [[1, 1], [1, -1], [-1, 1], [-1, -1]];
/** Squares of `by`'s pieces attacking square `i`. */
function attackersOf(g: Grid, i: number, by: Color) {
  const out: number[] = [];
  const f = i & 7;
  const r = i >> 3;
  const hit = (df: number, dr: number, types: string) => {
    const ff = f + df;
    const rr = r + dr;
    if (ff < 0 || ff > 7 || rr < 0 || rr > 7) return;
    const p = g[rr * 8 + ff];
    if (p && p.color === by && types.includes(p.type)) out.push(rr * 8 + ff);
  };
  const pawn = by === "w" ? -1 : 1;
  hit(-1, pawn, "p");
  hit(1, pawn, "p");
  for (const [df, dr] of KNIGHT) hit(df!, dr!, "n");
  for (const [df, dr] of KING) hit(df!, dr!, "k");
  for (const [dirs, types] of [[ROOK_DIRS, "rq"], [BISHOP_DIRS, "bq"]] as const)
    for (const [df, dr] of dirs) {
      let ff = f + df!;
      let rr = r + dr!;
      while (ff >= 0 && ff <= 7 && rr >= 0 && rr <= 7) {
        const p = g[rr * 8 + ff];
        if (p) {
          if (p.color === by && types.includes(p.type)) out.push(rr * 8 + ff);
          break;
        }
        ff += df!;
        rr += dr!;
      }
    }
  return out;
}
const kingOf = (g: Grid, c: Color) => g.findIndex((p) => p?.type === "k" && p.color === c);
/** Play a capture from `from` onto `to` if it leaves the mover's king safe; returns an undo, or null. */
function capture(g: Grid, from: number, to: number) {
  const piece = g[from]!;
  const taken = g[to]!;
  const promote = piece.type === "p" && (to >> 3 === 7 || to >> 3 === 0);
  g[to] = promote ? { type: "q", color: piece.color } : piece;
  g[from] = null;
  const k = kingOf(g, piece.color);
  if (k >= 0 && attackersOf(g, k, other(piece.color)).length) {
    g[from] = piece;
    g[to] = taken;
    return null;
  }
  return {
    gain: VALUE[taken.type] + (promote ? VALUE.q - VALUE.p : 0),
    undo: () => {
      g[from] = piece;
      g[to] = taken;
    },
  };
}
/** Net material `by` wins by starting captures on `i` and stopping when it suits. Legal captures only. */
function see(g: Grid, i: number, by: Color, depth = 0): number {
  const target = g[i];
  if (!target || target.color === by || target.type === "k" || depth > 12) return 0;
  const from = attackersOf(g, i, by).sort((a, z) => VALUE[g[a]!.type] - VALUE[g[z]!.type]);
  let best = 0;
  for (const f of from) {
    const c = capture(g, f, i);
    if (!c) continue;
    best = Math.max(best, c.gain - see(g, i, other(by), depth + 1));
    c.undo();
    if (best >= VALUE[target.type]) break;
  }
  return best;
}

/** The best net capture for the side to move, and every first capture that reaches it. */
export function bestCapture(b: Chess, mover: Color = b.turn()) {
  const g = grid(b);
  let gain = 0;
  let pairs: [number, number][] = [];
  for (let i = 0; i < 64; i++) {
    const t = g[i];
    if (!t || t.color === mover || t.type === "k") continue;
    for (const f of attackersOf(g, i, mover)) {
      const c = capture(g, f, i);
      if (!c) continue;
      const net = c.gain - see(g, i, other(mover));
      c.undo();
      if (net <= 0) continue;
      if (net > gain) [gain, pairs] = [net, [[f, i]]];
      else if (net === gain) pairs.push([f, i]);
    }
  }
  // En passant lands on an empty square, so the occupied-target scan cannot see it.
  if (mover === b.turn() && b.fen().split(" ")[3] !== "-") {
    for (const m of b.moves({ verbose: true })) {
      if (!m.isEnPassant()) continue;
      const net = 1 - see(applied(g, m), idx(m.to), other(mover));
      if (net > gain) [gain, pairs] = [net, []];
      if (net > 0 && net === gain) pairs.push([idx(m.from), idx(m.to)]);
    }
  }
  const firsts: Move[] = [];
  if (mover === b.turn())
    for (const [f, i] of pairs) {
      try {
        firsts.push(b.move({ from: at(f), to: at(i), promotion: "q" }));
        b.undo();
      } catch {
        /* Not legal after all, e.g. the king is in check from elsewhere. */
      }
    }
  return { gain: firsts.length || mover !== b.turn() ? gain : 0, firsts };
}

/** The board after a legal move, on the plain array. */
function applied(g: Grid, m: Move): Grid {
  const n = g.slice();
  const piece = n[idx(m.from)]!;
  n[idx(m.from)] = null;
  n[idx(m.to)] = m.promotion ? { type: m.promotion, color: piece.color } : piece;
  if (m.flags.includes("e")) n[idx(m.to[0]! + m.from[1]!)] = null;
  const rank = m.from[1]!;
  const castle = m.flags.includes("k") ? ["h", "f"] : m.flags.includes("q") ? ["a", "d"] : null;
  if (castle) {
    n[idx(castle[1]! + rank)] = n[idx(castle[0]! + rank)]!;
    n[idx(castle[0]! + rank)] = null;
  }
  return n;
}
/** The most `mover` wins with one capture and the count that follows it. */
function gainOn(g: Grid, mover: Color) {
  let gain = 0;
  for (let i = 0; i < 64; i++) {
    const t = g[i];
    if (!t || t.color === mover || t.type === "k") continue;
    for (const f of attackersOf(g, i, mover)) {
      const c = capture(g, f, i);
      if (!c) continue;
      gain = Math.max(gain, c.gain - see(g, i, other(mover)));
      c.undo();
    }
  }
  return gain;
}

/**
 * A legal move with what it wins in a short count: its own capture minus the best capture back.
 * `material` is the cheap count. `net` also scores mate in one and stalemate, which cost a full
 * move generation, so filters test `material` first.
 */
export class Count {
  readonly material: number;
  #after?: Chess;
  #replies?: string[];
  #firsts?: Move[];
  constructor(
    readonly move: Move,
    g: Grid,
  ) {
    const won = (move.captured ? VALUE[move.captured] : 0) + (move.promotion ? VALUE[move.promotion] - 1 : 0);
    const enPassant = move.flags.includes("b") && move.after.split(" ")[3] !== "-";
    this.material = move.san.endsWith("#") ? MATE : won -
      (enPassant ? bestCapture(this.after).gain : gainOn(applied(g, move), other(move.color)));
  }
  get after() {
    return (this.#after ??= new Chess(this.move.after));
  }
  get #answers() {
    return (this.#replies ??= this.move.san.endsWith("#") ? [] : this.after.moves());
  }
  get stalemate() {
    return !this.move.san.endsWith("#") && !this.#answers.length;
  }
  /** Mates in one the opponent has afterwards. */
  get mate() {
    return this.#answers.filter((s) => s.endsWith("#"));
  }
  get net() {
    if (this.material === MATE) return MATE;
    return this.stalemate || this.mate.length ? -MATE : this.material;
  }
  /** The opponent's best first captures afterwards. */
  get firsts() {
    return (this.#firsts ??= bestCapture(this.after).firsts);
  }
}
/** At least `floor` in the count, with no mate in one or stalemate allowed. */
export const reaches = (c: Count, floor: number) => c.material >= floor && c.net >= floor;

const cache = new Map<string, Count[]>();
/** Every legal move of the side to move, counted. */
export function counted(b: Chess): Count[] {
  const key = b.fen();
  const hit = cache.get(key);
  if (hit) return hit;
  if (cache.size > 48) cache.clear();
  const g = grid(b);
  const out = b.moves({ verbose: true }).map((move) => new Count(move, g));
  cache.set(key, out);
  return out;
}

/** What the side not to move threatens: the mover's piece it could win if the mover passed. */
export function threat(b: Chess) {
  if (b.isCheck()) return null;
  const g = grid(b);
  const me = b.turn();
  let best: { square: Square; type: PieceSymbol; gain: number } | null = null;
  for (let i = 0; i < 64; i++) {
    const t = g[i];
    if (!t || t.color !== me || t.type === "k") continue;
    const gain = see(g, i, other(me));
    if (gain > (best?.gain ?? 0)) best = { square: at(i), type: t.type, gain };
  }
  return best;
}

function refute(c: Count, them: string): Branch | null {
  if (c.mate.length)
    return {
      label: "Play " + them + "’s reply",
      setup: c.move.san,
      ask: "Play as " + them + ". Finish the game.",
      answers: c.mate,
      explain: "That is checkmate.",
    };
  if (!c.firsts.length) return null;
  return {
    label: "Play " + them + "’s reply",
    setup: c.move.san,
    ask: "Play as " + them + ". What can you win now?",
    answers: c.firsts.map((m) => m.san),
    explain: them + " comes out " + points(-c.net) + " ahead in a short count of captures.",
  };
}

/** Why a wrong move fails, in words that never name the answer or the refutation. */
function warn(c: Count, them: string) {
  if (c.stalemate) return "That leaves " + them + " no legal move: stalemate, and the game is drawn.";
  if (c.mate.length) return "That allows mate in one. Check every forcing reply first.";
  const f = c.firsts[0];
  if (!f) return "That loses material in a short count of captures.";
  if (c.move.captured && f.to === c.move.to)
    return "That takes the " + NAME[c.move.captured] + ", but " + them + " can take back on " + f.to + " and comes out ahead.";
  return "That leaves " + SIDE[c.move.color] + "’s " + NAME[f.captured!] + " on " + f.to + " to be won.";
}

/**
 * Replies and playable refutations for wrong answers: the game move first, then captures and checks,
 * then the worst losses. `sound` names a wrong move that keeps material; others get `warn`.
 */
function wrongs(
  all: Count[],
  answers: Set<string>,
  them: string,
  played: string | null,
  sound: (c: Count) => string | null,
) {
  const replies: Record<string, string> = {};
  const branches: Record<string, Branch> = {};
  const rank = (c: Count) =>
    (played && bare(c.move.san) === bare(played) ? 0 : c.move.captured ? 1 : c.move.san.endsWith("+") ? 2 : 3) * 1000 +
    c.material;
  const order = all.filter((c) => !answers.has(bare(c.move.san))).sort((a, z) => rank(a) - rank(z));
  for (const c of order.slice(0, NOTES * 2)) {
    if (Object.keys(replies).length >= NOTES) break;
    const k = bare(c.move.san);
    const own = played && k === bare(played) ? " It was your move in the game." : "";
    if (c.net < 0) {
      replies[k] = warn(c, them) + own;
      const b = Object.keys(branches).length < BRANCHES ? refute(c, them) : null;
      if (b) branches[k] = b;
    } else {
      const note = sound(c);
      if (note) replies[k] = note + own;
    }
  }
  return { replies, branches };
}

export interface Ask {
  setup: string[];
  source: DrillStep["source"];
  title: string;
  question: string;
  cue: string;
  miss: string;
  answers: Count[];
  all: Count[];
  them: string;
  played: string | null;
  explain: (c: Count) => { text: string; marks: string[] };
  sound?: (c: Count) => string | null;
  verifyReply?: boolean;
}

/** One move question. Every counted answer is accepted; wrong moves are explained by the count. */
export function moveStep(a: Ask): DrillStep {
  const keys = new Set(a.answers.map((c) => bare(c.move.san)));
  const { replies, branches } = wrongs(a.all, keys, a.them, a.played, a.sound ?? (() => null));
  const explain: DrillStep["explain"] = {};
  for (const c of a.answers) explain[bare(c.move.san)] = a.explain(c);
  const decision: Decision = {
    kind: "move",
    question: a.question,
    cue: a.cue,
    miss: a.miss,
    answers: a.answers.map((c) => c.move.san),
    replies,
    ...(Object.keys(branches).length ? { branches } : {}),
  };
  return {
    setup: a.setup,
    source: a.source,
    title: a.title,
    decision,
    explain,
    ...(a.verifyReply ? { verifyReply: true } : {}),
  };
}

/** What a sound move does, read off the board: capture, escape, guard or just safe. */
export function keepText(c: Count, b: Chess, hit: Square | null, them: string) {
  const m = c.move;
  if (c.net === MATE) return m.san + " is checkmate.";
  const reply = (m.captured || m.promotion) && c.firsts[0];
  if (reply) {
    const result = c.net === 0 ? "the trade is even" : "you gain " + points(c.net);
    return m.san + (m.captured ? " takes the " + NAME[m.captured] : " promotes") + ". " + them +
      " can " + (reply.to === m.to ? "take back with " : "answer with ") + reply.san +
      ". In the short count, " + result + ".";
  }
  const tail = " Nothing is left for " + them + " to win in a short count of captures.";
  if (hit && m.from === hit)
    return (
      m.san +
      (m.captured ? " takes the " + NAME[m.captured] + " on " + m.to + " and" : "") +
      " moves the " + NAME[m.piece] + " out of the attack." + tail
    );
  if (m.captured) return m.san + " takes the " + NAME[m.captured] + " on " + m.to + "." + tail;
  if (hit && b.get(hit)) {
    const after = new Chess(m.after);
    if (after.attackers(hit, b.turn()).length > b.attackers(hit, b.turn()).length)
      return m.san + " adds a guard to the " + NAME[b.get(hit)!.type] + " on " + hit + "." + tail;
  }
  return m.san + " keeps every piece safe." + tail;
}

/** Safe moves, the ones that win the most first; then moves of `piece`, so a shown example fits the cue. */
export const strongest = (xs: Count[], piece?: Square) =>
  [...xs].sort((a, z) => z.material - a.material || Number(z.move.from === piece) - Number(a.move.from === piece));

/** Drop any question that `validate` rejects, with everything after it. */
export function checked(fen: string, node: DrillStep): DrillStep | undefined {
  const pos = new Chess(fen);
  try {
    for (const san of node.setup) pos.move(san);
  } catch {
    return undefined;
  }
  if (validate(pos.fen(), node.decision).length) return undefined;
  if (node.next) {
    const next: Record<string, DrillStep> = {};
    for (const [k, n] of Object.entries(node.next)) {
      const ok = checked(fen, n);
      if (ok) next[k] = ok;
    }
    if (Object.keys(next).length) node.next = next;
    else delete node.next;
  }
  return node;
}
