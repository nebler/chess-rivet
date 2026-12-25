import { Chess, DEFAULT_POSITION, type Move } from "chess.js";
import { BLUNDER_DROP_THRESHOLD } from "../../domain/classify.ts";
import { moveFact, type GameSheet, type SheetMove, type SheetPosition } from "../../domain/game-sheet.ts";
import { factNote } from "./lesson-fact.ts";
import { namesLoss, materialWords, sheetMaterial, type MaterialFact } from "../../domain/material-fact.ts";
import { captureExchange, material, passPosition, playLine, victimSquare } from "../../domain/threats.ts";
import type { Color, ImportedGame } from "../../domain/types.ts";
import { parseClocks, PIECE_NAME } from "./decided-analyse.ts";
import { accuracy } from "./review-scoring.ts";
import type { GameReviewResult, MoveGrade, ReviewedMove } from "./review-types.ts";

/**
 * v12: every number comes from the bank's game sheet. Review no longer searches positions itself.
 * v13: a lesson no longer raises a grade; key moments are the largest losses; exact mate counts after a lesson move.
 * v14: only a tablebase-proven thrown win is graded on its own.
 * v15: a lesson's note comes from the sheet's move fact, the same one Analysis words its finding from.
 * v16: a note that says the mover loses material is written from the shared material fact, the one the
 *      Analysis headline uses; a lesson on an uncounted move is practice, not a turning point.
 */
export const REVIEW_VERSION = "review-v16";
/** An only move must leave every alternative at or below this, and at least a blunder worse. */
const ONLY_MOVE_CEILING = 20;

// A deliberately small opening book. Only exact SAN prefixes from the normal
// starting position count. A quiet move outside these lines earns no book tag.
const openings = [
  "e4 e5 Nf3 Nc6 Bb5 a6", "e4 e5 Nf3 Nc6 Bc4 Bc5", "e4 e5 Nf3 Nc6 Bc4 Nf6",
  "e4 e5 Nf3 Nc6 d4 exd4", "e4 e5 Nf3 Nf6", "e4 e5 Nc3 Nf6", "e4 e5 Bc4 Nf6",
  "e4 c5 Nf3 d6 d4 cxd4", "e4 c5 Nf3 Nc6 d4 cxd4", "e4 c5 c3 d5", "e4 c5 Nc3 Nc6",
  "e4 e6 d4 d5 Nc3", "e4 e6 d4 d5 e5", "e4 c6 d4 d5 e5", "e4 c6 d4 d5 Nc3",
  "e4 d5 exd5 Qxd5", "e4 d6 d4 Nf6", "e4 g6 d4 Bg7", "e4 Nf6 e5 Nd5",
  "d4 d5 c4 e6 Nc3 Nf6", "d4 d5 c4 c6", "d4 d5 c4 dxc4", "d4 d5 Nf3 Nf6 Bf4",
  "d4 d5 Bf4 Nf6", "d4 Nf6 c4 e6 Nc3 Bb4", "d4 Nf6 c4 g6 Nc3 Bg7", "d4 Nf6 Nf3 d5",
  "d4 f5", "c4 e5", "c4 c5", "c4 Nf6", "Nf3 d5", "Nf3 Nf6",
].map(line => line.split(" "));

/** The sheet decides what is a mistake. Review only names the moves that are fine. */
function grade(move: SheetMove, forced: boolean, book: boolean): MoveGrade {
  if (move.grade !== "ok") return move.grade;
  if (forced) return "forced";
  if (book) return "book";
  return move.matched ? "best" : "good";
}

