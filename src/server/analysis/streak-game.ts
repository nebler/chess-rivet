import { Chess, type Color } from "chess.js";
import { scoreFor } from "../../domain/threats.ts";
import { isTrainableMoment } from "../../puzzles/eligibility.ts";
import type { StoredEvaluation } from "../../actors/bank/store.ts";
import type { GameRecord, MomentRecord } from "../../domain/types.ts";
import { analysisEngine, winChance, type Line } from "./engine.ts";
import { classify, playLine, type Classification } from "./streak-classify.ts";
import { analyseDecided, type Cause, type DecidedResult } from "./decided-analyse.ts";
import { findingFor, playLine as playMomentLine, threatOf, type Finding } from "./moment-story.ts";
import { focusAndCost } from "./focus.ts";
import type { ScanMove } from "./moment.ts";
import type { Story } from "./story.ts";

/** Bump when the analysis or classification changes, so cached results are recomputed. */
export const STREAK_VERSION = "story-v8";

export interface AnalysisGame extends GameRecord {
  readonly bank?: {
    readonly revision: string;
    readonly scan: Record<string, StoredEvaluation>;
    readonly moments: readonly MomentRecord[];
  };
}

const COARSE_NODES = 30_000;
const CONFIRM_NODES = 120_000;
const CONFIRM_CANDIDATES = 3;

export interface DecisiveMove {
  readonly ply: number;
  readonly moveNumber: number;
  readonly san: string;
  readonly uci: string;
  /** Position the owner moved from. */
  readonly fen: string;
  /** The opponent's move just before (SAN), if any. */
  readonly prevSan: string | null;
  readonly prevUci: string | null;
  /** Win chance for the owner before and after the move, 0–100. */
  readonly before: number;
  readonly after: number;
  /** The engine's choice in that position, and the owner's win chance after it. */
  readonly bestSan: string | null;
  readonly bestUci: string | null;
  readonly bestWin: number | null;
  /** The opponent's best reply line after the move, SAN (up to 4 plies). */
  readonly reply: readonly string[];
  readonly classification: Classification;
}

export interface StreakGameResult {
  readonly version: string;
  readonly gameId: string;
  readonly pgnHash: string;
  readonly status: "ok" | "short";
  readonly ownerMoves: number;
  readonly decisive: DecisiveMove | null;
  /** Owner's win chance after each of their moves (coarse), for a tiny trace. */
  readonly trace: readonly number[];
  /** The shared story for this game (story.ts); the same one the other views show. */
  readonly story?: Story | null;
}

function ownerWin(fen: string, lines: readonly Line[], owner: Color) {
  const stm = fen.split(" ")[1] as Color;
  const wc = winChance(lines[0]?.cp ?? 0);
  return stm === owner ? wc : 100 - wc;
}

async function evaluate(fen: string, owner: Color, nodes: number, background: () => boolean) {
  const chess = new Chess(fen);
  if (chess.isCheckmate()) return { win: chess.turn() === owner ? 0 : 100, lines: [] as readonly Line[] };
  if (chess.isDraw() || chess.isStalemate()) return { win: 50, lines: [] as readonly Line[] };
  const lines = await analysisEngine.analyse(fen, { nodes, background });
  return { win: ownerWin(fen, lines, owner), lines };
}

/** Find the owner's move with the biggest win-chance drop: a coarse pass over every position, then a deeper look at the worst few. */
export interface GameAnalysis {
  readonly streak: StreakGameResult;
  readonly decided: DecidedResult;
  readonly moves: readonly ScanMove[];
  /** Short lines already computed by the scan, indexed by zero-based owner ply. */
  readonly replays: Record<number, { best: string | null; reply: readonly string[]; mateIn: number | null }>;
  readonly source: Story["source"];
  readonly finding: Finding | null;
}

