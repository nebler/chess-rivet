import { Chess, type Color } from "chess.js";
import { searchable } from "../../engines/position.ts";
import { analysisEngine, winChance, type Line } from "./engine.ts";
import type { AnalysisRoute } from "./index.ts";
import { findingFor, playLine, threatOf, uciMove, type Finding, type LineStep, type Threat } from "./moment-story.ts";
import { factFinding } from "./lesson-fact.ts";
import type { GameSummary } from "../../domain/game-sheet.ts";
import type { MaterialFact } from "../../domain/material-fact.ts";
import type { GameRecord } from "../../domain/types.ts";
import { cacheKey, gameJob, loadAnalysisGame, readCached, storeCached, type BankState } from "./game-cache.ts";
import { focusAndCost } from "./focus.ts";
import type { GameAnalysis } from "./streak-game.ts";
import type { Cost, Focus, Story } from "./story.ts";

/**
 * "The moment": for one loss, find the owner's costliest move (a coarse pass over every position,
 * then a deeper check of the worst few), and at any of the owner's moves tell the threat, the move,
 * the punishment, and how every legal move would have scored. Plus "try a move" replies.
 *
 *   GET  moment/scan?game=ID          → progress, then every owner move with win chance before/after
 *   GET  moment/at?game=ID&ply=N      → replay plus scores for all legal moves (ply is 0-based)
 *   GET  moment/at?game=ID&ply=N&replay=1 → saved replay only
 *   POST moment/try {fen, uci, owner}        → the engine's reply and the owner's win chance after it
 */

const COARSE_NODES = 40_000;
const ALL_MOVES_NODES = 200_000;
const TRY_NODES = 120_000;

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

export interface MomentDetail extends MomentReplay {
  readonly moves: readonly MoveScore[];
  readonly held: number;
  readonly punish: MomentReplay["punish"] & { readonly end: number };
}

const details = new Map<string, Promise<MomentDetail>>();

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

/** The owner's win chance (0-100) in this position, from a search of it. */
function ownerWin(fen: string, lines: readonly Line[], owner: Color): number {
  const toMove = side(fen);
  let wc: number;
  if (!lines.length) {
    const chess = new Chess(fen);
    wc = chess.isCheckmate() ? 0 : 50;
  } else wc = winChance(lines[0]!.cp);
  return toMove === owner ? wc : 100 - wc;
}

async function evalOwner(fen: string, owner: Color, nodes: number) {
  const chess = new Chess(fen);
  if (chess.isGameOver()) return ownerWin(fen, [], owner);
  return ownerWin(fen, await analysisEngine.analyse(fen, { nodes }), owner);
}

function band(win: number, best: number): MoveScore["band"] {
  const gap = best - win;
  return gap <= 7 ? "held" : gap <= 20 ? "slipped" : "lost";
}

async function scoreAll(fen: string, owner: Color): Promise<{ win: number; uci: string }[]> {
  const chess = new Chess(fen);
  const legal = chess.moves({ verbose: true }).map((m) => m.lan);
  const out = new Map<string, number>();
  for (let i = 0; i < legal.length; i += 64) {
    const batch = legal.slice(i, i + 64);
    const lines = await analysisEngine.analyse(fen, { multiPv: batch.length, nodes: ALL_MOVES_NODES, ...(legal.length > 64 ? { searchMoves: batch } : {}) });
    for (const l of lines) out.set(l.move, ownerWin(fen, [l], owner));
  }
  // Anything the search skipped (rare): score it on its own.
  for (const uci of legal) if (!out.has(uci)) {
    const lines = await analysisEngine.analyse(fen, { nodes: 30_000, searchMoves: [uci] });
    out.set(uci, ownerWin(fen, lines, owner));
  }
  return legal.map((uci) => ({ uci, win: out.get(uci)! }));
}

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

/** The full API includes scores for every legal move. The board only needs the replay. */
async function buildDetail(game: Parsed, replay: MomentReplay): Promise<MomentDetail> {
  const { fenBefore, played, before, after, punish } = replay;
  const end = punish.line.length ? await evalOwner(punish.line.at(-1)!.fen, game.owner, COARSE_NODES) : after;
  const scores = await scoreAll(fenBefore, game.owner);
  const sanOf = new Map(new Chess(fenBefore).moves({ verbose: true }).map(m => [m.lan, m]));
  const raw = scores.map(s => ({ ...s, win: s.uci === played.uci ? after : s.uci === replay.best?.uci ? before : s.win }));
  const best = Math.max(...raw.map(s => s.win));
  const moves = raw.map(({ uci, win }) => {
    const { san, from, to } = sanOf.get(uci)!;
    return { uci, san, from, to, win, band: band(win, best) };
  }).sort((a, b) => b.win - a.win);
  return { ...replay, punish: { ...punish, end }, moves, held: moves.filter(m => m.band === "held").length,
    best: moves.find(m => m.uci === replay.best?.uci) ?? moves[0] ?? null };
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
    if (url.searchParams.get("replay") === "1") {
      try { sendJson(200, buildReplay(parsed, ply, await gameJob(game).promise)); }
      catch { sendJson(500, { error: "Couldn’t load the replay." }); }
      return true;
    }
    const key = `${cacheKey(game)}-ply-${ply}`;
    let job = details.get(key);
    if (!job) {
      // Only a finished review is saved. A preview's detail would outlive the review that replaces it.
      job = (game.bank ? readCached<MomentDetail>(key) : Promise.resolve(null)).then(async (cached) => {
        if (cached) return cached;
        const analysis = await gameJob(game).promise;
        const detail = await buildDetail(parsed, buildReplay(parsed, ply, analysis));
        return game.bank ? storeCached(key, detail) : detail;
      });
      details.set(key, job);
      void job.then(() => details.delete(key), () => details.delete(key));
    }
    try { sendJson(200, await job); } catch { sendJson(500, { error: "The engine couldn't look at this move." }); }
    return true;
  }
  if (sub === "moment/try" && method === "POST") {
    const body = (await request.body()) as { fen?: unknown; uci?: unknown; owner?: unknown } | null;
    const fen = typeof body?.fen === "string" ? body.fen : "";
    const uci = typeof body?.uci === "string" ? body.uci : "";
    if (body?.owner !== "white" && body?.owner !== "black") { sendJson(400, { error: "owner required" }); return true; }
    const owner: Color = body.owner === "black" ? "b" : "w";
    const chess = searchable(fen);
    if (!chess) { sendJson(400, { error: "illegal move" }); return true; }
    try {
      if (chess.turn() !== owner || chess.isGameOver()) throw new Error("Not the player's turn");
      chess.move(uciMove(uci));
    } catch { sendJson(400, { error: "illegal move" }); return true; }
    const afterOwner = chess.fen();
    if (chess.isGameOver()) { sendJson(200, { reply: null, ended: true, fen: afterOwner, win: ownerWin(afterOwner, [], owner) }); return true; }
    try {
      const lines = await analysisEngine.analyse(afterOwner, { nodes: TRY_NODES });
      const replyUci = lines[0]?.move;
      if (!replyUci) throw new Error("No engine reply");
      const step = playLine(afterOwner, [replyUci])[0]!;
      const final = new Chess(step.fen);
      const ended = final.isGameOver();
      sendJson(200, { reply: step, fen: step.fen, ended, win: ended ? ownerWin(step.fen, [], owner) : ownerWin(afterOwner, lines, owner) });
    } catch { sendJson(500, { error: "The engine didn't answer." }); }
    return true;
  }
  return false;
};
