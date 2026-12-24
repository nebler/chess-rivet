import { createHash } from "node:crypto";
import { Chess } from "chess.js";
import { captureExchange, victimSquare } from "../../domain/threats.ts";
import type { GameRecord } from "../../domain/types.ts";
import { readCached, storeCached } from "./game-cache.ts";
import type { GameReviewResult, ReviewedMove, ReviewState } from "./review-types.ts";

/** A position right after the owner's move, for the danger check. */
export interface WallCheck {
  /** Half-moves played when the board is shown. */
  readonly at: number;
  /** The reply that takes something for free, or null when nothing can be taken for free. */
  readonly takes: { readonly uci: string; readonly san: string; readonly square: string } | null;
}

/** One finished review, small enough to send every game at once. */
export interface WallGame {
  readonly id: string;
  readonly playedAt: number;
  readonly opponent: string;
  readonly color: "white" | "black";
  readonly result: "win" | "loss" | "draw";
  readonly timeClass: string | null;
  /** The position the game started from. */
  readonly fen: string;
  /** Every move in UCI, separated by spaces. */
  readonly moves: string;
  /** Every move in SAN, separated by spaces. */
  readonly sans: string;
  /** The owner's win chance (0–100) after 0, 1, 2… half-moves. */
  readonly win: readonly number[];
  /** Half-moves played after each of the owner's blunders, and after each other mistake. */
  readonly blunders: readonly number[];
  readonly mistakes: readonly number[];
  readonly checks: readonly WallCheck[];
}

export interface WallIndex {
  readonly games: readonly WallGame[];
  /** Imported games, including those still being checked. */
  readonly total: number;
  /** Games whose `checks` are still being worked out. Their boards are complete. Ask again soon. */
  readonly checking?: number;
}

/** Early moves have nothing hanging and make a dull question. */
const FIRST_CHECK = 7;
const SAFE_PER_GAME = 3;
/** Finding the checks of one game takes about 20 ms. A page waits this long for them, then gets its boards. */
const CHECKS_BUDGET_MS = 250;
/** Bump when the rules above or the shape of WallGame change, so saved answers are worked out again. */
const WALL_VERSION = 2;

/**
 * Both sources must agree before a position is used. In danger: the review counted material lost on
 * a reply that captures, and both the exchange on that square and the whole line come out at least
 * a rook for a minor piece ahead.
 * Safe: the review found no loss, some capture is possible (so the board has to be read), and no
 * exchange wins even a pawn.
 */
export function dangerCheck(move: ReviewedMove): WallCheck | null {
  if (move.ply < FIRST_CHECK) return null;
  const at = move.ply + 1;
  if (move.reply && move.material && move.material.net >= 2 && (move.grade === "blunder" || move.grade === "mistake")) {
    const board = new Chess(move.fenAfter);
    const reply = board.moves({ verbose: true }).find(m => m.lan === move.reply!.uci);
    if (!reply?.captured || reply.captured === "p" || captureExchange(board, reply) < 200) return null;
    return { at, takes: { uci: move.reply.uci, san: move.reply.san, square: victimSquare(reply) } };
  }
  if (move.loss > 2 || !["best", "good", "forced"].includes(move.grade)) return null;
  const board = new Chess(move.fenAfter);
  let any = false;
  for (const capture of captures(board)) {
    if (captureExchange(board, capture) > 0) return null;
    any = true;
  }
  return any ? { at, takes: null } : null;
}

/** Every legal capture, the most valuable piece first. Asking only the pieces that attack something
 * is several times cheaper than making every move of the position. */
function* captures(board: Chess) {
  const turn = board.turn();
  if (board.fen().split(" ")[3] !== "-") {
    yield* board.moves({ verbose: true }).filter(m => m.captured);
    return;
  }
  const targets = board.board().flat().filter(p => p !== null && p.color !== turn && p.type !== "k");
  for (const { square } of targets.sort((a, b) => ORDER.indexOf(a!.type) - ORDER.indexOf(b!.type)).map(p => p!)) {
    for (const from of board.attackers(square, turn)) {
      yield* board.moves({ square: from, verbose: true }).filter(m => m.to === square);
    }
  }
}
const ORDER = "qrbnp";

