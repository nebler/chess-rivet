import { Chess, type Color } from "chess.js";
import type { AnalysisRoute } from "./index.ts";
import { findingFor, playLine, threatOf, type Finding, type LineStep, type Threat } from "./moment-story.ts";
import { factFinding } from "./lesson-fact.ts";
import type { GameSummary } from "../../domain/game-sheet.ts";
import type { MaterialFact } from "../../domain/material-fact.ts";
import type { GameRecord } from "../../domain/types.ts";
import { gameJob, loadAnalysisGame, type BankState } from "./game-cache.ts";
import { focusAndCost } from "./focus.ts";
import type { GameAnalysis } from "./streak-game.ts";
import type { Cost, Focus, Story } from "./story.ts";

/**
 * What every page says about one move: the threat before it, the move and the punishment.
 * No page asks these routes. The story checks (scripts/dev/check-story.mjs, test/analysis) compare
 * the review, the losses page and puzzles with them.
 *
 *   GET  moment/scan?game=ID          → progress, then every owner move with win chance before/after
 *   GET  moment/at?game=ID&ply=N      → the replay of one of the owner's moves (ply is 0-based)
 */

interface Parsed { readonly owner: Color; readonly fens: string[]; readonly moves: LineStep[] }

export interface ScanMove {
  readonly ply: number;
  readonly moveNumber: number;
  readonly san: string;
  readonly before: number;
  readonly after: number;
  /** Win chance given up. 0 when the move was the engine's choice (the same rule Review uses). */
  readonly drop: number;
  /** Re-checked with a deeper search. */
  readonly confirmed: boolean;
}

export type ScanState =
  | { readonly state: "running"; readonly done: number; readonly total: number }
  | { readonly state: "done"; readonly owner: "white" | "black"; readonly moves: readonly ScanMove[]; readonly decisivePly: number | null;
      /**
       * The move to open on: `decisivePly`, or without a confirmed lesson the biggest counted
       * mistake (`summary.primary ?? summary.biggest`, as Review and the report do). A move that
       * is here but not in `decisivePly` is unconfirmed: a place to look, not a lesson.
       */
      readonly openPly?: number | null;
      /** The mistakes and turning points every route reports for this game. Null for a preview. */
      readonly summary: GameSummary | null;
      /** "review": the bank's finished check. "preview": a quick search of our own, shown until the bank is done. */
      readonly source?: "review" | "preview";
      /** The PGN this scan is of. With `summary.revision` it tells the page which version of the game it describes. */
      readonly pgnHash?: string;
      /** Why this is a preview: the bank's review is pending, missing, failed or invalid. "ready" otherwise. */
      readonly bank?: BankState }
  | { readonly state: "error"; readonly message: string };

export interface MoveScore { readonly uci: string; readonly san: string; readonly from: string; readonly to: string; readonly win: number; readonly band: "held" | "slipped" | "lost" }

export interface MomentReplay {
  readonly recovery?: Story["recovery"];
  readonly ply: number;
  readonly moveNumber: number;
  readonly owner: "white" | "black";
  /** The position before the opponent's previous move (null when the owner moved first). */
  readonly fenPrev: string | null;
  readonly fenBefore: string;
  readonly fenAfter: string;
  readonly played: { readonly uci: string; readonly san: string; readonly from: string; readonly to: string };
  readonly before: number;
  readonly after: number;
  readonly actual: readonly LineStep[];
  /** Where the scores come from: the bank's finished review, or our own quick preview search. */
  readonly source: "review" | "preview";
  /** The bank looked at this move again with a deeper search. Separate from `source`: most moves of a finished review are not. */
  readonly confirmed?: boolean;
  readonly threat: Threat;
  readonly punish: { readonly line: readonly LineStep[]; readonly mateIn: number | null };
  readonly best: MoveScore | null;
  /** Includes the suggested move. Never splice in a reply from the played line. */
  readonly bestLine?: readonly LineStep[];
  readonly finding: Finding;
  /** The attack that decided the game, and what it cost. See story.ts. */
  readonly focus?: Focus;
  readonly cost?: Cost;
  /** What the move costs in material, the same fact Review's note is written from. Null when it costs none. */
  readonly material?: MaterialFact | null;
  /** The version of the game this replay was built from: its PGN, and the bank revision (null for a preview). */
  readonly pgnHash?: string;
  readonly revision?: string | null;
}

export function parseGame(game: GameRecord): Parsed {
  const chess = new Chess();
  chess.loadPgn(game.pgn);
  const history = chess.history({ verbose: true });
  const fens = [history[0]?.before ?? chess.fen(), ...history.map((m) => m.after)];
  const moves = history.map((m) => ({ san: m.san, uci: m.lan, fen: m.after, from: m.from, to: m.to }));
  return { owner: game.color === "black" ? "b" : "w", fens, moves };
}

