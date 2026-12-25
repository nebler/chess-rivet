import { Chess } from "chess.js";
import type { ChessComRawGame } from "../../src/import/chesscom.ts";

/** Games as the public Chess.com API sends them, one of every kind that is not a plain rated blitz game. All of them are made up. */
export interface OddOptions {
  id: string;
  moves?: string;
  /** What the API says about the player and about the opponent. */
  mine: string; theirs: string;
  color?: "white" | "black";
  timeControl?: string; timeClass?: string;
  rated?: boolean; rules?: string;
  opponent?: string;
  /** Seconds left after each half-move, made up evenly from the time control. */
  clocks?: boolean | readonly number[];
  eco?: string | null;
  ratings?: readonly [number, number] | null;
  headers?: Record<string, string>;
  daysAgo?: number;
}

const START = 1_796_000_000;

export function clockText(seconds: number) {
  const tenths = Math.max(0, Math.round(seconds * 10)), s = Math.floor(tenths / 10);
  return `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}${tenths % 10 ? "." + tenths % 10 : ""}`;
}

export function rawGame(player: string, o: OddOptions): ChessComRawGame {
  const { color = "white", timeControl = "180+2", timeClass = "blitz", opponent = "guest", clocks = true, eco = "Italian-Game", ratings = [820, 835] } = o;
  const fen = o.headers?.FEN, sans = o.moves?.split(" ").filter(Boolean) ?? [];
  const [base, bonus] = timeControl.includes("/") ? [Number(timeControl.split("/")[1]), 0] : timeControl.split("+").map(Number) as [number, number?];
  const left = [base, base];
  const first = fen ? Number(fen.split(" ")[5]) || 1 : 1, black = fen?.split(" ")[1] === "b" ? 1 : 0;
  const body = sans.map((san, i) => {
    const ply = i + black, side = ply % 2;
    left[side] = Array.isArray(clocks) ? clocks[i]! : left[side]! - Math.min(4, base / 50) + (bonus ?? 0);
    const number = first + Math.floor(ply / 2);
    return `${side ? `${number}...` : `${number}.`} ${san}${clocks ? ` {[%clk ${clockText(left[side]!)}]}` : ""}`;
  }).join(" ");
  const won = o.mine === "win" ? color : o.theirs === "win" ? (color === "white" ? "black" : "white") : null;
  const result = won === "white" ? "1-0" : won === "black" ? "0-1" : "1/2-1/2";
  const headers = {
    Event: timeClass === "daily" ? "Let's Play!" : "Live Chess", Site: "Chess.com",
    White: color === "white" ? player : opponent, Black: color === "white" ? opponent : player, Result: result,
    ...(eco && { ECO: "C50", ECOUrl: `https://www.chess.com/openings/${eco}` }), TimeControl: timeControl, ...o.headers,
  };
  const pgn = Object.entries(headers).map(([key, value]) => `[${key} "${value}"]`).join("\n") + `\n\n${body}${body ? " " : ""}${result}\n`;
  const me = { username: player, ...(ratings && { rating: ratings[0] }), result: o.mine };
  const them = { username: opponent, ...(ratings && { rating: ratings[1] }), result: o.theirs };
  return {
    url: `https://www.chess.com/game/${timeClass === "daily" ? "daily" : "live"}/${o.id}`, pgn, end_time: START - (o.daysAgo ?? 0) * 86_400,
    time_control: timeControl, time_class: timeClass, rated: o.rated ?? true, rules: o.rules ?? "chess",
    white: color === "white" ? me : them, black: color === "white" ? them : me,
  } as ChessComRawGame;
}

const long = new Map<number, string>();
/** A legal game of this many half-moves in which nothing is ever taken, repeated or drawn. */
export function longGame(plies: number) {
  if (long.has(plies)) return long.get(plies)!;
  // Only the position is kept, because chess.js gets slow with a long history. So repetitions are counted here.
  let board = new Chess(), seed = 11;
  const random = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n, seen = new Set<string>(), sans: string[] = [];
  while (sans.length < plies) {
    const quiet = board.moves({ verbose: true }).filter(m => !m.captured && !m.promotion && !m.san.includes("+") && !seen.has(m.after.split(" ")[0]!));
    // The pawns last to the end: fifty moves never pass without one.
    const pawns = quiet.filter(m => m.piece === "p"), rest = quiet.filter(m => m.piece !== "p");
    const from = sans.length % (plies < 200 ? 30 : 60) === 0 && pawns.length || !rest.length ? pawns : rest;
    const move = from[random(from.length)]!;
    sans.push(move.san);
    seen.add(move.after.split(" ")[0]!);
    board = new Chess(move.after);
  }
  long.set(plies, sans.join(" "));
  return sans.join(" ");
}

const ITALIAN = "e4 e5 Nf3 Nc6 Bc4 Nf6 d3 Bc5 O-O d6 c3 O-O h3 a6 Bb3 Ba7 Re1 h6 Nbd2 Re8 Nf1 Be6";
const AHEAD = "e4 e5 Nf3 Nc6 Bc4 Nd4 Nxe5 Qg5 Nxf7 Qxg2 Rf1 Qxe4+ Be2 d6 Nxh8 Be6 d3 Qe5 c3 O-O-O cxd4 Qa5+ Bd2 Qb6 Bc3 Nf6";
const FOOLS = "f3 e5 g4 Qh4#";
const STALEMATE = "e3 a5 Qh5 Ra6 Qxa5 h5 h4 Rah6 Qxc7 f6 Qxd7+ Kf7 Qxb7 Qd3 Qxb8 Qh7 Qxc8 Kg6 Qe6";
const REPETITION = "e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7 Re1 b5 Bb3 d6 Ng5 O-O Nf3 Bg4 Bd5 Qd7 Bb3 Qd8 Bd5 Qd7 Bb3 Qd8";
const START_960 = "bqnrkbrn/pppppppp/8/8/8/8/PPPPPPPP/BQNRKBRN w GDgd - 0 1";

