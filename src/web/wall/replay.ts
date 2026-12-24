import type { WallCheck, WallGame } from "../../server/analysis/wall.ts";

/** One piece of artwork for a whole game. Its id never changes, so its element travels instead of being redrawn. */
export interface Piece {
  readonly id: number;
  /** The artwork, such as "wN". A promoted pawn changes it. */
  readonly code: string;
  /** 0 is a8, 63 is h1. */
  readonly square: number;
  readonly taken: boolean;
}

const index = (name: string) => (8 - Number(name[1])) * 8 + name.charCodeAt(0) - 97;

function start(fen: string): Piece[] {
  const pieces: Piece[] = [];
  let square = 0;
  for (const c of fen.split(" ")[0]!) {
    if (c === "/") continue;
    if (c >= "1" && c <= "8") square += Number(c);
    else pieces.push({ id: pieces.length, code: (c === c.toUpperCase() ? "w" : "b") + c.toUpperCase(), square: square++, taken: false });
  }
  return pieces;
}

/** The moves are already legal, so this only has to move artwork: castling, en passant and promotion included. */
function play(before: readonly Piece[], uci: string): Piece[] {
  const from = index(uci.slice(0, 2)), to = index(uci.slice(2, 4));
  const mover = before.find(p => !p.taken && p.square === from);
  if (!mover) return [...before];
  const pawn = mover.code[1] === "P", king = mover.code[1] === "K";
  const occupied = before.some(p => !p.taken && p.square === to);
  // A pawn that changes file onto an empty square took the pawn beside it.
  const victim = pawn && !occupied && from % 8 !== to % 8 ? Math.floor(from / 8) * 8 + to % 8 : to;
  const castled = king && Math.abs(from - to) === 2;
  const rookFrom = castled ? (to > from ? to + 1 : to - 2) : -1;
  return before.map(p => {
    if (p === mover) return { ...p, square: to, code: uci[4] ? p.code[0] + uci[4].toUpperCase() : p.code };
    if (p.taken) return p;
    if (p.square === victim) return { ...p, taken: true };
    if (p.square === rookFrom) return { ...p, square: (from + to) / 2 };
    return p;
  });
}

export type Standing = "won" | "winning" | "level" | "losing" | "lost" | "drawn";

/** One game, ready to show at any half-move. What it shows never changes, so boards compare it by reference. */
export class Replay {
  readonly game: WallGame;
  /** Only the danger check reads these. They can arrive later than the boards, see `checksReady`. */
  checks: readonly WallCheck[];
  readonly id: string;
  readonly flipped: boolean;
  readonly moves: readonly string[];
  readonly sans: readonly string[];
  readonly length: number;
  /** Half-moves played after the owner's first blunder, or Infinity. */
  readonly firstBlunder: number;
  private readonly marks: ReadonlySet<number>;
  private frames: Piece[][] | undefined;

  constructor(game: WallGame) {
    this.game = game;
    this.checks = game.checks;
    this.id = game.id;
    this.flipped = game.color === "black";
    this.moves = game.moves.split(" ");
    this.sans = game.sans.split(" ");
    this.length = this.moves.length;
    this.firstBlunder = game.blunders[0] ?? Infinity;
    this.marks = new Set(game.blunders);
  }

  pieces(at: number): readonly Piece[] {
    if (!this.frames) {
      this.frames = [start(this.game.fen)];
      for (const move of this.moves) this.frames.push(play(this.frames.at(-1)!, move));
    }
    return this.frames[this.clamp(at)]!;
  }
  /** The board after a reply that need not be the one played in the game. */
  after(at: number, uci: string): readonly Piece[] { return play(this.pieces(at), uci); }
  clamp(at: number) { return Math.max(0, Math.min(this.length, at)); }
  win(at: number) { return this.game.win[this.clamp(at)]!; }
  over(at: number) { return at >= this.length; }
  /** The owner's blunder that is on the board: it was the last move, or the reply to it was. */
  blundering(at: number) { return this.marks.has(at) || (at <= this.length && this.marks.has(at - 1)); }

