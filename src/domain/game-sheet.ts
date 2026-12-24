import { Chess } from "chess.js";
import { BLUNDER_DROP_THRESHOLD, MISTAKE_DROP_THRESHOLD, mateDistance } from "./classify.ts";
import { terminalScore, winPercent } from "./threats.ts";
import type { Color, MomentRecord, PositionEvaluation } from "./types.ts";

/**
 * One game, one story.
 *
 * The bank reviews each game once: a scan of every position plus a deeper
 * confirmation of its lessons. This sheet is the only reading of that work.
 * Games, the game report, Review and all three Analysis views take the move,
 * the win chance, the mistake count and the move to open on from here and
 * never search or rank again.
 *
 * Three sets, each inside the next:
 * - turning points: counted moves the bank also chose as lessons. They lead every page.
 * - counted moves: mistake, blunder, missed win. They are what "N mistakes" counts.
 * - practice: every bank lesson, counted or not. An inaccuracy can be practised, never counted,
 *   and never a turning point.
 */

export const INACCURACY_DROP_THRESHOLD = 6;

export type SheetGrade = "ok" | "inaccuracy" | "mistake" | "blunder" | "missed-win";
export type CountedGrade = Exclude<SheetGrade, "ok" | "inaccuracy">;

/** The grades every page counts and steps through. An inaccuracy is marked but never counted. */
export function isCounted(grade: string): grade is CountedGrade {
  return grade === "mistake" || grade === "blunder" || grade === "missed-win";
}

export interface SheetPosition {
  readonly fen: string;
  /** White's win chance, a whole number 0–100. */
  readonly white: number;
  /** Centipawns and mate distance from the side to move. */
  readonly cp: number;
  readonly mate: number | null;
  readonly pv: readonly string[];
  /** Scored by the bank's deeper confirmation search, not only the scan. */
  readonly confirmed: boolean;
}

export interface SheetMove {
  /** 0-based half-move index. */
  readonly ply: number;
  readonly moveNumber: number;
  readonly color: Color;
  readonly san: string;
  readonly uci: string;
  /** The mover's win chance before and after the move. */
  readonly before: number;
  readonly after: number;
  /** Win chance the mover gave up; 0 when the move is the engine's choice. */
  readonly loss: number;
  readonly matched: boolean;
  /** Passed over a mate in three or fewer without keeping one. */
  readonly missedMate: boolean;
  /** The grade comes from the move alone. Being chosen for practice never changes it. */
  readonly grade: SheetGrade;
  /** Chosen for practice: one of the bank's confirmed lessons for this game. Says nothing about the grade. */
  readonly practice: boolean;
  /**
   * A turning point: chosen for practice AND counted (mistake, blunder or missed win).
   * Never an inaccuracy or a good move: those are not mistakes, so they cannot decide a game.
   */
  readonly turningPoint: boolean;
}

export interface SummaryMove {
  readonly ply: number;
  readonly moveNumber: number;
  readonly san: string;
  /** The owner's win chance before and after the move. */
  readonly before: number;
  readonly after: number;
  readonly grade: CountedGrade;
}

/** The facts every route repeats about a game. Two routes agree when these are equal. */
export interface GameSummary {
  /** The bank review these numbers come from. */
  readonly revision: string;
  /** The owner's counted moves: mistake, blunder or missed win. Never an inaccuracy. */
  readonly mistakes: number;
  readonly blunders: number;
  /** Those moves in game order. */
  readonly moves: readonly SummaryMove[];
  /**
   * The turning points in game order: the bank's lessons that are also counted moves.
   * Always among `moves`. A lesson on an inaccuracy or a good move is in `practice` only.
   */
  readonly turningPoints: readonly number[];
  /** The same plies ranked: the larger loss first, then the earlier move. */
  readonly lessons: readonly number[];
  /**
   * The lessons again, in the same ranked order, with their grade. Always a counted grade since
   * story-v17; the type stays wide because summaries saved before that can hold "ok" or "inaccuracy".
   */
  readonly lessonMoves: readonly (Omit<SummaryMove, "grade"> & { readonly grade: SheetGrade })[];
  /**
   * Every ply the bank chose for practice, in game order: the turning points plus any lesson on an
   * uncounted move. Always sent since story-v17; optional only for summaries saved before it.
   */
  readonly practice?: readonly number[];
  /** The lesson every page opens on: `lessons[0]`, or null when the game has no turning point. */
  readonly primary: number | null;
  /** The counted moves by loss, largest first, then the earlier move. "Biggest" means this order only. */
  readonly ranked: readonly number[];
  /** The move that lost the most: `ranked[0]`, or null for a game without a counted move. */
  readonly biggest: number | null;
}

