import { createHash } from "node:crypto";
import { Chess } from "chess.js";
import type { RawAccess } from "rivetkit/db";
import { BankStore } from "../actors/bank/store.ts";
import { buildGameSheet, type GameSheet } from "../domain/game-sheet.ts";
import { playLine } from "../domain/threats.ts";
import type { OpeningLeak, OpeningLine, OpeningReport, OpeningsReply } from "../domain/opening.ts";
import type { Color } from "../domain/types.ts";
import { practiceFromSheet } from "../puzzles/sheet.ts";
import { isTrainableMoment } from "../puzzles/eligibility.ts";
import { familyOf, namesOf, positionOf } from "./opening-names.ts";
import { bookLineOf, familyId, openingBook, preparedMoves } from "../domain/opening-book.ts";

/**
 * Which openings go wrong, where, and what to play instead. Everything is read off the engine scores
 * the bank already saved; nothing is searched here.
 */

/**
 * The opening is the first ten moves of both sides. One fixed line for every game, because only then
 * the same thing is compared: a rule such as "until the queens are off" or "until something is won" ends
 * sooner exactly in the games that go wrong. Ten moves is what a club player can know: later slips are
 * bigger, are different in every game and drown the ones that come from the opening (measured: with
 * twelve moves a third fewer planted weaknesses were found). A game that ended sooner counts with its last position.
 */
export const OPENING_PLIES = 20;
/** Shorter than this nobody played an opening: a mouse slip, a lost connection, an aborted game. */
const SHORT_PLIES = 8;
/** One more blunder in a lost game says nothing about the opening. */
const MAX_COST = 80;
/** Below this many games nothing is said about an opening. */
const MIN_GAMES = 4;
/** The newest games of a kind that count. What somebody played three years ago is not what they play. */
const MAX_GAMES = 600;

/** What the opening of one game leaves behind. Saved per game, so keep it small. */
export interface OpeningTrace {
  /** Positions 0 to n, and the moves between them. */
  keys: string[];
  uci: string[];
  /** The player's own win chance in each position, and what each move of theirs gave away. */
  win: number[];
  loss: number[];
  /** The engine's move in each position. */
  best: string[];
  /** Mistakes the player can practise, by half-move. */
  moments: Record<number, string>;
  /** For the player's slips: the engine's line with its own move, and the one that answers theirs. */
  lines: Record<number, { best: string[]; reply: string[] }>;
}
export interface OpeningGame {
  gameId: string;
  color: Color;
  result: string;
  myRating: number;
  opponentRating: number;
  trace: OpeningTrace | null;
}

/** From here on a slip can be one that is worth showing, once its scores are averaged over the games. */
const SLIP = 3;

export function traceOf(sheet: GameSheet, moments: readonly { ply: number; momentId: string }[] = []): OpeningTrace {
  const moves = sheet.moves.slice(0, OPENING_PLIES), positions = sheet.positions.slice(0, moves.length + 1);
  return {
    keys: positions.map(p => positionOf(p.fen)), uci: moves.map(m => m.uci),
    win: positions.map(p => sheet.owner === "white" ? p.white : 100 - p.white),
    loss: moves.map(m => m.color === sheet.owner ? m.loss : 0),
    best: positions.map(p => p.pv[0] ?? ""),
    moments: Object.fromEntries(moments.filter(m => m.ply < moves.length).map(m => [m.ply, m.momentId])),
    lines: Object.fromEntries(moves.filter(m => m.color === sheet.owner && m.loss >= SLIP).map(m =>
      [m.ply, { best: sheet.positions[m.ply]!.pv.slice(0, 6), reply: sheet.positions[m.ply + 1]!.pv.slice(0, 6) }])),
  };
}

type Played = OpeningGame & { trace: OpeningTrace; names: ReturnType<typeof namesOf>; family: string; cost: number; trouble: number; leaves: number;
  /** Half-moves that are the choice of this opening itself, and what they gave away. */
  chosen: Set<number>; price: number };
/** `line`: the position after a reply of the opponent that sets these games apart. `apart`: the games that were set apart from these. */
type Group = { family: string; games: Played[]; line?: string; apart?: Played[] };