/** Every danger, and up to three safe positions from different parts of the game. */
function checksOf(own: readonly ReviewedMove[]): WallCheck[] {
  const checks: WallCheck[] = [];
  let safe = 0;
  // A fixed scramble, so the same game always gives the same three.
  for (const move of own.toSorted((a, b) => (a.ply * 37) % 101 - (b.ply * 37) % 101)) {
    if (safe >= SAFE_PER_GAME && !move.reply) continue;
    const check = dangerCheck(move);
    if (!check || (!check.takes && ++safe > SAFE_PER_GAME)) continue;
    checks.push(check);
  }
  return checks.sort((a, b) => a.at - b.at);
}

/** Everything but the checks, which is most of the work and only used by the danger check. */
function boardsOf(game: Pick<GameRecord, "playedAt" | "opponent" | "timeClass">, review: GameReviewResult): WallGame | null {
  const first = review.moves[0];
  if (!first) return null;
  const mine = (white: number) => Math.round(review.ownerColor === "white" ? white : 100 - white);
  const own = review.moves.filter(m => m.color === review.ownerColor);
  return {
    id: review.gameId, playedAt: game.playedAt, opponent: game.opponent, timeClass: game.timeClass ?? null,
    color: review.ownerColor, result: review.result, fen: first.fenBefore,
    moves: review.moves.map(m => m.uci).join(" "),
    sans: review.moves.map(m => m.san).join(" "),
    win: [mine(first.whiteBefore), ...review.moves.map(m => mine(m.whiteAfter))],
    blunders: own.filter(m => m.grade === "blunder").map(m => m.ply + 1),
    mistakes: own.filter(m => m.grade === "mistake" || m.grade === "missed-win").map(m => m.ply + 1),
    checks: [],
  };
}

export function wallGame(...[game, review]: Parameters<typeof boardsOf>): WallGame | null {
  const boards = boardsOf(game, review);
  return boards && { ...boards, checks: checksOf(review.moves.filter(m => m.color === review.ownerColor)) };
}

/** What the game list holds of a review. */
type Held = Omit<GameReviewResult, "moves">;
interface WallSource { readonly game: GameRecord; readonly held: Held; readonly review: GameReviewResult }

// A held review is replaced, never edited, so it is a safe key.
const built = new WeakMap<Held, WallGame | null>();

const wallKey = (review: Held) => "review/wall-" + createHash("sha256")
  .update(JSON.stringify([WALL_VERSION, review.version, review.gameId, review.ownerColor, review.summary.revision])).digest("hex");

async function make({ game, held, review }: WallSource) {
  const wall = wallGame(game, review);
  built.set(held, wall);
  if (wall) await storeCached(wallKey(held), wall);
  // The same process answers moves and practice. Let it, between games.
  await new Promise(resolve => setImmediate(resolve));
  return wall;
}

const making = new WeakSet<Held>();
async function makeAll(late: readonly WallSource[]) {
  for (const source of late) {
    if (making.has(source.held)) continue;
    making.add(source.held);
    await make(source).catch(error => {
      console.error("chess-rivet: no danger checks for one game:", error);
      built.set(source.held, boardsOf(source.game, source.review));
    });
  }
}

export async function wallIndex(
  entries: readonly { game: GameRecord; state: Exclude<ReviewState, { state: "done" }> | { state: "done"; result: Held } | null }[],
  whole: (game: GameRecord, held: Held) => Promise<GameReviewResult | null>,
): Promise<WallIndex> {
  const games: WallGame[] = [];
  const late: WallSource[] = [];
  const until = performance.now() + CHECKS_BUDGET_MS;
  for (const { game, state } of entries) {
    if (state?.state !== "done") continue;
    const held = state.result;
    let wall = built.get(held);
    if (wall === undefined) {
      const saved = await readCached<WallGame>(wallKey(held));
      if (saved) built.set(held, wall = saved);
      else {
        const review = await whole(game, held);
        if (!review) continue;
        const source = { game, held, review };
        if (performance.now() < until) wall = await make(source);
        else {
          late.push(source);
          wall = boardsOf(game, review);
        }
      }
    }
    if (wall) games.push(wall);
  }
  void makeAll(late);
  return { games, total: entries.length, ...(late.length && { checking: late.length }) };
}