export interface GameSheet {
  readonly owner: Color;
  /** `positions[i]` is the position before ply `i`; one longer than `moves`. */
  readonly positions: readonly SheetPosition[];
  readonly moves: readonly SheetMove[];
  readonly summary: GameSummary;
}

export interface SheetInput {
  readonly pgn: string;
  readonly color: Color;
  readonly revision: string;
  readonly scan: Readonly<Record<string, { readonly fen: string; readonly eval: PositionEvaluation }>>;
  readonly moments: readonly MomentRecord[];
}

/**
 * The one classifier. `before` and `after` are the mover's whole-number win chances.
 * Two explicit rules stand beside the loss: a short mate passed over, and a win the
 * tablebase proves was thrown away. Being chosen for practice is not one of them.
 */
export function gradeLoss(loss: number, before: number, after: number, matched: boolean, missedMate: boolean, thrownWin = false): SheetGrade {
  if (loss >= BLUNDER_DROP_THRESHOLD) return "blunder";
  // A missed win is a 21–24 point slip across both boundaries.
  if (!matched && before >= 80 && after < 60) return "missed-win";
  if (missedMate || thrownWin || loss >= MISTAKE_DROP_THRESHOLD) return "mistake";
  return loss >= INACCURACY_DROP_THRESHOLD ? "inaccuracy" : "ok";
}

/** A mate score as the engine's centipawns, from the side the distance is for. */
function mateCp(mate: number) {
  return mate > 0 ? 10_000 - mate : -10_000 - mate;
}

/** Null when the scan does not cover every position of this exact game. */
export function buildGameSheet(input: SheetInput): GameSheet | null {
  const game = new Chess();
  game.loadPgn(input.pgn);
  const history = game.history({ verbose: true });
  if (!history.length) return null;
  const fens = [history[0]!.before, ...history.map(move => move.after)];
  const owner = input.color === "white" ? "w" : "b";

  const positions: SheetPosition[] = [];
  for (const [i, fen] of fens.entries()) {
    const stored = input.scan["ply:" + i];
    if (stored?.fen !== fen) return null;
    // Only the game itself knows about a draw by repetition on the last move.
    const evaluation = (i === fens.length - 1 ? terminalScore(game) : null) ?? stored.eval;
    const turn = fen.split(" ")[1] === "b" ? "b" : "w";
    positions.push({
      fen, white: winPercent(evaluation, turn, "w"), cp: evaluation.cp, mate: mateDistance(evaluation),
      pv: evaluation.pv, confirmed: false,
    });
  }

  // The bank scored its lessons with a deeper search, from the owner's side.
  // Those scores replace the scan's on both sides of the move.
  const lessons = input.moments.filter(m => history[m.ply]?.color === owner &&
    history[m.ply]?.before === m.fen && history[m.ply]?.lan === m.playedUci);
  const toWhite = (ownerWin: number) => owner === "w" ? Math.round(ownerWin) : 100 - Math.round(ownerWin);
  for (const m of lessons) {
    const e = m.evidence;
    const best = e.bestLine.map(step => step.uci);
    const reply = e.punishLine.map(step => step.uci);
    const before = positions[m.ply]!, after = positions[m.ply + 1]!;
    positions[m.ply] = { ...before, white: toWhite(m.beforeWin), cp: e.cpBefore, mate: e.mateBefore,
      pv: best.length ? best : m.bestUci ? [m.bestUci] : before.pv, confirmed: true };
    // A finished game keeps its result. Otherwise turn the score round to the side to move.
    if (after.mate !== 0 && !(m.ply + 1 === history.length && game.isGameOver())) {
      // The bank searched the played move from the position before it, so a mate
      // for the mover still counts that move: n there is n − 1 once it is played.
      // A mate against the mover is the opponent's own count already.
      const mate = e.mateAfter == null ? null : e.mateAfter > 0 ? 1 - e.mateAfter : -e.mateAfter;
      positions[m.ply + 1] = { ...after, white: toWhite(m.afterWin), cp: mate == null ? -e.cpAfter : mateCp(mate),
        mate, pv: reply.length ? reply : after.pv, confirmed: true };
    }
  }

  // Every position that is not the end of the game needs a move to show: Review, Analysis and
  // practice all play the first move of its line. An empty or illegal line is an incomplete
  // review, found here, before any page is given a revision to cache under.
  for (const [i, position] of positions.entries()) {
    const uci = position.pv[0];
    // The PGN already proved its own moves legal. For an alternative, validate
    // just that move instead of materializing a verbose list for every ply.
    if (uci && history[i]?.lan === uci) continue;
    const at = new Chess(position.fen);
    // Try the move first. A legal one settles it, and asking whether the game is over costs far more.
    if (uci) {
      try {
        if (at.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), ...(uci[4] && { promotion: uci[4] }) }).lan === uci) continue;
        at.undo();
      } catch { /* Not legal here. Only a finished game may do without a move. */ }
    }
    if (!(i === fens.length - 1 ? game : at).isGameOver()) return null;
  }

  const chosen = new Map(lessons.map(m => [m.ply, m]));
  const moves = history.map((move, ply): SheetMove => {
    const before = positions[ply]!, after = positions[ply + 1]!;
    const chance = (p: SheetPosition) => move.color === "w" ? p.white : 100 - p.white;
    const matched = before.pv[0] === move.lan;
    // Two searches of the same move can differ a little; the engine's own choice costs nothing.
    const loss = matched ? 0 : Math.max(0, chance(before) - chance(after));
    // After the move a negative mate still wins for the mover, and zero is checkmate on the board.
    const missedMate = !matched && before.mate != null && before.mate > 0 && before.mate <= 3 &&
      (after.mate == null || after.mate > 0);
    const lesson = chosen.get(ply);
    // A win thrown away counts on its own only when the tablebase proves it. An engine score
    // slipping under the bank's 90% line is a reason to practise the position, not a grade.
    const thrownWin = !matched && lesson?.kind === "thrown-win" && lesson.evidence.conversion?.source === "tablebase";
    const grade = gradeLoss(loss, chance(before), chance(after), matched, missedMate, thrownWin);
    return {
      ply, moveNumber: Number(move.before.split(" ")[5]), color: move.color === "w" ? "white" : "black",
      san: move.san, uci: move.lan, before: chance(before), after: chance(after), loss, matched, missedMate,
      grade, practice: Boolean(lesson), turningPoint: Boolean(lesson) && isCounted(grade),
    };
  });

  const own = moves.filter(m => m.color === input.color);
  const counted = own.filter(m => isCounted(m.grade));
  const byLoss = (a: SheetMove, b: SheetMove) => b.loss - a.loss || a.ply - b.ply;
  const ranked = [...counted].sort(byLoss).map(m => m.ply);
  const picked = own.filter(m => m.turningPoint).sort(byLoss);
  const ranking = picked.map(m => m.ply);
  const brief = (m: SheetMove): SummaryMove =>
    ({ ply: m.ply, moveNumber: m.moveNumber, san: m.san, before: m.before, after: m.after, grade: m.grade as CountedGrade });
  return {
    owner: input.color, positions, moves,
    summary: {
      revision: input.revision, mistakes: counted.length,
      blunders: counted.filter(m => m.grade === "blunder").length,
      moves: counted.map(brief),
      turningPoints: own.filter(m => m.turningPoint).map(m => m.ply),
      lessons: ranking, lessonMoves: picked.map(brief),
      practice: own.filter(m => m.practice).map(m => m.ply),
      primary: ranking[0] ?? null, ranked, biggest: ranked[0] ?? null,
    },
  };
}