/** A slip in the first four moves counts in full and one in the tenth hardly at all. */
const weigh = (ply: number) => Math.min(1, (OPENING_PLIES - ply) / (OPENING_PLIES - 8));
/** How badly the opening went: what the player's own moves gave away, and how they stood in moves five to ten. */
function measure({ loss, win }: OpeningTrace) {
  const cost = Math.min(MAX_COST, loss.reduce((sum, v, ply) => sum + v * weigh(ply), 0));
  const stood = win.slice(10);
  return { cost, trouble: cost + 100 - mean(stood.length ? stood : win.slice(-1)), leaves: win.at(-1)! };
}

/**
 * A gambit gives something away on purpose, and so does a first move like 1.g4. That is the price of the opening and no
 * slip. It counts against the opening only when the results prove that the player does not score with it.
 */
function choiceOf({ keys, uci, loss }: OpeningTrace, color: Color) {
  const chosen = new Set<number>();
  for (let ply = color === "white" ? 0 : 1; ply < uci.length; ply += 2) {
    const name = openingBook().byPosition.get(keys[ply + 1]!)?.name;
    if (name && (ply < 2 || /ambit/.test(name.replace(/^Queen's Gambit/, "")))) chosen.add(ply);
  }
  return { chosen, price: [...chosen].reduce((sum, ply) => sum + loss[ply]! * weigh(ply), 0) };
}

/** A gambit is judged by what the player gives away beyond its price. That is missing in the position too, not only in the moves. */
const troubleOf = (game: Played) => game.trouble - 2 * game.price;

const mean = (values: readonly number[]) => values.reduce((sum, v) => sum + v, 0) / (values.length || 1);
const deviation = (values: readonly number[]) => {
  const m = mean(values);
  return Math.sqrt(values.reduce((sum, v) => sum + (v - m) ** 2, 0) / Math.max(1, values.length - 1));
};
/** The same games always give the same answer, so chance comes from a fixed seed. */
function shuffler(seed = 20261220) {
  const next = () => {
    seed = seed + 0x6d2b79f5 | 0;
    let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
  return (values: number[]) => {
    for (let i = values.length - 1; i > 0; i--) {
      const j = Math.floor(next() * (i + 1));
      [values[i], values[j]] = [values[j]!, values[i]!];
    }
    return values;
  };
}

function groupsOf(games: readonly Played[]): Group[] {
  const by = (list: readonly Played[], key: (game: Played) => string) => {
    const map = new Map<string, Played[]>();
    for (const game of list) map.set(key(game), [...map.get(key(game)) ?? [], game]);
    return map;
  };
  // A rare line joins the opening it came from, never the bare first move: "1.d4 and anything" is no opening.
  const count = by(games, g => g.family);
  const earlier = (game: Played) => game.names.filter(n => n.at > 1 || !/^(Queen's|King's) Pawn/.test(n.name)).map(n => familyOf(n.name)).filter(f => f !== game.family).at(-1);
  const merged = by(games, g => {
    const up = count.get(g.family)!.length < MIN_GAMES ? earlier(g) : undefined;
    return up && games.filter(o => count.get(o.family)!.length < MIN_GAMES ? earlier(o) === up : o.family === up).length >= MIN_GAMES ? up : g.family;
  });
  return [...merged].flatMap(([family, list]) => apart({ family, games: list }));
}

/** Games on each side of a split. */
const MIN_SIDE = 5;
/** A split needs clear proof: with many replies to look at, one of them always looks special. */
const SPLIT_CHANCE = 0.01;
const SPLIT_RUNS = 1000;

/** Who plays one opening 300 times gets it in several lines, but not in a dozen. */
const MAX_SPLITS = 3;

/**
 * One reply of the opponent that goes really differently for this player gets a line of its own, and so does a line
 * the player chooses and that has a name: a Dragon beside a Najdorf. What is left is looked at again.
 */
function apart(group: Group, splits = 0): Group[] {
  const { games } = group, n = games.length;
  if (n < 2 * MIN_SIDE) return [group];
  const replies = new Map<string, number[]>();
  games.forEach((game, i) => {
    for (let at = 1; at <= 12 && at < game.trace.keys.length; at++) {
      const key = game.trace.keys[at]!, list = replies.get(key) ?? [];
      // A position before White's move came about by a move of Black, and the other way round.
      const theirs = (at % 2 === 0) === (game.color === "white");
      if (!theirs && !openingBook().byPosition.has(key)) continue;
      if (!list.includes(i)) replies.set(key, [...list, i]);
    }
  });
  // Several positions can hold the same games. The first one is where they part from the others.
  const seen = new Set<string>();
  const options = [...replies].filter(([, list]) => list.length >= MIN_SIDE && list.length <= n - MIN_SIDE && !seen.has(list.join()) && seen.add(list.join()));
  const all = games.map(g => troubleOf(g)), spread = deviation(all), average = mean(all);
  if (!options.length || !spread) return [group];
  const z = (values: readonly number[], list: readonly number[]) => {
    let sum = 0;
    for (const i of list) sum += values[i]!;
    return Math.abs(sum / list.length - average) / Math.sqrt(1 / list.length - 1 / n);
  };
  const best = options.map(([key, list]) => ({ key, list, z: z(all, list) })).sort((a, b) => b.z - a.z)[0]!;
  const shuffle = shuffler(), dealt = [...all];
  let beaten = 0;
  for (let run = 0; run < SPLIT_RUNS && beaten <= SPLIT_CHANCE * SPLIT_RUNS; run++) {
    shuffle(dealt);
    if (options.some(([, list]) => z(dealt, list) >= best.z - 1e-9)) beaten++;
  }
  if (beaten > SPLIT_CHANCE * SPLIT_RUNS) return [group];
  const inside = new Set(best.list);
  const line = games.filter((_, i) => inside.has(i));
  const rest = { ...group, apart: [...group.apart ?? [], ...line], games: games.filter((_, i) => !inside.has(i)) };
  const { apart: _, ...whole } = group, own = { ...whole, line: best.key, games: line };
  return splits + 1 < MAX_SPLITS ? [...apart(own, splits + 1), ...apart(rest, splits + 1)] : [own, rest];
}

/** The position all these games went through that says most, or else where most of them entered the opening. */
function start(group: Group) {
  const first = group.games[0]!, all = new Map<string, number>();
  for (const game of group.games) for (const key of new Set(game.trace.keys)) all.set(key, (all.get(key) ?? 0) + 1);
  const shared = first.names.filter(n => all.get(first.trace.keys[n.at]!) === group.games.length && familyOf(n.name) === group.family).at(-1);
  const others = (key: string) => group.apart?.some(g => g.trace.keys.includes(key));
  if (group.line) {
    const at = first.trace.keys.indexOf(group.line), { san } = replay(first.trace, at).moves.at(-1)!, more = group.apart ? ", other lines" : "";
    if (shared && shared.at >= at) return { game: first, at: shared.at, name: shared.name + more };
    return { game: first, at, name: `${group.family}: ${Math.ceil(at / 2)}${at % 2 ? "." : "..."}${san}${more}` };
  }
  if (shared) return { game: first, at: shared.at, name: others(first.trace.keys[shared.at]!) ? shared.name + ", other lines" : shared.name };
  let best = { game: first, at: first.names.find(n => familyOf(n.name) === group.family)?.at ?? 1, seen: 0 };
  for (const game of group.games) {
    const at = game.names.find(n => familyOf(n.name) === group.family)?.at;
    if (at && all.get(game.trace.keys[at]!)! > best.seen) best = { game, at, seen: all.get(game.trace.keys[at]!)! };
  }
  return { game: best.game, at: best.at, name: group.apart ? group.family + ", other lines" : group.family };
}

function bookFamilyOf(trace: OpeningTrace, at: number) {
  const line = bookLineOf(trace.keys.slice(0, at + 1));
  return line && familyId(line.family);
}

/** Scores belong to positions: the same one is worth the same in every game, so its scores are averaged. */
function valuesOf(games: readonly Played[]) {
  const seen = new Map<string, number[]>();
  for (const { trace } of games) trace.keys.forEach((key, i) => seen.set(key, [...seen.get(key) ?? [], trace.win[i]!]));
  return new Map([...seen].map(([key, values]) => [key, mean(values)]));
}

/** A slip below this is no reason to change what you play (INACCURACY_DROP_THRESHOLD). */
const LEAK_COST = 6;
/** A plain move may be this much below the engine's choice. */
const NEARLY = 3;

function replay(trace: OpeningTrace, plies: number) {
  const board = new Chess(), moves = [];
  for (const uci of trace.uci.slice(0, plies)) {
    const { san, lan } = board.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), ...(uci[4] && { promotion: uci[4] }) });
    moves.push({ san, uci: lan });
  }
  return { board, moves };
}

/** A single slip in an opening with too few games is shown when it cost this much: there is nothing else to learn from there. */
const CLEAR_COST = 12;

/**
 * What to show. "habit": only what went wrong more than once. "clear": also a single slip that cost much.
 * "any": every slip, for a weak opening. "price": the gambit itself, for one that loses.
 */
function leakOf(group: Group, values: ReadonlyMap<string, number>, show: "habit" | "clear" | "any" | "price"): OpeningLeak | null {
  type Spot = { key: string; uci: string; cost: number; weight: number; times: { game: Played; ply: number }[] };
  const choices = new Set<Spot>(), spots = new Map<string, Spot>(), reached = new Map<string, Set<Played>>(), wrong = new Map<string, { games: Set<Played>; cost: number }>();
  for (const game of group.games) game.trace.uci.forEach((uci, ply) => {
    if ((ply % 2 === 0) !== (game.color === "white")) return;
    const key = game.trace.keys[ply]!;
    reached.set(key, (reached.get(key) ?? new Set()).add(game));
    const cost = values.get(key)! - values.get(game.trace.keys[ply + 1]!)!;
    if (cost < LEAK_COST || game.trace.loss[ply]! <= 0 || (costInBook(key, uci) ?? cost) < LEAK_COST) return;
    const spot = spots.get(key + uci) ?? { key, uci, cost, weight: Math.min(40, cost) * weigh(ply), times: [] };
    spot.times.push({ game, ply });
    spots.set(key + uci, spot);
    if (game.chosen.has(ply)) { choices.add(spot); return; }
    const place = wrong.get(key) ?? { games: new Set(), cost: 0 };
    place.games.add(game);
    place.cost += spot.weight;
    wrong.set(key, place);
  });
  // A habit is a position where it went wrong in more than one game. The one that cost most in all comes first.
  // Without one, a weak opening names the move that went wrong most over all its games, in whatever position: a piece
  // that always goes to the same square, whether that is good there or not. A slip in a fine opening is no news.
  // The gambit itself is only named when the player loses with it: whoever plays it knows that it costs a pawn.
  const habit = (spot: Spot) => (wrong.get(spot.key)?.games.size ?? 0) > 1, moved = new Map<string, number>();
  for (const { uci, weight, times } of spots.values()) moved.set(uci, (moved.get(uci) ?? 0) + weight * times.length);
  const shown = (spot: Spot) => choices.has(spot) ? show === "price" || show === "any" : habit(spot) || show === "clear" && spot.cost >= CLEAR_COST || show === "any" || show === "price";
  const first = (spot: Spot) => choices.has(spot) ? show === "price" ? 2 : 0 : 1;
  const ranked = [...spots.values()].filter(shown).sort((a, b) => first(b) - first(a) || Number(habit(b)) - Number(habit(a)) ||
    (habit(a) && habit(b) ? wrong.get(b.key)!.cost - wrong.get(a.key)!.cost : moved.get(b.uci)! - moved.get(a.uci)!) ||
    b.weight * b.times.length - a.weight * a.times.length);
  for (const spot of ranked) {
    // Show it in the newest game where it can also be practised.
    const { game, ply } = spot.times.find(t => t.game.trace.moments[t.ply]) ?? spot.times[0]!;
    const { board, moves } = replay(game.trace, ply), after = values.get(game.trace.keys[ply + 1]!)!;
    const played = board.moves({ verbose: true }).find(m => m.lan === spot.uci);
    const better = played && betterMove(board, spot, after, group.games, values);
    if (!played || !better) continue;
    const momentId = game.trace.moments[ply];
    const line = (pick: "best" | "reply", from: string, first?: string) => {
      const found = [game.trace.lines[ply], ...spot.times.map(t => t.game.trace.lines[t.ply])].map(l => l?.[pick]).find(l => l?.length && (!first || l[0] === first));
      return found ? playLine(new Chess(from), found).steps.map(s => s.san) : [];
    };
    const bestLine = line("best", board.fen(), better.uci);
    return {
      ply, fen: board.fen(), moves, played: { san: played.san, uci: played.lan }, better,
      replyLine: line("reply", played.after), bestLine: bestLine.length ? bestLine : [better.san],
      reached: reached.get(spot.key)!.size, times: new Set(spot.times.map(t => t.game)).size, cost: Math.round(spot.cost), gameId: game.gameId,
      ...(momentId && { momentId }),
    };
  }
  return null;
}

/** What a move costs by the longer search the book was prepared with. Null when it was not looked at there. */
function costInBook(key: string, uci: string) {
  const known = preparedMoves()[key], win = known?.[2].find(([move]) => move === uci)?.[1] ?? known?.[1].find(([, line]) => line.split(" ")[0] === uci)?.[0];
  return known?.[0] == null || win == null ? null : (known[0] - win) * (key.split(" ")[1] === "w" ? 1 : -1);
}

function betterMove(board: Chess, spot: { key: string; uci: string }, after: number, games: readonly Played[], values: ReadonlyMap<string, number>) {
  const top = values.get(spot.key)!;
  const engine = new Map<string, number>();
  for (const { trace } of games) trace.keys.forEach((key, i) => { if (key === spot.key && trace.best[i]) engine.set(trace.best[i]!, (engine.get(trace.best[i]!) ?? 0) + 1); });
  const options = board.moves({ verbose: true }).flatMap(move => {
    if (move.lan === spot.uci) return [];
    if ((costInBook(spot.key, move.lan) ?? 0) > NEARLY + 1) return [];
    const played = values.get(positionOf(move.after)), worth = engine.has(move.lan) ? Math.min(top, played ?? top) : played;
    if (worth == null || worth < top - NEARLY || worth < after + LEAK_COST) return [];
    // Castling, taking and bringing out a piece are easy to understand and to remember.
    const home = move.color === "w" ? "1" : "8";
    const plain = move.isKingsideCastle() || move.isQueensideCastle() ? 3 : move.captured ? 2 :
      "nb".includes(move.piece) && move.from[1] === home ? 2 : "de".includes(move.to[0]!) && move.piece === "p" ? 1 : 0;
    return [{ move, score: plain + 2 * (engine.get(move.lan) ?? 0) / Math.max(1, ...engine.values()) }];
  }).sort((a, b) => b.score - a.score);
  const best = options[0]?.move;
  return best ? { san: best.san, uci: best.lan } : null;
}

const RUNS = 2000;
/**
 * How often chance alone may name an opening, for all openings of one colour together. When the points went
 * missing there too, that is a second witness and the opening needs less proof. Measured on made players (blitz, rapid,
 * bullet; one opening or twenty) with their games dealt out at random: 0 to 7 reports in 100 call an opening weak that is
 * not (more for somebody whose gambits all lose: one of them may be named by chance). A weakness that costs 20 points of win chance a game is found in 31, 44 and 67 of 100
 * reports after about 5, 10 and 14 or more games; many others are a `maybe`.
 */
const CHANCE = 0.02, CHANCE_WITH_RESULTS = 0.05;
/** This far behind the usual win chance after the opening, the games were not lost later. */
const MAX_BEHIND = 8;
/** Costs that chance alone would not explain still have to matter. */
const MIN_EXCESS = 4;

/**
 * Is any of these openings worse than the player's others? The costs are dealt out over the openings at random,
 * again and again: an opening counts only when the worst pile of a random deal is hardly ever as bad.
 * That asks the right question of small samples and of many openings at once, whatever the costs look like.
 */
export function verdicts(groups: readonly (readonly number[])[], sign: 1 | -1, limit: (group: number) => number = () => CHANCE) {
  const called = new Set<number>();
  /** How rare it is for each opening by itself, as if it were the only one looked at. */
  const alone = groups.map(() => 1);
  for (;;) {
    const open = groups.map((_, i) => i).filter(i => !called.has(i));
    const pool = open.flatMap(i => groups[i]!), spread = deviation(pool), average = mean(pool);
    const tested = open.filter(i => groups[i]!.length >= MIN_GAMES && groups[i]!.length < pool.length);
    if (!tested.length || !spread) return { called, alone };
    const z = (sum: number, n: number) => sign * (sum / n - average) / (spread * Math.sqrt(1 / n - 1 / pool.length));
    const real = tested.map(i => z(groups[i]!.reduce((a, b) => a + b, 0), groups[i]!.length));
    const shuffle = shuffler(), dealt = [...pool], runs = tested.map(() => new Float64Array(RUNS));
    for (let run = 0; run < RUNS; run++) {
      shuffle(dealt);
      let at = 0;
      tested.forEach((i, which) => {
        let sum = 0;
        for (const end = at + groups[i]!.length; at < end; at++) sum += dealt[at]!;
        runs[which]![run] = z(sum, groups[i]!.length);
      });
    }
    // How rare each pile is among piles of its own size. Four games swing further than twenty, so only that can be compared.
    const rarest = new Float64Array(RUNS).fill(1);
    tested.forEach((i, which) => {
      const sorted = runs[which]!.toSorted(), above = (value: number) => {
        let low = 0, high = RUNS;
        while (low < high) { const mid = low + high >> 1; if (sorted[mid]! < value - 1e-9) low = mid + 1; else high = mid; }
        return (RUNS - low + 1) / (RUNS + 1);
      };
      alone[i] = above(real[which]!);
      for (let run = 0; run < RUNS; run++) rarest[run] = Math.min(rarest[run]!, above(runs[which]![run]!));
    });
    // The clearest one goes out of the comparison, or it would hide the next one.
    const next = tested.sort((a, b) => alone[a]! - alone[b]!).find(i => rarest.filter(p => p <= alone[i]!).length / RUNS <= limit(i));
    if (next === undefined) return { called, alone };
    called.add(next);
  }
}

const points = (result: string) => result === "win" ? 1 : result === "draw" ? .5 : 0;
/** Points per game, and what both ratings say to expect. */
function resultsOf(games: readonly Played[]) {
  const results = games.map(g => points(g.result)), rated = games.every(g => g.myRating > 0 && g.opponentRating > 0);
  return { results, score: mean(results), expected: rated ? mean(games.map(g => 1 / (1 + 10 ** ((g.opponentRating - g.myRating) / 400)))) : null };
}
/** A gambit or first move that gives away less than this has no price worth telling. From here on it is a reason of its own, once results this bad would hardly come by chance. */
const HIGH_PRICE = 8, LOSING_CHANCE = .03;
/** How likely this few points would fall on these games, had the player's points been dealt out over all games at random. */
function unlikely(results: readonly number[], all: readonly number[]) {
  const n = results.length, sum = (list: readonly number[]) => list.reduce((a, b) => a + b, 0);
  const most = Math.ceil(sum(results)), points = Math.floor(sum(all)), choose = (n: number, k: number) => {
    let log = 0;
    for (let i = 1; i <= k; i++) log += Math.log((n - k + i) / i);
    return k < 0 || k > n ? 0 : Math.exp(log);
  };
  let chance = 0;
  for (let wins = 0; wins <= most; wins++) chance += choose(points, wins) * choose(all.length - points, n - wins) / choose(all.length, n);
  return chance;
}
/** White starts a little ahead, so Black stands this much worse after an equal opening. */
const WHITE_AHEAD = 6;
/** Points per game below what the ratings say. */
const missing = ({ score, expected }: ReturnType<typeof resultsOf>) => (expected ?? .5) - score;

export function openingReport(input: readonly OpeningGame[], selection: string): OpeningReport {
  const games = input.flatMap((game): Played[] => {
    const { trace } = game;
    if (!trace || trace.uci.length < SHORT_PLIES) return [];
    const names = namesOf(trace.keys.slice(0, 17));
    return [{ ...game, trace, names, family: names.length ? familyOf(names.at(-1)!.name) : "Rare first move",
      ...measure(trace), ...choiceOf(trace, game.color) }];
  });
  const everything = resultsOf(games).results;
  const lines = (["white", "black"] as const).flatMap(color => {
    const own = games.filter(g => g.color === color);
    const groups = groupsOf(own), values = valuesOf(own);
    const outcomes = groups.map(g => resultsOf(g.games));
    const troubles = (list: readonly Group[], shift = 0) => list.map(g => g.games.map(p => troubleOf(p) + shift));
    // Who plays the same with White every time has nothing to compare it with but their games with Black.
    const only = own.length - Math.max(...groups.map(g => g.games.length)) < MIN_SIDE, shift = color === "white" ? -WHITE_AHEAD : WHITE_AHEAD;
    const other = only ? games.filter(g => g.color !== color) : [], beside = groupsOf(other), usual = mean([...own.map(g => g.leaves), ...other.map(g => g.leaves - shift)]);
    const trouble = [...troubles(groups), ...troubles(beside, shift)];
    const bad = verdicts(trouble, 1, i => i < groups.length && missing(outcomes[i]!) >= .15 ? CHANCE_WITH_RESULTS : CHANCE), weak = bad.called;
    const rest = trouble.map((_, i) => i).filter(i => !weak.has(i));
    const strong = new Set([...verdicts(rest.map(i => trouble[i]!), -1).called].map(i => rest[i]!));
    return groups.map((group, i) => {
      const list = group.games, n = list.length, from = start(group);
      const { results, score, expected } = outcomes[i]!;
      const leaves = mean(list.map(g => g.leaves)), price = mean(list.map(g => g.price));
      const others = [...own.filter(g => !list.includes(g)), ...other];
      const lost = n >= MIN_SIDE && price >= HIGH_PRICE && unlikely(results, everything) <= LOSING_CHANCE, worse = usual - leaves - price;
      // A few games say little, so their average is pulled towards the player's usual one.
      const excess = others.length ? (mean(list.map(g => g.cost - g.price)) - mean(others.map(g => g.cost - g.price))) * n / (n + 4) : 0;
      const maybe = n >= MIN_GAMES && !weak.has(i) && bad.alone[i]! < .1 && excess >= MIN_EXCESS && worse > 0;
      const verdict: OpeningLine["verdict"] = n < MIN_GAMES ? "few"
        : lost || weak.has(i) && excess >= MIN_EXCESS && worse > 0 ? "weak"
        : strong.has(i) && -excess >= MIN_EXCESS && worse < 0 ? "strong"
        : n < MIN_SIDE || missing(outcomes[i]!) < .2 ? "fine"
        // Bad results are only bad luck when nothing points at the opening. Who stands worse than usual after ten moves
        // did not lose "later", even when that is no proof against the opening yet.
        : maybe || worse + price > MAX_BEHIND ? "few" : "unlucky";
      const line: OpeningLine = {
        id: createHash("sha256").update(color + group.family + (group.line ?? "")).digest("hex").slice(0, 12),
        name: from.name, family: bookFamilyOf(from.game.trace, from.at), color, moves: replay(from.game.trace, from.at).moves, fen: replay(from.game.trace, from.at).board.fen(), games: n,
        wins: results.filter(r => r === 1).length, draws: results.filter(r => r === .5).length, losses: results.filter(r => r === 0).length,
        score: Math.round(score * 100) / 100, expected: expected == null ? null : Math.round(expected * 100) / 100,
        leaves: Math.round(leaves), usual: Math.round(usual), verdict, leak: leakOf(group, values, lost ? "price" : verdict === "weak" ? "any" : n < MIN_GAMES ? "clear" : "habit"), gameIds: list.map(g => g.gameId),
        ...(maybe && { maybe }), ...(price >= HIGH_PRICE && { price: Math.round(price) }),
      };
      return { line, weight: excess * n + (maybe ? 1000 : 0) };
    });
  });
  const order = ["weak", "unlucky", "fine", "strong", "few"];
  return { selection, games: games.length, skipped: input.length - games.length,
    openings: lines.sort((a, b) => order.indexOf(a.line.verdict) - order.indexOf(b.line.verdict) ||
      (a.line.verdict === "few" ? b.line.games - a.line.games : 0) || b.weight - a.weight).map(l => l.line) };
}

/** Bump when a saved trace changes. The report itself is always worked out again. */
const TRACE_VERSION = "openings-v3";
export interface OpeningCache {
  readCached(key: string): Promise<unknown>;
  storeCached(key: string, value: never): Promise<unknown>;
}
/** By game, with the review it was read from: a new review replaces the old one. */
type Saved = Record<string, { of: string; trace: OpeningTrace | null }>;
type Held = { traces: Map<string, Saved[string]>; loaded?: Promise<void>; work?: Promise<unknown>; reports: Map<string, { of: string; report: OpeningReport }> };
const banks = new WeakMap<object, Held>();
/** One request may keep the bank busy this long; the page asks again for the rest. */
const SLICE_MS = 400;

async function trace(sql: RawAccess, gameId: string, pgnHash: string, color: Color, profileId: string): Promise<OpeningTrace | null> {
  const store = new BankStore(sql);
  const [game] = await sql.execute("SELECT pgn FROM games WHERE game_id=? AND pgn_hash=?", gameId, pgnHash);
  if (!game) return null;
  const moments = await store.getMomentsForReview(gameId, pgnHash, profileId);
  const scan = Object.fromEntries(await store.getEvaluations(gameId, pgnHash, profileId, "scan"));
  try {
    const sheet = buildGameSheet({ pgn: String(game.pgn), color, moments, scan, revision: pgnHash });
    // A game from a set-up position has no opening.
    return sheet && positionOf(sheet.positions[0]!.fen) === positionOf(new Chess().fen()) 
      ? traceOf(sheet, practiceFromSheet(sheet, moments, { gameId, pgnHash, profileId }).filter(isTrainableMoment)) : null;
  } catch { return null; }
}

export async function openings(sql: RawAccess, bank: object, input: { playerId: string; profileId: string; selection: string },
  disk?: OpeningCache): Promise<OpeningsReply> {
  const { playerId, profileId, selection } = input;
  const held: Held = banks.get(bank) ?? { traces: new Map(), reports: new Map() };
  banks.set(bank, held);
  const file = "openings-" + createHash("sha256").update(JSON.stringify([TRACE_VERSION, playerId, profileId])).digest("hex");
  await (held.loaded ??= (async () => {
    const saved = await disk?.readCached(file) as Saved | null | undefined;
    for (const [id, value] of Object.entries(saved ?? {}))
      if (typeof value?.of === "string" && (value.trace === null || Array.isArray(value.trace?.keys))) held.traces.set(id, value);
  })());
  // One reader at a time: two open pages share the work instead of doing it twice.
  while (held.work) await held.work;
  const run = async (): Promise<OpeningsReply> => {
    const rows = await sql.execute(`SELECT g.game_id, g.pgn_hash, g.color, g.result, g.my_rating, g.opponent_rating, r.profile_fingerprint, r.fence, r.review_committed_at
      FROM games g JOIN reviews r USING (game_id, pgn_hash)
      WHERE r.profile_id=? AND r.review_committed_at IS NOT NULL AND g.provider='chesscom' AND g.rated=1 AND g.time_class=?
      ORDER BY g.played_at DESC, g.game_id DESC LIMIT ?`, profileId, selection, MAX_GAMES);
    const keyed = rows.map(row => ({ row, key: JSON.stringify([row.pgn_hash, row.color, row.profile_fingerprint, row.fence, row.review_committed_at]) }));
    const until = Date.now() + SLICE_MS;
    let added = 0, checked = 0;
    for (const { row, key } of keyed) {
      if (held.traces.get(String(row.game_id))?.of !== key) {
        if (Date.now() > until) continue;
        held.traces.set(String(row.game_id), { of: key, trace: await trace(sql, String(row.game_id), String(row.pgn_hash), row.color as Color, profileId) });
        added++;
      }
      checked++;
    }
    const done = checked === rows.length;
    if (added && disk) await disk.storeCached(file, Object.fromEntries(held.traces) as never);
    if (!done) return { pending: true, checked, total: rows.length };
    const of = createHash("sha256").update(keyed.map(k => k.row.game_id + k.key).join()).digest("hex"), known = held.reports.get(selection);
    if (known?.of === of) return known.report;
    const report = openingReport(keyed.map(({ row }) => ({ gameId: String(row.game_id), color: row.color as Color, result: String(row.result),
      myRating: Number(row.my_rating), opponentRating: Number(row.opponent_rating), trace: held.traces.get(String(row.game_id))!.trace })), selection);
    held.reports.set(selection, { of, report });
    return report;
  };
  const work = run();
  held.work = work.catch(() => undefined);
  try { return await work; } finally { delete held.work; }
}