// Follow forcing captures and checks through the first quiet move. Cap the
// gain at what survives the longer PV and settle a capture at its horizon.
function exchange(line: readonly Move[], root: Move) {
  const first = line[0]!;
  const initial = material(new Chess(root.before), first.color);
  const balance = (last: Move) => {
    if (!last.captured) return material(new Chess(last.after), first.color) - initial;
    const before = new Chess(last.before);
    const sign = last.color === first.color ? 1 : -1;
    return material(before, first.color) - initial + sign * captureExchange(before, last);
  };
  const forcing: Move[] = [];
  for (const move of line) {
    if (!move.captured && !move.san.endsWith("+") && !forcing.at(-1)?.san.endsWith("+")) break;
    forcing.push(move);
  }
  if (!forcing.length) return null;
  // A recapture on the same square can be delayed by an intervening
  // pair of quiet moves. Only count it if the piece never moved away.
  const tail = forcing.at(-1)!;
  if (tail.captured) {
    for (const move of line.slice(forcing.length)) {
      if (move.from === tail.to || move.promotion) break;
      if (!move.captured) continue;
      if (move.to === tail.to && move.color !== tail.color) forcing.push(move);
      break;
    }
  }
  const last = forcing.at(-1)!;
  const gain = Math.min(balance(last), balance(line.at(-1)!));
  if (gain <= 0) return null;
  // Cancel like-for-like trades before naming a victim. A queen swap
  // followed by a lost bishop must never read as a dropped queen.
  const won = forcing.filter(m => m.color === first.color && m.captured);
  const paid = forcing.filter(m => m.color !== first.color && m.captured);
  if (root.color !== first.color && root.captured) paid.unshift(root);
  for (const piece of paid.slice()) {
    const index = won.findIndex(m => m.captured === piece.captured);
    if (index >= 0) {
      won.splice(index, 1);
      paid.splice(paid.indexOf(piece), 1);
    }
  }
  const rook = won.find(m => m.captured === "r");
  // What the played move took affects net gain, but isn't a recapture.
  const recaptures = paid.filter(m => m !== root);
  const price = recaptures.length === 1 ? recaptures[0]?.captured : null;
  const minor = price === "b" || price === "n" ? PIECE_NAME[price] : null;
  const pawn = won.some(m => m.captured === "p");
  // Only name a rook as the price of a queen when that rook was taken
  // immediately and did not cancel against another rook in the line.
  const paidRook = line[1]?.captured === "r" && recaptures.includes(line[1]);
  return { gain, won, paid, rook, minor, pawn, paidRook };
}

// The general sentence for the shared material fact (src/domain/material-fact.ts): inventories
// compared across the played move and its reply line, like-for-like trades cancelled. The
// Analysis headline names the same pieces in the same words.
function materialNote(move: Move, before: Position, after: Position, fact: MaterialFact | null) {
  const lostWords = fact && materialWords(fact);
  if (!fact || !lostWords) return null;
  const opponent = move.color === "w" ? "b" : "w";
  const side = move.color === "w" ? "White" : "Black";
  if (fact.lost.length === 1 && fact.lost[0]!.type === "p" && fact.lost[0]!.count === 1 && !fact.won.length) {
    const captures = after.line.filter(m => m.color === opponent && m.captured === "p");
    const take = captures[0];
    if (captures.length === 1 && take) {
      const square = victimSquare(take);
      if (before.line.some(m => m.color === opponent && m.captured === "p" && victimSquare(m) === square)) return null;
      const reply = after.line[0]!;
      if (take === reply) return `${move.san} loses the pawn on ${square} to ${take.san}.`;
      return `After ${move.san}, ${reply.san} leads to ${take.san}, winning the pawn on ${square}.`;
    }
  }
  return `In this line, ${side} loses ${lostWords}.`;
}