const side = (fen: string): Color => (fen.split(" ")[1] === "b" ? "b" : "w");
const moveNumberOf = (fen: string) => Number(fen.split(" ")[5]) || 1;

/** Build the replay from exactly the same scores and moves as the timeline. */
export function buildReplay(game: Parsed, ply: number, analysis: GameAnalysis): MomentReplay {
  const { fens, moves, owner } = game;
  const story = analysis.streak.story;
  const shared = story?.ply === ply ? story : null;
  const fenBefore = fens[ply]!;
  const fenAfter = fens[ply + 1]!;
  const playedStep = moves[ply]!;
  const prevUci = ply > 0 ? moves[ply - 1]!.uci : null;
  const threat = threatOf(ply > 0 ? fens[ply - 1]! : null, prevUci, fenBefore);

  const { before, after, confirmed } = analysis.moves.find(m => m.ply === ply)!;
  const { reply: pv, mateIn, best, bestLine } = analysis.replays[ply]!;
  const line = playLine(fenAfter, pv);
  const playedUci = playedStep.uci;
  const choice = best ? playLine(fenBefore, [best])[0] : null;
  const solution: MoveScore | null = choice ? { ...choice, win: before, band: "held" } : null;
  const moveNumber = moveNumberOf(fenBefore);
  const actual = moves.slice(ply + 1, ply + 7);
  // Any other ply gets the same treatment as the lead: the sheet's fact for a lesson or a missed
  // short mate, so the second lesson of a game is not told it "kept your chances".
  const material = analysis.material ? analysis.material[ply] ?? null : undefined;
  const finding = (shared ? analysis.finding : null) ?? factFinding(findingFor({
    fenBefore, moveNumber, played: { uci: playedUci, san: playedStep.san }, punish: pv, actual: actual.map(m => m.uci), mateIn, before, after, threat, best: solution,
    ...(material !== undefined && { material }),
  }), analysis.facts?.[ply], choice && choice.uci !== playedUci ? { moveNumber, san: playedStep.san, best: choice.san, before, after } : null);
  const { focus, cost } = shared ?? focusAndCost(fenBefore, fenAfter, line, finding, before, after, mateIn, material);
  return {
    material: material ?? null, pgnHash: analysis.streak.pgnHash, revision: analysis.summary?.revision ?? null,
    ...(shared?.recovery && { recovery: shared.recovery }),
    focus, cost, actual, source: analysis.source, confirmed,
    ply, moveNumber, owner: owner === "w" ? "white" : "black", fenPrev: ply > 0 ? fens[ply - 1]! : null, fenBefore, fenAfter,
    played: { uci: playedUci, san: playedStep.san, from: playedStep.from, to: playedStep.to },
    before, after, threat,
    punish: { line, mateIn },
    best: solution,
    bestLine: best && bestLine?.[0] === best ? playLine(fenBefore, bestLine) : [],
    finding: finding.kind === "mate" ? { ...finding, because: cost.text } : finding,
  };
}

export const route: AnalysisRoute = async (request) => {
  const { sub, method, url, sendJson } = request;
  if (sub === "moment/scan" && method === "GET") {
    const gameId = url.searchParams.get("game") ?? "";
    if (!gameId) { sendJson(400, { error: "game required" }); return true; }
    const game = await loadAnalysisGame(request, gameId);
    if (!game) { sendJson(200, { state: "error", message: "This game has no moves to look at." }); return true; }
    const job = gameJob(game, Boolean(url.searchParams.get("retry")));
    const state: ScanState = job.result
      ? { state: "done", owner: game.color, moves: job.result.moves, decisivePly: job.result.streak.story?.ply ?? null,
          openPly: job.result.openPly ?? job.result.streak.story?.ply ?? null, summary: job.result.summary ?? null,
          source: job.result.source, pgnHash: game.pgnHash, bank: game.bankState ?? "missing" }
      : job.error ? { state: "error", message: job.error }
      : { state: "running", done: job.done, total: job.total };
    sendJson(200, state);
    return true;
  }
  if (sub === "moment/at" && method === "GET") {
    const gameId = url.searchParams.get("game") ?? "";
    const rawPly = url.searchParams.get("ply") ?? "";
    const ply = /^\d+$/.test(rawPly) ? Number(rawPly) : NaN;
    if (!gameId || !Number.isInteger(ply) || ply < 0) { sendJson(400, { error: "game and ply required" }); return true; }
    const game = await loadAnalysisGame(request, gameId);
    if (!game) { sendJson(404, { error: "Game not found" }); return true; }
    const parsed = parseGame(game);
    if (!parsed.moves[ply] || side(parsed.fens[ply]!) !== parsed.owner) {
      sendJson(400, { error: "Choose one of your moves." });
      return true;
    }
    try { sendJson(200, buildReplay(parsed, ply, await gameJob(game).promise)); }
    catch { sendJson(500, { error: "Couldn’t load the replay." }); }
    return true;
  }
  return false;
};
