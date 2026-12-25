import { Chess, type Move, type Square } from "chess.js";
import type { WarmGame } from "../../actors/bank/today.ts";
import { passPosition } from "../../domain/threats.ts";
import { attackTargets, provesTake, takes, type Take } from "../../puzzles/attacks.ts";
import { AHEAD, TOP } from "./ladder.ts";

/** Tap everything one piece attacks. */
export type Attack = { kind: "attack"; owner: "w" | "b"; id: string; start: string; last: Move; fen: string; targets: string[] };
/** Tap the one piece that can be won, now or after moves that are only named. No answer: nothing can. */
export type Win = {
  kind: "win"; owner: "w" | "b"; id: string; start: string; last: Move; fen: string; line: Move[];
  /** Who takes, and the board on which they do: the end of the line. */
  by: "you" | "they"; end: string; all: Take[]; answer: Take | null;
};
export type Question = Attack | Win;

const key = (fen: string) => fen.split(" ").slice(0, 4).join(" ");
/** A short name for the board with the answer, to remember which ones were shown. The same one from further away is no new board. */
export function boardId(fen: string) {
  let hash = 0x811c9dc5;
  for (const char of key(fen)) hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193);
  return (hash >>> 0).toString(36);
}
/** The same order all day, another one tomorrow. */
function random(seed: number) {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function shuffled<T>(items: readonly T[], next: () => number) {
  const list = [...items];
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [list[i], list[j]] = [list[j]!, list[i]!];
  }
  return list;
}

// The first moves are the same in many games, and nothing hangs there.
const FROM = 8;
type Seen = { all: Take[]; hits: Set<Square>; wins: Map<Square, Take> } | null;

/** One game, played out only when a board from it is needed. */
class Source {
  readonly moves: Move[] = [];
  readonly #keys: string[] = [];
  readonly #seen = new Map<string, Seen>();
  readonly #asked = new Map<string, Question | null>();
  constructor(readonly owner: "w" | "b", sans: readonly string[]) {
    const board = new Chess();
    for (const san of sans) {
      // A game that can't be read any further is still good up to there.
      try { this.moves.push(board.move(san)); } catch { break; }
    }
    this.#keys = this.moves.map(move => key(move.before));
    if (this.moves.length) this.#keys.push(key(this.moves.at(-1)!.after));
  }
  fen(ply: number) { return this.moves[ply]?.before ?? this.moves[ply - 1]!.after; }
  /** What can be taken at this point by the side to move, or by the other side if it were their turn. */
  look(ply: number, pass = false): Seen {
    const name = ply + (pass ? "p" : ""), known = this.#seen.get(name);
    if (known !== undefined) return known;
    const board = pass ? passPosition(new Chess(this.fen(ply))) : new Chess(this.fen(ply));
    const all = board && takes(board);
    let result: Seen = null;
    if (all) {
      const wins = new Map<Square, Take>();
      for (const take of all) if (take.gain > (wins.get(take.to)?.gain ?? 0)) wins.set(take.to, take);
      result = { all, hits: new Set(all.map(take => take.to)), wins };
    }
    this.#seen.set(name, result);
    return result;
  }
  /** None of these boards may be one that still waits in practice: the answer would be seen here first. */
  free(from: number, to: number, avoid: ReadonlySet<string>) {
    for (let ply = from; ply <= to; ply++) if (avoid.has(this.#keys[ply]!)) return false;
    return true;
  }

  attack(ply: number): Attack | null {
    const last = this.moves[ply - 1];
    if (!last || last.color === this.owner) return null;
    const targets = attackTargets(last.after, last.to), board = new Chess(last.after);
    if (!targets.some(square => "nbrq".includes(board.get(square)!.type))) return null;
    return { kind: "attack", owner: this.owner, id: boardId(last.after), start: last.before, last, fen: last.after, targets };
  }

  win(ply: number, ahead: number, pass: boolean): Win | null {
    const end = ply + ahead, last = this.moves[ply - 1];
    if (!last || end > this.moves.length) return null;
    const seen = this.look(end, pass);
    // One answer, and at least one other piece that looks as if it could be it.
    if (!seen || seen.wins.size > 1 || seen.hits.size < 2) return null;
    const [answer = null] = seen.wins.values(), before = this.moves[end - 1]!;
    // Taking back is not something to find.
    if (answer && !pass && before.captured && before.to === answer.to) return null;
    if (ahead) {
      // The same answer without the last moves would mean that nobody has to look ahead.
      const earlier: Seen[] = [];
      for (let at = end - 2; at >= ply; at -= 2) earlier.push(this.look(at));
      if (ahead % 2) earlier.push(this.look(ply, true));
      if (answer && earlier.some(look => look?.wins.has(answer.to))) return null;
      if (!answer && ![...seen.hits].some(square => earlier.every(look => !look?.hits.has(square)))) return null;
    }
    const board = pass ? passPosition(new Chess(this.fen(end)))! : new Chess(this.fen(end));
    if (!provesTake(board, seen.all, answer)) return null;
    return { kind: "win", owner: this.owner, id: boardId(this.fen(end)), start: last.before, last, fen: last.after, line: this.moves.slice(ply, end),
      by: board.turn() === this.owner ? "you" : "they", end: board.fen(), all: seen.all, answer };
  }

  /** Every way to ask step `step` at this point of the game. */
  ask(ply: number, step: number, avoid: ReadonlySet<string>): Question | null {
    const name = ply + ":" + step;
    let question = this.#asked.get(name);
    if (question === undefined) this.#asked.set(name, question = this.#ask(ply, step, avoid));
    return question;
  }
  #ask(ply: number, step: number, avoid: ReadonlySet<string>): Question | null {
    const ahead = AHEAD[step]!;
    if (!this.free(ply, ply + (ahead ?? 0), avoid)) return null;
    if (ahead === null) return this.attack(ply);
    // The furthest step mixes odd and even, so you never know beforehand whose turn it will be.
    if (step === TOP) return this.win(ply, ahead, false) ?? this.win(ply, ahead - 1, false);
    return ahead || new Chess(this.fen(ply)).turn() !== this.owner ? this.win(ply, ahead, false) : this.win(ply, 0, true) ?? this.win(ply, 0, false);
  }
}

/** Boards from the player's own games, made one at a time so that the first is there at once. */
export class Questions {
  readonly #games: { game: WarmGame; source?: Source }[];
  readonly #avoid: ReadonlySet<string>;
  readonly #random: () => number;
  readonly #ready = new Map<string, Promise<Question | undefined>>();
  #work: Promise<unknown> = Promise.resolve();
  #turn = 0;
  constructor(input: { games: readonly WarmGame[]; avoid: readonly string[] }, seed: number) {
    this.#avoid = new Set(input.avoid);
    this.#random = random(seed);
    this.#games = shuffled(input.games, this.#random).map(game => ({ game }));
  }