/** The owner's win chance in the position before ply `index`. */
export function ownerWin(sheet: GameSheet, index: number): number {
  const white = sheet.positions[index]!.white;
  return sheet.owner === "white" ? white : 100 - white;
}

/**
 * What the better move would have done, for a move chosen for practice or a counted mistake
 * (a short mate passed over is one). One fact per move: Review's note and the Analysis finding
 * are both written from it. A counted mistake without a mate in it has no fact: its loss says it.
 * - slower-mate: the move kept a forced mate, but a longer one
 * - missed-mate: there was a forced mate and the move gave it up
 * - stronger: a lesson that is not a counted mistake; the better move simply scores higher
 */
export type MoveFact =
  | { readonly kind: "slower-mate"; readonly best: number; readonly played: number }
  | { readonly kind: "missed-mate"; readonly best: number }
  | { readonly kind: "stronger" };

export function moveFact(sheet: GameSheet, ply: number): MoveFact | null {
  const move = sheet.moves[ply];
  if (!move || move.matched || !(move.practice || isCounted(move.grade))) return null;
  const slower = slowerMate(sheet, ply);
  if (slower) return { kind: "slower-mate", ...slower };
  const before = sheet.positions[ply]!.mate, after = sheet.positions[ply + 1]!.mate;
  // After the move a positive count is the opponent's mate; none at all means the mate is gone.
  if (before != null && before > 0 && (after == null || after > 0)) return { kind: "missed-mate", best: before };
  return isCounted(move.grade) ? null : { kind: "stronger" };
}

/**
 * The move kept a forced mate but a longer one. Both counts are the mover's
 * moves from the position before the move, so they can be compared directly.
 */
export function slowerMate(sheet: GameSheet, ply: number): { readonly best: number; readonly played: number } | null {
  const before = sheet.positions[ply]?.mate, after = sheet.positions[ply + 1]?.mate;
  if (before == null || after == null || before <= 0 || after >= 0) return null;
  const played = 1 - after;
  return played > before ? { best: before, played } : null;
}