function note(move: Move, before: Position, after: Position, board: Chess, fact: MaterialFact | null) {
  if (board.isStalemate()) return "Stalemates the opponent.";
  if (board.isThreefoldRepetition()) return "Repeats the position: the game is drawn.";
  if (board.isInsufficientMaterial()) return "Leaves too little material to checkmate.";
  if (board.isDrawByFiftyMoves()) return "Allows a draw by the 50-move rule.";
  if (before.mate && before.mate > 0) return `Misses mate in ${before.mate}.`;
  if (after.mate && after.mate > 0) {
    const chance = move.color === "w" ? before.white : 100 - before.white;
    const prefix = chance < BLUNDER_DROP_THRESHOLD ? "Already lost. This allows" : "Allows";
    return `${prefix} mate in ${after.mate}.`;
  }
  const best = before.line[0]!, reply = after.line[0];
  if (!reply) return null;

  // A small capture can be incidental to a much larger tactical loss.
  const swing = Math.abs(before.cp - after.cp);
  const significant = (value: number) => value * 3 >= swing;
  const alsoTaken = best.captured === move.captured || after.line.some(m =>
    m.color === move.color && m.captured === best.captured && victimSquare(m) === victimSquare(best));
  const considerBest = best.san.endsWith("+") || (best.captured && !alsoTaken);
  const missed = considerBest ? exchange(before.line, best) : null;
  // Include what the played move took. Giving up a bishop to take a bishop
  // is an even trade, even when the reply itself has no recapture.
  const lost = exchange(after.line, move);
  // An immediate recapture can erase the promotion. In that case keep
  // the explanation of the exchange instead of naming a temporary piece.
  const promotion = after.line.find((m, i) => m.color === reply.color && m.promotion && after.line[i + 1]?.to !== m.to);
  if (promotion?.promotion) {
    const trade = reply.captured === "q" && lost?.paidRook ? `${reply.san} wins the queen for a rook. ` : "";
    const side = reply.color === "w" ? "White" : "Black";
    return `${trade}${side} can promote to a ${PIECE_NAME[promotion.promotion]} with ${promotion.san}.`;
  }
  // A check can pick up a pawn en route to a much bigger prize.
  if (missed && !missed.paid.length && best.san.endsWith("+")) {
    for (const [piece, value] of [["q", 900], ["r", 500], ["b", 300], ["n", 300]] as const) {
      const prize = missed.won.find(m => m.captured === piece);
      if (!prize) continue;
      if (prize === best || missed.gain < value || !significant(value) ||
          move.captured === piece || after.line.some(m => m.color === move.color && m.captured === piece && m.to === prize.to)) break;
      const hangs = reply.to === move.to && reply.captured === move.piece && lost?.won.includes(reply) &&
        captureExchange(new Chess(move.after), reply) > 0;
      const consequence = hangs ? ` ${reply.san} takes the ${PIECE_NAME[move.piece]}.` : "";
      return `Misses ${best.san}, which wins the ${PIECE_NAME[piece]} on ${prize.to}.${consequence}`;
    }
  }
  const winsQueen = best.captured === "q" && missed?.won.includes(best);
  if (missed && best.captured && !alsoTaken && (!lost || missed.gain > lost.gain || winsQueen)) {
    const { gain, won, rook, minor, pawn } = missed;
    if (winsQueen && missed.paidRook && significant(900)) return `Misses ${best.san}, winning the queen for a rook.`;
    if (gain === 100 && pawn && before.line[1]?.captured && significant(100)) return `Misses ${best.san}, winning a pawn after the trades.`;
    if (rook && minor && gain >= 200 && significant(500)) {
      return `Misses ${best.san}, winning a rook${pawn ? " and a pawn" : ""} for a ${minor}.`;
    }
    const taken = captureExchange(new Chess(move.before), best);
    if (won.includes(best) && taken > 0 && significant(Math.min(taken, gain))) {
      return `Misses ${best.san}, taking the ${PIECE_NAME[best.captured]} on ${victimSquare(best)}.`;
    }
  }
  // From here on the note says what the mover loses. It names a piece only when that piece is the
  // biggest loss in the shared fact (namesLoss). Otherwise the general sentence, written from the
  // same fact, follows (materialNote), and with no fact the note names no material at all.
  if (!lost || !fact) return null;
  const { won, rook, minor, gain, pawn } = lost;
  const minorType = minor === "bishop" ? "b" : minor === "knight" ? "n" : null;
  if (rook && minor && namesLoss(fact, "r", minorType, pawn) && significant(500) && (gain >= 200 || (gain === 100 && move.captured === "p"))) {
    return `Loses the rook on ${rook.to}${pawn ? " and a pawn" : ""} for a ${minor} after ${reply.san}.`;
  }
  if (!reply.captured || !won.includes(reply)) return null;
  const taken = captureExchange(new Chess(move.after), reply);
  // A truncated line may end before a foreseeable recapture. Don't
  // describe the rook as lost outright if only the exchange is certain.
  if (taken <= 0 || (reply.captured === "r" && taken < 500)) return null;
  if (reply.captured === "q" && lost.paidRook && significant(900) && namesLoss(fact, "q", "r")) return `${reply.san} wins the queen for a rook.`;
  if (!significant(Math.min(taken, gain)) || !namesLoss(fact, reply.captured)) return null;
  const square = victimSquare(reply);
  if (before.line.some(m => m.color === reply.color && m.captured === reply.captured && victimSquare(m) === square)) return null;
  const target = `the ${PIECE_NAME[reply.captured]} on ${square}`;
  const prior = passPosition(new Chess(move.before));
  if (prior?.moves({ verbose: true, square: reply.from }).some(m => m.lan === reply.lan && m.captured === reply.captured)) {
    return `Doesn't save ${target} from ${reply.san}.`;
  }
  return `Loses ${target} to ${reply.san}.`;
}