  /** Looks for a board from another game than the last one, and stops after every position so the page stays quick. */
  *#search(step: number, shown: ReadonlySet<string>, easy: boolean): Generator<void, Question | undefined> {
    // Now and then nothing can be won, as in most real positions.
    const empty = this.#random() < .3;
    let other: Question | undefined, games = 0;
    for (let tries = 0; tries < this.#games.length; tries++) {
      const entry = this.#games[this.#turn++ % this.#games.length]!;
      const source = entry.source ??= new Source(entry.game.color === "black" ? "b" : "w", entry.game.sans);
      for (const ply of shuffled(Array.from({ length: Math.max(0, source.moves.length + 1 - FROM) }, (_, i) => i + FROM), this.#random)) {
        yield;
        const question = source.ask(ply, step, this.#avoid);
        if (!question || shown.has(question.id)) continue;
        if (question.kind === "attack" ? !easy || question.targets.length === 1 : !question.answer === empty) return question;
        other ??= question;
      }
      // The other kind of answer is fine too, before the search takes long. "Nothing" is far more common, so wait longer for a real one.
      if (other && ++games >= (empty ? 2 : 8)) break;
    }
    return other;
  }
  next(step: number, shown: ReadonlySet<string>, easy = false): Question | undefined {
    const search = this.#search(step, shown, easy);
    for (;;) {
      const { done, value } = search.next();
      if (done) return value;
    }
  }

  /** The next board, or the one `prepare` found already. Undefined when no game has one that is new. */
  async take(step: number, shown: ReadonlySet<string>, easy = false): Promise<Question | undefined> {
    const name = step + (easy ? "e" : ""), ready = this.#ready.get(name);
    this.#ready.delete(name);
    const question = await ready;
    return question && !shown.has(question.id) ? question : this.#find(step, shown, easy);
  }
  /** Finds it now and keeps it for `take`. */
  prepare(step: number, shown: ReadonlySet<string>, easy = false) {
    const name = step + (easy ? "e" : ""), ready = this.#ready.get(name) ?? this.#find(step, shown, easy);
    this.#ready.set(name, ready);
    return ready;
  }
  /** One search at a time, in pieces of a few milliseconds, or the pieces on the board would stutter. */
  #find(step: number, shown: ReadonlySet<string>, easy: boolean) {
    const work = this.#work.then(async () => {
      const search = this.#search(step, shown, easy);
      for (;;) {
        for (const until = performance.now() + 8; performance.now() < until;) {
          const { done, value } = search.next();
          if (done) return value;
        }
        await new Promise(resolve => setTimeout(resolve));
      }
    });
    this.#work = work;
    return work;
  }

  /** How many different boards there are for a step. Slow: for checks only. */
  count(step: number) {
    const all: Question[] = [];
    for (const { game } of this.#games) {
      const source = new Source(game.color === "black" ? "b" : "w", game.sans);
      for (let ply = FROM; ply <= source.moves.length; ply++) {
        const question = source.ask(ply, step, this.#avoid);
        if (question) all.push(question);
      }
    }
    return all;
  }
}
