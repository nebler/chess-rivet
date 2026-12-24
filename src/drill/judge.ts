import { Chess } from "chess.js";
import { CONVERSION_WIN, keepsWin, type ExactConversionProbe } from "../domain/classify-conversion.ts";
import { MOVE_TOLERANCE, CONFIRM_NODES, RECHECK_MARGIN, RECHECK_NODES, copyPosition, scoreFor, terminalScore, winPercentOfCp } from "../domain/threats.ts";
import { explainMove } from "../domain/motifs.ts";
import type { EngineEvalRequest, EngineService, MomentEvidence, PositionEvaluation } from "../domain/types.ts";

export interface DrillPosition {
  fen: string;
  pgn: string;
  ply: number;
  kind: string;
  fingerprint: string | null;
  evidence: MomentEvidence;
  review?: { themes: readonly string[]; profileId: string };
}
export interface Submission {
  assignmentId: string;
  attemptId: string;
  move: string;
  square: string | null;
  hinted?: boolean;
  step?: number;
}
export function moveUci(board: Chess, uci: string) {
  const move = board.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), ...(uci[4] ? { promotion: uci[4] } : {}) });
  if (move.lan !== uci) {
    board.undo();
    throw new Error("Noncanonical UCI move");
  }
  return move;
}

/** Play a line from `board` and take it back again. */
function replay(board: Chess, pv: ReadonlyArray<string>) {
  let played = 0;
  try {
    return pv.slice(0, 8).map((uci) => {
      const { san, from, to, after } = moveUci(board, uci);
      played++;
      return { san, uci, from, to, fen: after };
    });
  } finally {
    while (played--) board.undo();
  }
}
export async function judgeMove(
  position: DrillPosition, input: Submission, engine: EngineService, exactConversion?: ExactConversionProbe,
) {
  const source = new Chess();
  source.loadPgn(position.pgn);
  const moves = source.history({ verbose: true });
  const start = moves[0]?.before ?? position.fen;
  const history = moves.slice(0, position.ply).map((move) => move.lan);
  // Step the loaded game back to the position. Its repetitions stay counted.
  const root = source;
  for (let ply = moves.length; ply > position.ply; ply--) root.undo();
  if (root.fen() !== position.fen || root.isGameOver()) return { status: "indeterminate" } as const;

  const board = copyPosition(root);
  let played;
  try {
    played = moveUci(board, input.move);
  } catch {
    return { status: "illegal" } as const;
  }
  const threat = position.kind === "missed-threat" ? position.evidence.threat : undefined;
  if (position.kind === "missed-threat" && !threat) return { status: "indeterminate" } as const;
  if (threat && !input.square) return { status: "square_required" } as const;
  const childScore = terminalScore(board);
  const terminal: PositionEvaluation | null = childScore
    ? { ...childScore, cp: -childScore.cp, mateIn: childScore.mate ? 1 : null, pv: [played.lan] }
    : null;
  const deadline = Date.now() + 40_000;
  const evaluate = (suffix: string, searchMove?: string, nodes?: number, reply = false) => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error("Drill judge deadline elapsed");
    const request: EngineEvalRequest = {
      fen: start, history: reply ? [...history, played.lan] : history,
      lane: "judge", deadlineMs: remaining, requestKey: `${input.attemptId}:${suffix}`,
      // Both sides of the comparison are searched now, so an engine updated since the review can still grade.
      searchMove, searchNodes: nodes,
    };
    return engine.evaluate(request);
  };

  const thrownWin = position.kind === "thrown-win";
  const usesTablebase = thrownWin && position.evidence.conversion?.source === "tablebase";
  const player = root.turn();
  const probe = async (nodes?: number) => {
    const [best, candidate] = await Promise.all([
      evaluate("best", undefined, nodes),
      terminal ?? evaluate("candidate", played.lan, nodes),
    ]);
    if (!best.pv.length || candidate.pv[0] !== played.lan) throw new Error("Missing root line");
    const baseline = scoreFor(best, player, player);
    const playedScore = scoreFor(candidate, player, player);
    const drop = Math.max(0, baseline - playedScore);
    const newMate = candidate.mate && candidate.cp < 0 && !(best.mate && best.cp < 0);
    // If the original capture remains legal, score it as a forced opponent reply.
    const threatLegal = threat && !terminal && board.moves({ verbose: true }).some((move) =>
      move.lan === threat.uci && move.captured &&
      (move.isEnPassant() ? move.to.charAt(0) + move.from.charAt(1) : move.to) === threat.square);
    const threatScore = threatLegal ? scoreFor(await evaluate("threat", threat.uci, nodes, true), board.turn(), player) : null;
    const threatDrop = threatScore === null ? 0 : Math.max(0, baseline - threatScore);
    const near = (value: number, gate: number) => Math.abs(value - gate) <= RECHECK_MARGIN;
    return {
      best, candidate, drop, newMate, inverted: playedScore > baseline + RECHECK_MARGIN,
      passed: thrownWin ? playedScore >= CONVERSION_WIN : drop <= MOVE_TOLERANCE && !newMate && threatDrop <= MOVE_TOLERANCE,
      borderline: thrownWin ? near(playedScore, CONVERSION_WIN)
        : near(drop, MOVE_TOLERANCE) || (threatLegal && near(threatDrop, MOVE_TOLERANCE)),
    };
  };

  try {
    let movePassed;
    let drop = 0;
    let candidateLine;
    let bestLine;
    // The review already searched this exact move, and it is the answer the app shows. It passes with
    // any engine version. Preserve square grading and tablebase checks, and replay the legal line.
    const saved = position.evidence.bestLine;
    const original = moves[position.ply];
    const punishLine = original ? replay(root,
      [original.lan, ...position.evidence.punishLine.map(step => step.uci)]) : [];
    if (original?.lan === played.lan) {
      // Replaying the mistake cannot solve the exercise, even if a fresh
      // search would put it within tolerance. Show its saved reply.
      movePassed = false;
      drop = Math.max(0, winPercentOfCp(position.evidence.cpBefore) - winPercentOfCp(position.evidence.cpAfter));
      candidateLine = punishLine;
      bestLine = saved;
    } else if (!usesTablebase && saved[0]?.uci === played.lan && (!thrownWin || position.evidence.conversion?.source === "engine")) {
      bestLine = replay(root, saved.map(step => step.uci));
      candidateLine = bestLine;
      movePassed = true;
    } else if (usesTablebase) {
      const exact = await exactConversion?.(root, board, played);
      // The confirmed review already established that this root qualifies.
      const verdict = exact ? keepsWin(CONVERSION_WIN, 0, exact) : null;
      if (verdict === null) return { status: "indeterminate" } as const;
      movePassed = verdict;
      candidateLine = replay(root, [played.lan]);
      bestLine = position.evidence.bestLine;
    } else {
      let result = await probe(CONFIRM_NODES);
      if (result.borderline || result.inverted || result.best.mate !== result.candidate.mate || result.newMate) {
        const confirmed = await probe(RECHECK_NODES);
        // Two searches that disagree put the move right at the limit. The player gets the benefit of the
        // doubt, unless the deeper search found a mate against them.
        result = { ...confirmed, passed: confirmed.passed || result.passed && !confirmed.newMate };
      }
      movePassed = result.passed;
      drop = result.drop;
      candidateLine = replay(root, result.candidate.pv);
      bestLine = position.evidence.bestLine.length ? position.evidence.bestLine
        : replay(root, result.best.pv);
    }

    const explanation = position.evidence.explanation?.length ? position.evidence.explanation
      : original ? explainMove(original, new Chess(original.after),
        bestLine, position.evidence.punishLine, thrownWin) : [];
    return {
      status: "graded", movePassed,
      squarePassed: threat ? input.square === threat.square : null,
      threatenedSquare: threat?.square ?? null,
      drop, candidateLine, bestLine, explanation, punishLine,
    } as const;
  } catch {
    return { status: "indeterminate" } as const;
  }
}

type JudgeResult = Awaited<ReturnType<typeof judgeMove>>;
export type Judgment = Exclude<JudgeResult, { status: "graded" }> |
  (Omit<Extract<JudgeResult, { status: "graded" }>, "explanation"> & { explanation?: readonly string[] });
export type Receipt = Extract<Judgment, { status: "graded" }> & {
  attemptId: string;
  clean?: boolean;
  /** When the position comes back. Null once it has been solved often enough. */
  dueAt?: number | null;
};
