import { Chess } from "chess.js";
import { winChance } from "../domain/classify.ts";
import type { GameContext } from "../puzzles/types.ts";
import type { EngineEvalRequest, EngineService, MomentEvidence, PositionEvaluation } from "../domain/types.ts";

export interface DrillPosition {
  fen: string;
  pgn: string;
  ply: number;
  kind: string;
  fingerprint: string | null;
  evidence: MomentEvidence;
  review?: { context: GameContext; themes: readonly string[]; profileId: string };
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
  return board.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), ...(uci[4] ? { promotion: uci[4] } : {}) });
}

function replay(board: Chess, pv: ReadonlyArray<string>) {
  return pv.slice(0, 8).map((uci) => {
    const { san, from, to, after } = moveUci(board, uci);
    return { san, uci, from, to, fen: after };
  });
}
const score = (evaluation: PositionEvaluation) =>
  evaluation.mate ? evaluation.cp > 0 ? 100 : 0 : winChance(evaluation.cp);

export async function judgeMove(position: DrillPosition, input: Submission, engine: EngineService) {
  const source = new Chess();
  source.loadPgn(position.pgn);
  const moves = source.history({ verbose: true });
  const start = moves[0]?.before ?? position.fen;
  const history = moves.slice(0, position.ply).map((move) => move.lan);
  const board = new Chess(start);
  for (const uci of history) moveUci(board, uci);
  if (board.fen() !== position.fen || board.isGameOver()) return { status: "indeterminate" } as const;

  let played;
  try {
    played = moveUci(board, input.move);
  } catch {
    return { status: "illegal" } as const;
  }
  const threat = position.kind === "missed-threat" ? position.evidence.threat : undefined;
  if (position.kind === "missed-threat" && !threat) return { status: "indeterminate" } as const;
  if (threat && !input.square) return { status: "square_required" } as const;
  const terminal: PositionEvaluation | null = board.isGameOver()
    ? { cp: board.isCheckmate() ? 10_000 : 0, mate: board.isCheckmate(), pv: [played.lan] }
    : null;
  const deadline = Date.now() + 40_000;
  const evaluate = (suffix: string, searchMove?: string, nodes?: number, reply = false) => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error("Drill judge deadline elapsed");
    const request: EngineEvalRequest = {
      fen: start, history: reply ? [...history, played.lan] : history,
      lane: "judge", deadlineMs: remaining, requestKey: `${input.attemptId}:${suffix}`,
      searchMove, searchNodes: nodes, expectedProfileFingerprint: position.fingerprint ?? undefined,
    };
    return engine.evaluate(request);
  };

  const thrownWin = position.kind === "thrown-win";
  const probe = async (nodes?: number) => {
    const [best, candidate] = await Promise.all([
      evaluate("best", undefined, nodes),
      terminal ?? evaluate("candidate", played.lan, nodes),
    ]);
    if (!best.pv.length || candidate.pv[0] !== played.lan) throw new Error("Missing root line");
    const baseline = score(best);
    const playedScore = score(candidate);
    const drop = Math.max(0, baseline - playedScore);
    const newMate = candidate.mate && candidate.cp < 0 && !(best.mate && best.cp < 0);
    // If the original capture remains legal, score it as a forced opponent reply.
    const threatLegal = threat && !terminal && board.moves({ verbose: true }).some((move) =>
      move.lan === threat.uci && move.captured &&
      (move.isEnPassant() ? move.to.charAt(0) + move.from.charAt(1) : move.to) === threat.square);
    const threatScore = threatLegal ? 100 - score(await evaluate("threat", threat.uci, nodes, true)) : null;
    const threatDrop = threatScore === null ? 0 : Math.max(0, baseline - threatScore);
    return {
      best, candidate, drop, newMate, inverted: playedScore > baseline + 2,
      passed: drop <= 5 && !newMate && threatDrop <= 5 && (!thrownWin || (baseline >= 90 && playedScore >= 90)),
      borderline: Math.abs(drop - 5) <= 2 || (threatLegal && Math.abs(threatDrop - 5) <= 2) ||
        (thrownWin && (Math.abs(baseline - 90) <= 2 || Math.abs(playedScore - 90) <= 2)),
    };
  };

  try {
    let result = await probe(300_000);
    if (result.borderline || result.inverted || result.best.mate !== result.candidate.mate || result.newMate) {
      const confirmed = await probe(1_200_000);
      if (confirmed.inverted || confirmed.passed !== result.passed || confirmed.newMate !== result.newMate) {
        return { status: "indeterminate" } as const;
      }
      result = confirmed;
    }
    const root = new Chess(position.fen);
    return {
      status: "graded", movePassed: result.passed,
      squarePassed: threat ? input.square === threat.square : null,
      threatenedSquare: threat?.square ?? null,
      drop: result.drop,
      candidateLine: replay(root, result.candidate.pv),
      bestLine: replay(new Chess(position.fen), result.best.pv),
      punishLine: moves[position.ply] ? replay(new Chess(position.fen),
        [moves[position.ply]!.lan, ...position.evidence.punishLine.map((step) => step.uci)]) : [],
    } as const;
  } catch {
    return { status: "indeterminate" } as const;
  }
}

export type Judgment = Awaited<ReturnType<typeof judgeMove>>;
export type Receipt = Extract<Judgment, { status: "graded" }> & {
  attemptId: string;
  dueAt: number;
  clean?: boolean;
};