export async function analyseGame(
  game: AnalysisGame, onProgress: (done: number, total: number) => void, background = () => false,
): Promise<GameAnalysis> {
  const owner: Color = game.color === "white" ? "w" : "b";
  const chess = new Chess();
  chess.loadPgn(game.pgn);
  const history = chess.history({ verbose: true });
  const ownerPlies = history.map((m, i) => (m.color === owner ? i : -1)).filter((i) => i >= 0);
  const base = { version: STREAK_VERSION, gameId: game.gameId, pgnHash: game.pgnHash, ownerMoves: ownerPlies.length };
  const fens = [history[0]?.before ?? chess.fen(), ...history.map((m) => m.after)];
  const evaluations = new Map<string, Awaited<ReturnType<typeof evaluate>>>();
  const bank = fens.every((fen, i) => game.bank?.scan["ply:" + i]?.fen === fen) ? game.bank : undefined;
  const confirmed = bank?.moments.filter(m => history[m.ply]?.color === owner && history[m.ply]?.before === m.fen && history[m.ply]?.lan === m.playedUci)
    .sort((a, b) => b.drop - a.drop) ?? [];
  const total = fens.length + (bank ? 0 : 2 * Math.min(CONFIRM_CANDIDATES, ownerPlies.length));
  let done = 0;
  onProgress(done, total);
  for (const [i, fen] of fens.entries()) {
    const saved = bank?.scan["ply:" + i]?.eval;
    if (saved) {
      const lines = [{ cp: saved.cp, move: saved.pv[0] ?? "", mate: saved.mateIn ?? null, pv: saved.pv }];
      evaluations.set(fen, { win: Math.round(scoreFor(saved, fen.split(" ")[1] as Color, owner)), lines });
    } else {
      evaluations.set(fen, await evaluate(fen, owner, COARSE_NODES, background));
    }
    onProgress(++done, total);
  }
  // Bank confirmation scores both moves from the owner's side. Invert the reply
  // once so the rest of the analysis uses side-to-move scores throughout.
  for (const m of confirmed) {
    const e = m.evidence;
    const best = e.bestLine.map(step => step.uci);
    const reply = e.punishLine.map(step => step.uci);
    evaluations.set(m.fen, { win: Math.round(m.beforeWin), lines: [
      { cp: e.cpBefore, mate: e.mateBefore, pv: best, move: best[0] ?? m.bestUci ?? "" },
    ] });
    evaluations.set(fens[m.ply + 1]!, { win: Math.round(m.afterWin), lines: [
      { cp: -e.cpAfter, mate: e.mateAfter == null ? null : -e.mateAfter, pv: reply, move: reply[0] ?? "" },
    ] });
  }
  const win = (index: number) => evaluations.get(fens[index]!)!.win;

  const candidates = ownerPlies.map((ply) => ({ ply, drop: win(ply) - win(ply + 1) }))
    .sort((a, b) => b.drop - a.drop).slice(0, CONFIRM_CANDIDATES);
  if (!bank) for (const { ply } of candidates) for (const index of [ply, ply + 1]) {
    const fen = fens[index]!;
    evaluations.set(fen, await evaluate(fen, owner, CONFIRM_NODES, background));
    onProgress(++done, total);
  }
  const trace = ownerPlies.map((ply) => win(ply + 1));
  const finalWin = win(fens.length - 1);
  const top = [...candidates].sort((a, b) => (win(b.ply) - win(b.ply + 1)) - (win(a.ply) - win(a.ply + 1)))[0];
  const moves = ownerPlies.map((ply) => ({
    ply, san: history[ply]!.san, moveNumber: Number(fens[ply]!.split(" ")[5]),
    before: win(ply), after: win(ply + 1), drop: Math.max(0, win(ply) - win(ply + 1)),
    confirmed: bank ? confirmed.some(m => m.ply === ply) : candidates.some(candidate => candidate.ply === ply),
  }));
  const source = bank ? "review" : "preview";
  const replays = Object.fromEntries(ownerPlies.map(ply => {
    const best = evaluations.get(fens[ply]!)!.lines[0]?.move || null;
    const line = evaluations.get(fens[ply + 1]!)!.lines[0];
    return [ply, { best, reply: line?.pv.slice(0, 5) ?? [], mateIn: line?.mate && line.mate > 0 ? line.mate : null }];
  }));
  // Only a preview may nominate its own candidate. A saved scan supplies the
  // curve, but the review may have rejected every candidate on closer inspection.
  const short = ownerPlies.length < 3;
  const selected = bank ? confirmed[0]?.ply ?? null : short ? null : top?.ply ?? null;
  const decided = await analyseDecided(game.gameId, game.pgn, game.color, game.termination,
    async (fen) => evaluations.get(fen)!.lines, winChance, { decisivePly: selected === null ? null : selected + 1, curve: fens.map((_, i) => win(i)) });
  if (selected === null) return {
    streak: { ...base, status: short ? "short" : "ok", decisive: null, trace: short ? [] : trace, story: null },
    decided: { ...decided, ...(bank && { turning: [], causes: [] }), story: null },
    moves, source, replays, finding: null,
  };
  const best = { ply: selected, before: evaluations.get(fens[selected]!)!, after: evaluations.get(fens[selected + 1]!)! };
  const { ply } = best;
  const move = history[ply]!;
  const prev = ply > 0 ? history[ply - 1]! : null;
  const replyPv = best.after.lines[0]?.pv ?? [];
  const bestLine = best.before.lines[0];
  const bestUci = bestLine?.move && bestLine.move !== move.lan ? bestLine.move : null;
  let bestWin: number | null = null;
  if (bestUci) bestWin = best.before.win;

  const classification = classify({
    owner,
    fenPrev: prev ? prev.before : null,
    prevSan: prev ? prev.san : null,
    fenBefore: move.before,
    playedUci: move.lan,
    replyPv,
    replyMate: best.after.lines[0]?.mate ?? null,
    beforeMate: bestLine?.mate ?? null,
    winBefore: best.before.win,
    winAfter: best.after.win,
    fullMove: Number(move.before.split(" ")[5]),
    termination: game.termination,
    finalWin,
  });

  const moveNumber = Number(move.before.split(" ")[5]);
  const before = best.before.win;
  const after = best.after.win;
  const lesson = confirmed[0];
  const reply = history[ply + 1];
  // A resignation can end the game on the actual capture. Don't net it
  // against hypothetical trades several moves beyond the end of the game.
  const finalCapture = lesson?.motif?.includes("hangingPiece") && lesson.kind !== "missed-tactic"
    && ply + 2 === history.length && reply?.lan === replyPv[0] && reply?.captured && reply.captured !== "p";
  const punish = replyPv.slice(0, finalCapture ? 1 : 5);
  const mate = best.after.lines[0]?.mate ?? 0;
  const mateIn = mate > 0 ? mate : null;
  let finding = findingFor({ fenBefore: move.before, moveNumber, played: { uci: move.lan, san: move.san },
    punish, actual: history.slice(ply + 1).map(m => m.lan), mateIn, before, after, threat: threatOf(prev?.before ?? null, prev?.lan ?? null, move.before) });
  if (lesson?.kind === "missed-tactic" && finding.kind === "drop" && lesson.bestSan) {
    finding = { ...finding,
      headline: `On move ${moveNumber}, you missed ${lesson.bestSan}.`,
      because: `${move.san} left you with ${after}% win chance. ${lesson.bestSan} kept ${before}%.`,
      rule: "Look for your own checks, captures and threats before you commit.",
    };
  }
  const { focus, cost } = focusAndCost(move.before, move.after, playMomentLine(move.after, punish), finding, before, after, mateIn);
  const recovery = before - after >= 15 && after <= 60
    ? moves.find(m => m.ply > ply && m.before >= Math.max(70, after + 25))
    : undefined;
  const later = recovery && moves.find(m => m.ply >= recovery.ply && m.confirmed && m.drop >= 15);
  if (finalCapture) replays[ply] = { ...replays[ply]!, reply: punish };
  const story: Story = { source,
    ...(lesson && { lesson: lesson.kind }),
    ...(recovery && { recovery: { moveNumber: recovery.moveNumber, win: recovery.before,
      ...(later && { later: { ply: later.ply, moveNumber: later.moveNumber, san: later.san } }) } }),
    ...(lesson && isTrainableMoment(lesson) ? { practiceId: lesson.momentId } : {}),
    ply, moveNumber, san: move.san, before, after, kind: finding.kind,
    headline: finding.headline, rule: finding.rule, focus, cost };
  // Tactical story kinds map to the corresponding tile and guess. Positional stories
  // retain clock, opening and prior-advantage evidence from the existing classifiers.
  const tactical = {
    mate: ["mate", "blunder"],
    "ignored-threat": ["threat", "threat"],
    "moved-into": ["hung", "blunder"],
    "removed-guard": ["hung", "blunder"],
    material: ["hung", "blunder"],
    drop: null,
    held: null,
  } as const;
  const causes = tactical[story.kind];
  const positionalCause = ["mate", "threat", "hung"].includes(classification.cause) ? "other" : classification.cause;
  // Grading is about this position. A threat can also cost a piece, and
  // a peak elsewhere in the game says nothing about being ahead here.
  const answers = new Set<Cause>();
  if (lesson?.kind === "missed-threat" || lesson?.evidence.threat) answers.add("threat");
  if (lesson?.kind === "missed-tactic" || lesson?.kind === "missed-mate") answers.add("tactic");
  if (causes) answers.add(causes[1]);
  if (cost.kind === "piece" && cost.piece?.type !== "p") answers.add("blunder");
  if (lesson?.kind === "thrown-win" || (before >= 70 && after <= 60 && before - after >= 20)) answers.add("slip");
  if (decided.causes.includes("clock")) answers.add("clock");
  if (!lesson) answers.clear();
  if (!answers.size) answers.add("move");
  return { streak: {
    ...base,
    story,
    status: "ok",
    trace,
    decisive: {
      ply,
      moveNumber: Number(move.before.split(" ")[5]),
      san: move.san,
      uci: move.lan,
      fen: move.before,
      prevSan: prev?.san ?? null,
      prevUci: prev?.lan ?? null,
      before: best.before.win,
      after: best.after.win,
      bestSan: bestUci ? playLine(move.before, [bestUci]).san[0] ?? null : null,
      bestUci,
      bestWin,
      reply: playLine(move.after, replyPv.slice(0, 4)).san,
      classification: { ...classification, cause: causes?.[0] ?? positionalCause },
    },
  }, decided: { ...decided, story, causes: [...answers] },
  moves, source, replays,
  finding: finding.kind === "mate" ? { ...finding, because: cost.text } : finding };
}