  standing(at: number): Standing {
    if (this.over(at)) return this.game.result === "win" ? "won" : this.game.result === "loss" ? "lost" : "drawn";
    const win = this.win(at);
    return win >= 65 ? "winning" : win <= 35 ? "losing" : "level";
  }
  /** The last move, as board squares. */
  last(at: number): readonly [number, number] | null {
    const move = this.moves[this.clamp(at) - 1];
    return move ? [index(move.slice(0, 2)), index(move.slice(2, 4))] : null;
  }
}

export const squareOf = index;
/** "Move 12" for the 23rd and 24th half-moves. */
export const moveOf = (at: number) => Math.ceil(at / 2);

export type Order = "newest" | "standing" | "blunder";

/** Where every game goes. Live standings move in steps of ten points, so boards do not swap places over noise. */
export function arrange(replays: readonly Replay[], order: Order, at: number): readonly Replay[] {
  if (order === "newest") return replays;
  const rank = order === "blunder" ? (r: Replay) => r.firstBlunder : (r: Replay) => {
    const standing = r.standing(at);
    return standing === "won" ? -2 : standing === "lost" ? 200 : standing === "drawn" ? 50 : 100 - Math.round(r.win(at) / 10) * 10;
  };
  // Infinity - Infinity is NaN, so compare instead of subtracting.
  return replays.map((r, i) => ({ r, i, rank: rank(r) }))
    .sort((a, b) => a.rank === b.rank ? a.i - b.i : a.rank < b.rank ? -1 : 1).map(x => x.r);
}

/** The largest board that shows every game without scrolling, within limits a person can still read and tap. */
export function fit(count: number, width: number, height: number, gap: number, extra: number, min: number, max: number) {
  for (let size = max; size > min; size -= 2) {
    const columns = Math.floor((width + gap) / (size + gap));
    if (columns * Math.floor((height + gap) / (size + extra + gap)) >= count) return size;
  }
  return min;
}

/** How many games had their first blunder at each full move. */
export function blunderCurve(replays: readonly Replay[], moves: number): number[] {
  const counts = new Array<number>(moves + 1).fill(0);
  for (const r of replays) if (r.firstBlunder !== Infinity) counts[Math.min(moves, moveOf(r.firstBlunder))]!++;
  return counts;
}

/** After an update the server works out the checks again. The boards don't wait for that; a round does. */
let ready = Promise.resolve();
export const checksReady = () => ready;
export function finishChecks(replays: readonly Replay[], ask: () => Promise<{ games: readonly WallGame[]; checking?: number }>) {
  const byId = new Map(replays.map(replay => [replay.id, replay]));
  return ready = (async () => {
    for (let tries = 0; tries < 10; tries++) {
      await new Promise(resolve => setTimeout(resolve, 1000 * 2 ** Math.min(tries, 4)));
      const { games, checking } = await ask();
      for (const game of games) {
        const replay = byId.get(game.id);
        if (replay) replay.checks = game.checks;
      }
      if (!checking) return;
    }
  })().catch(() => {}); // The checks there are still make a round.
}

export interface Question { readonly id: string; readonly check: WallCheck }

/**
 * Nine positions from nine different games, two to five of them in danger. The number varies,
 * so it cannot be used as a hint. `random` returns 0–1.
 */
export function deal(replays: readonly Replay[], seen: ReadonlySet<string>, random: () => number, count = 9): Question[] {
  const shuffled = <T,>(items: readonly T[]) => {
    const out = [...items];
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [out[i], out[j]] = [out[j]!, out[i]!];
    }
    return out;
  };
  const all = shuffled(replays.flatMap(r => r.checks.map(check => ({ id: r.id, check }))));
  // New positions first. Once everything has been seen, old ones come back.
  const pool = [...all.filter(q => !seen.has(questionKey(q))), ...all.filter(q => seen.has(questionKey(q)))];
  const used = new Set<string>();
  const take = (danger: boolean, n: number) => {
    const out: Question[] = [];
    for (const q of pool) {
      if (out.length === n) break;
      if (!!q.check.takes !== danger || used.has(q.id)) continue;
      used.add(q.id);
      out.push(q);
    }
    return out;
  };
  const dangers = take(true, 2 + Math.floor(random() * 4));
  return shuffled([...dangers, ...take(false, count - dangers.length)]);
}
export const questionKey = (q: Question) => q.id + "@" + q.check.at;