interface Position {
  cp: number;
  mate: number | null | undefined;
  white: number;
  label: string;
  line: Move[];
}

/** Read one sheet position: the score from White's side and its line as moves. */
function position(board: Chess, sheet: SheetPosition): Position {
  const terminal = board.isGameOver();
  const sign = board.turn() === "w" ? 1 : -1;
  const cp = sign * sheet.cp;
  const pawns = (cp / 100).toFixed(1);
  const line = terminal ? [] : playLine(board, sheet.pv).moves;
  if (!terminal && !line.length) throw new Error("This game's saved check has no move for one position.");
  return {
    cp, white: sheet.white, line, mate: sheet.mate,
    label: sheet.mate != null ? `${cp < 0 ? "-" : ""}M${Math.abs(sheet.mate)}`
      : Number(pawns) === 0 ? "0.0" : cp > 0 ? "+" + pawns : pawns,
  };
}

export function openingOf(game: ImportedGame) {
  return game.opening && game.opening !== "Unknown opening" ? game.opening : null;
}

export function ratingOf(value: number) {
  return value > 0 ? value : null;
}

export interface ReviewOptions {
  readonly progress?: (done: number, total: number) => void;
  /**
   * The mover's win chance after their best move other than `best`. It only
   * decides the "only move" tag; no win chance or grade depends on it.
   */
  readonly alternative?: (fen: string, best: string) => Promise<number | null>;
  /**
   * Answers already known, by `onlyMoveKey`. Read before asking, and filled with every new answer.
   * The answer depends on the position, the move and the win chance alone, so it outlives a review version.
   */
  readonly onlyMoves?: Map<string, boolean>;
}

export function onlyMoveKey(fen: string, best: string, before: number) {
  return `${fen}|${best}|${before}`;
}