/** What each game is, the game itself, and whether it is one the app can work with. */
export function oddGames(player: string): { what: string; raw: ChessComRawGame; left?: string }[] {
  const g = (what: string, o: Omit<OddOptions, "id">, left?: string) => ({ what, o, left });
  const list = [
    g("bullet, lost on time while far ahead", { moves: AHEAD, mine: "timeout", theirs: "win", timeControl: "60", timeClass: "bullet" }),
    g("bullet with an increment", { moves: ITALIAN, mine: "resigned", theirs: "win", timeControl: "120+1", timeClass: "bullet", color: "black" }),
    g("timeout against a bare king", { moves: ITALIAN, mine: "timevsinsufficient", theirs: "timevsinsufficient" }),
    g("stalemate", { moves: STALEMATE, mine: "stalemate", theirs: "stalemate" }),
    g("agreed draw, rapid", { moves: ITALIAN, mine: "agreed", theirs: "agreed", timeControl: "900+10", timeClass: "rapid" }),
    g("repetition", { moves: REPETITION, mine: "repetition", theirs: "repetition", color: "black" }),
    g("50 moves", { moves: longGame(150), mine: "50move", theirs: "50move", timeControl: "600", timeClass: "rapid" }),
    g("200 moves", { moves: longGame(400), mine: "insufficient", theirs: "insufficient", timeControl: "600+5", timeClass: "rapid" }),
    g("daily, one day a move", { moves: ITALIAN, mine: "win", theirs: "timeout", timeControl: "1/86400", timeClass: "daily" }),
    g("daily, mated", { moves: FOOLS, mine: "checkmated", theirs: "win", timeControl: "1/259200", timeClass: "daily", clocks: false }),
    g("one move", { moves: "e4", mine: "win", theirs: "abandoned" }),
    g("no move at all", { moves: "", mine: "abandoned", theirs: "win" }, "unplayed"),
    g("no clocks", { moves: ITALIAN, mine: "win", theirs: "resigned", clocks: false }),
    g("no ratings", { moves: ITALIAN, mine: "win", theirs: "resigned", ratings: null }),
    g("no opening name", { moves: ITALIAN, mine: "win", theirs: "resigned", eco: null }),
    g("unrated against a bot", { moves: FOOLS, mine: "checkmated", theirs: "win", rated: false, opponent: "Martin-BOT", ratings: [820, 250] }),
    g("custom position", { moves: "Kd2 Kd7 Kd3 Kd6 Kd4 Ke6 Kc5 f5 a4", mine: "win", theirs: "resigned", rated: false, eco: null,
      headers: { SetUp: "1", FEN: "4k3/5p2/8/8/8/8/P7/4K3 w - - 0 1" } }),
    g("custom position, black to move", { moves: "Kd7 Kd2 Kd6 Kd3", mine: "win", theirs: "resigned", rated: false, eco: null, color: "black",
      headers: { SetUp: "1", FEN: "4k3/5p2/8/8/8/8/P7/4K3 b - - 0 30" } }),
    g("odd name", { moves: ITALIAN, mine: "win", theirs: "resigned", opponent: "__A-very_LONG-name-with_UNDERSCORES-and-Hyphens-0123456789__" }),
    g("chess960", { moves: "c4 c5", mine: "win", theirs: "resigned", rules: "chess960", eco: null,
      headers: { SetUp: "1", FEN: START_960, Variant: "Chess960" } }, "chess960"),
    g("daily chess960", { moves: "c4 c5", mine: "win", theirs: "timeout", rules: "chess960", eco: null, timeControl: "1/86400", timeClass: "daily",
      headers: { SetUp: "1", FEN: START_960, Variant: "Chess960" } }, "chess960"),
    g("crazyhouse", { moves: "e4 d5 exd5 Qxd5", mine: "win", theirs: "resigned", rules: "crazyhouse", headers: { Variant: "Crazyhouse" } }, "crazyhouse"),
    g("king of the hill", { moves: "e4 e5", mine: "win", theirs: "kingofthehill", rules: "kingofthehill", headers: { Variant: "King of the Hill" } }, "kingofthehill"),
    g("three checks", { moves: "e4 e5", mine: "threecheck", theirs: "win", rules: "threecheck", headers: { Variant: "Three-check" } }, "threecheck"),
    g("bughouse", { moves: "e4 e5", mine: "bughousepartnerlose", theirs: "win", rules: "bughouse", headers: { Variant: "Bughouse" } }, "bughouse"),
    // The rules say chess and the game says otherwise.
    g("chess960 under the name of chess", { moves: "c4 c5", mine: "win", theirs: "resigned", eco: null,
      headers: { SetUp: "1", FEN: START_960, Variant: "Chess960" } }, "chess960"),
  ];
  return list.map(({ what, o, left }, i) => ({ what, raw: rawGame(player, { ...o, id: `${9000 + i}`, daysAgo: i }), ...(left && { left }) }));
}