/** Tell the whole game from the bank's sheet. Every win chance, loss and mistake grade is the sheet's. */
export async function reviewGame(game: ImportedGame, sheet: GameSheet, options: ReviewOptions = {}): Promise<GameReviewResult> {
  const pgn = new Chess();
  pgn.loadPgn(game.pgn);
  const history = pgn.history({ verbose: true });
  if (!history.length) throw new Error("This game has no moves to review.");
  if (sheet.moves.length !== history.length) throw new Error("This game's saved check is for a different game.");
  const headers = pgn.getHeaders();
  // Key by full FEN (including move number) so a missing clock cannot shift every later time.
  const clocks = new Map(pgn.getComments().map(({ fen, comment }) => [fen, parseClocks(comment)[0]]));
  const moves: ReviewedMove[] = [];
  let book = history[0]!.before === DEFAULT_POSITION ? openings : [];
  options.progress?.(0, history.length);
  let before = position(new Chess(history[0]!.before), sheet.positions[0]!);
  for (const [ply, move] of history.entries()) {
    const scored = sheet.moves[ply]!;
    // At the last position retain the PGN's history for threefold repetition.
    const board = ply === history.length - 1 ? pgn : new Chess(move.after);
    const after = position(board, sheet.positions[ply + 1]!);
    const color = scored.color;
    // None where the rules say draw (fifty moves, too few pieces) and the two played on.
    const best = before.line[0];
    const { matched, loss, missedMate } = scored;
    // Every marked move shows what came next: any grade below good, and any move chosen for practice.
    const reply = scored.grade !== "ok" || scored.practice ? after.line[0] : undefined;
    book = book.filter(line => line[ply] === move.san);
    // Only award the tag for finding the unique move. With several legal
    // choices the runner-up must lose badly, not just be somewhat worse.
    let forced = false;
    if (matched && scored.grade === "ok") {
      const choices = new Chess(move.before).moves().length;
      if (choices === 1) forced = true;
      else if (scored.before >= ONLY_MOVE_CEILING + BLUNDER_DROP_THRESHOLD) {
        const key = onlyMoveKey(move.before, move.lan, scored.before);
        const known = options.onlyMoves?.get(key);
        const second = known === undefined && options.alternative ? await options.alternative(move.before, move.lan) : null;
        // No answer (the engine was unavailable) leaves the tag unknown: the move stays "best".
        forced = known ?? (second !== null && second <= ONLY_MOVE_CEILING && scored.before - second >= BLUNDER_DROP_THRESHOLD);
        if (known === undefined && second !== null) options.onlyMoves?.set(key, forced);
      }
    }
    const moveGrade = grade(scored, forced, book.length > 0);
    let explanation: string | null = null;
    let cost: MaterialFact | null | undefined;
    if (best && (moveGrade === "mistake" || moveGrade === "blunder" || moveGrade === "missed-win")) {
      const ownerChance = (p: Position) => game.color === "white" ? p.white : 100 - p.white;
      const fallback = `Your win chance was ${ownerChance(before)}% with ${best.san} and ${ownerChance(after)}% after ${move.san}.`;
      cost = sheetMaterial(sheet, ply);
      explanation = note(move, before, after, board, cost) ?? materialNote(move, before, after, cost) ?? fallback;
      if (explanation === moves.at(-2)?.note || explanation === moves.at(-1)?.note) {
        if (missedMate) explanation = `Misses mate in ${before.mate} with ${best.san}.`;
        else if (explanation !== fallback) explanation = fallback;
        else explanation = `${best.san} was best, with ${ownerChance(before)}% for you instead of ${ownerChance(after)}%.`;
      }
    } else if (best) {
      // Chosen for practice without being a counted mistake. Say what the better move did.
      const fact = moveFact(sheet, ply);
      if (fact) explanation = factNote(fact, { moveNumber: scored.moveNumber, san: move.san, best: best.san, before: scored.before, after: scored.after });
    }
    moves.push({
      ply, moveNumber: scored.moveNumber, color, san: move.san, uci: move.lan,
      from: move.from, to: move.to, fenBefore: move.before, fenAfter: move.after,
      whiteBefore: before.white, whiteAfter: after.white, evalAfter: after.label, loss,
      grade: moveGrade,
      best: matched || !best ? null : { san: best.san, uci: best.lan, from: best.from, to: best.to },
      bestLine: before.line.map(m => m.san),
      reply: reply ? { san: reply.san, uci: reply.lan, from: reply.from, to: reply.to } : null,
      replyLine: reply ? after.line.map(m => m.san) : [],
      note: explanation,
      ...(cost !== undefined && { material: cost }),
      clock: clocks.get(move.after) ?? null,
      lesson: scored.practice,
    });
    before = after;
    options.progress?.(ply + 1, history.length);
  }

  function side(color: Color): GameReviewResult["white"] {
    const counts: Record<MoveGrade, number> = {
      book: 0, forced: 0, best: 0, good: 0, inaccuracy: 0, mistake: 0, blunder: 0, "missed-win": 0,
    };
    for (const move of moves) if (move.color === color) counts[move.grade]++;
    const name = color === "white" ? headers.White : headers.Black;
    return {
      name: name && name !== "?" ? name : game.color === color ? "You" : game.opponent,
      rating: ratingOf(game.color === color ? game.myRating : game.opponentRating),
      accuracy: accuracy(moves, color), estimatedRating: null, counts,
    };
  }

  return {
    version: REVIEW_VERSION, gameId: game.gameId, ownerColor: game.color, result: game.result,
    white: side("white"), black: side("black"), opening: openingOf(game), termination: game.termination, moves,
    // "Biggest" is the sheet's ranking by loss and nothing else. The move to open on is `summary.primary`.
    keyMoments: sheet.summary.ranked.slice(0, 3),
    summary: sheet.summary,
  };
}
