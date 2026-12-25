import { Chess, type Move } from "chess.js";
import { cpFromPlayerPov, mateDistance, MISTAKE_DROP_THRESHOLD } from "../domain/classify.ts";
import { winPercentOfCp } from "../domain/threats.ts";
import { endingTheme, motifLabel, nonPawnPieces } from "../domain/motifs.ts";
import type { GameInsight, GameRecord, MomentRecord, PositionEvaluation } from "../domain/types.ts";

/** 2, 3: a thrown win is reported only where a move cost enough to count as a mistake, or the tablebase proves it.
 * 4: "too fast" is measured against the time control. */
export const GAME_INSIGHTS_VERSION = 4;

export type InsightMoment = Pick<MomentRecord, "ply" | "playedSan" | "moveNumber" | "kind"> &
  Partial<Pick<MomentRecord, "beforeWin" | "afterWin">> & {
  readonly evidence: Pick<MomentRecord["evidence"], "punishLine" | "explanation"> & Partial<Pick<MomentRecord["evidence"], "conversion">>;
};

export function clockSeconds(comment: string): number | undefined {
  const match = /\[%clk\s+(\d+):(\d{2}):(\d{2}(?:\.\d+)?)\s*\]/i.exec(comment);
  if (!match) return undefined;
  const [hours, minutes, seconds] = match.slice(1).map(Number) as [number, number, number];
  if (minutes >= 60 || seconds >= 60) return undefined;
  return hours * 3600 + minutes * 60 + seconds;
}

const timeText = (seconds: number) => {
  const s = Math.round(seconds);
  return s >= 120 ? `${Math.floor(s / 60)} minutes` : s === 1 ? "1 second" : `${s} seconds`;
};

function clockInsights(
  game: GameRecord, moves: ReadonlyArray<Move>, moments: ReadonlyArray<InsightMoment>,
  clocks: ReadonlyArray<number | undefined>,
): GameInsight[] {
  const control = /^(\d+)(?:\+(\d+))?$/.exec(game.timeControl);
  if (!control || game.timeClass === "daily") return [];
  const base = Number(control[1]);
  const increment = Number(control[2] ?? 0);
  const low = Math.max(10, Math.min(30, base * 0.05), 2 * increment);
  // What one move may take in a game of 40. In bullet everybody moves within three seconds and has to, so
  // there it is no advice. With ten minutes and more, five seconds on a move that lost the game are few too.
  const pace = base / 40 + increment;
  const hasty = pace < 3 ? 0 : pace < 15 ? 3 : 5;
  const insights: GameInsight[] = [];
  for (const { ply, playedSan, moveNumber } of moments) {
    const prior = ply >= 2 ? clocks[ply - 2] : Number(moves[ply]!.before.split(" ")[5]) === 1 ? base : undefined;
    const remaining = clocks[ply];
    if (prior === undefined || remaining === undefined) continue;
    const elapsed = prior + increment - remaining;
    if (elapsed < 0 || elapsed > prior + increment) continue;
    if (prior <= low || remaining - increment <= low) {
      insights.push({ kind: "time-pressure", ply,
        explanation: `You had ${timeText(remaining)} left after ${moveNumber}. ${playedSan}. Look at the tactic and practice spotting it with time on the clock.` });
    } else if (elapsed <= hasty) {
      insights.push({ kind: "too-fast", ply,
        explanation: `You spent ${timeText(elapsed)} on ${moveNumber}. ${playedSan} with ${timeText(prior)} available. Pause to check both sides' checks and captures before moving.` });
    }
  }
  return insights;
}

export function buildGameInsights(input: {
  readonly game: GameRecord;
  readonly moves: ReadonlyArray<Move>;
  readonly fens: ReadonlyArray<string>;
  readonly evaluations: ReadonlyArray<PositionEvaluation>;
  readonly clocks: ReadonlyArray<number | undefined>;
  readonly moments: ReadonlyArray<InsightMoment>;
}): GameInsight[] {
  const { game, moves, fens, evaluations, clocks, moments } = input;
  const player = game.color === "white" ? "w" : "b";
  const cp = evaluations.map((ev, ply) => cpFromPlayerPov(ev, fens[ply]!, game.color));
  const finalPly = moves.length - 1;
  const finalCp = cp.at(-1) ?? 0;
  const finalBoard = new Chess(fens.at(-1)!);
  const finalMove = moves.at(-1);
  const gameInsights = clockInsights(game, moves, moments, clocks);
  const finalEval = evaluations.at(-1);
  const finalMate = finalEval && mateDistance(finalEval);
  const nonLost = finalMate != null
    ? finalMate !== 0 && (finalMate > 0) === (finalBoard.turn() === player)
    : finalCp >= -200;
  if (game.result === "loss" && nonLost && finalEval && !finalBoard.isGameOver()) {
    if (/resign/i.test(game.termination)) {
      gameInsights.push({ kind: "resign-in-non-lost",
        explanation: "You resigned with a position that was still playable. In a similar position, look for a forcing move or a way to trade pieces before giving up." });
    } else if (/timeout|time forfeit|flag|on time/i.test(game.termination)) {
      gameInsights.push({ kind: "flag-in-non-lost",
        explanation: "You ran out of time while the position was still playable." +
          (game.timeClass === "daily" ? "" : " Check where you spent the most time so you can keep a reserve for the last moves.") });
    }
  }

  if (game.result === "loss") {
    const openingPly = moves.findIndex((move, ply) => Number(move.before.split(" ")[5]) <= 12 &&
      cp[ply]! > -300 && cp[ply + 1]! <= -300 && cp.slice(ply + 1).every((score) => score < -100));
    const move = moves[openingPly];
    if (move) {
      gameInsights.push({ kind: "opening-loss", ply: openingPly,
        explanation: `You fell at least three points behind on move ${move.before.split(" ")[5]} (${move.san}) and stayed behind. Review that position before studying more opening moves.` });
    }
  }

  const winningPly = moves.findIndex((move, ply) => move.color === player && cp[ply]! >= 600);
  if (game.result !== "win" && winningPly >= 0) {
    // What the move gave up, counted as every page counts it: the confirmed numbers for a
    // lesson, the scan's otherwise, and nothing for the engine's own choice.
    const lossAt = (ply: number) => {
      const moment = moments.find((entry) => entry.ply === ply);
      if (moment?.beforeWin !== undefined && moment.afterWin !== undefined) return Math.round(moment.beforeWin) - Math.round(moment.afterWin);
      if (evaluations[ply]?.pv[0] === moves[ply]!.lan) return 0;
      return winPercentOfCp(cp[ply]!) - winPercentOfCp(cp[ply + 1]!);
    };
    // An engine score sliding under the winning line by a point or two is a position to
    // practise, not a win thrown away. Say "lost a winning position" only for a counted loss
    // or a tablebase proof.
    const lesson = moments.find((moment) => moment.kind === "thrown-win");
    const proven = (ply: number) =>
      (lesson?.ply === ply && lesson.evidence.conversion?.source === "tablebase") || lossAt(ply) >= MISTAKE_DROP_THRESHOLD;
    // Otherwise: the last move that cost that much from a position still clearly ahead (80%, the
    // missed-win line), after which the lead never came back. The move that merely crossed the
    // winning line by a point is not it.
    const last = moves.findLastIndex((move, ply) => ply >= winningPly && move.color === player &&
      winPercentOfCp(cp[ply]!) >= 80 && proven(ply) && cp.slice(ply + 1).every((score) => score < 600));
    const slip = lesson && proven(lesson.ply) ? lesson.ply : last;
    const move = moves[slip];
    if (move) {
      gameInsights.push({ kind: "thrown-win", ply: slip,
        explanation: (lesson?.ply === slip ? lesson.evidence.explanation?.join(" ") : undefined) ??
          `You were winning earlier. After ${move.san} on move ${move.before.split(" ")[5]}, you lost the lead and never got it back.` });
    }
  }

  if (finalMove && finalBoard.isStalemate()) {
    const who = finalMove.color === player ? "You played" : "Your opponent played";
    gameInsights.push({ kind: "stalemate", ply: finalPly,
      explanation: `${who} ${finalMove.san}. The other side was out of legal moves and safe from check, so the game ended in a draw.` });
  } else {
    const trap = moments.find((moment) => {
      const reply = moment.evidence.punishLine[0];
      return reply && new Chess(reply.fen).isStalemate();
    });
    if (trap) {
      gameInsights.push({ kind: "stalemate", ply: trap.ply,
        explanation: `After ${trap.playedSan}, your opponent could play ${trap.evidence.punishLine[0]!.san} to draw by stalemate.` });
    }
  }

  const conversionPly = game.result === "win" ? moves.findIndex((move, ply) =>
    move.color === player && cp[ply]! >= 600 && nonPawnPieces(move.before) <= 6 &&
    !cp.slice(ply).some((score) => score < 200)) : -1;
  const conversion = moves[conversionPly];
  if (conversion) {
    const theme = endingTheme(conversion.before);
    const advantage = evaluations[conversionPly]?.mate ? "with a forced mate available"
      : `from about +${(cp[conversionPly]! / 100).toFixed(1)}`;
    gameInsights.push({ kind: "conversion", ply: conversionPly,
      explanation: `You converted ${theme ? `the ${motifLabel(theme)}` : "the endgame"} ${advantage}.` });
  }

  if (gameInsights.length) return gameInsights;
  const moment = moments[0];
  if (moment?.evidence.explanation?.length) {
    return [{ kind: "moment", ply: moment.ply, explanation: moment.evidence.explanation.join(" ") }];
  }
  if (finalMove && finalBoard.isCheckmate()) {
    const explanation = finalMove.color === player ? `You finished with ${finalMove.san} for checkmate.`
      : `${finalMove.san} was checkmate. Look at the final position. Which pieces covered your king’s escape squares?`;
    return [{ kind: "game-summary", explanation, ply: finalPly }];
  }
  // Prefer a concrete position to revisit even when the drop missed the training threshold.
  let turningPly = -1;
  let largestSwing = 0;
  const evaluationForSwing = (score: number) => Math.max(-1000, Math.min(1000, score));
  for (const [ply, move] of moves.entries()) {
    if (move.color !== player) continue;
    const swing = evaluationForSwing(cp[ply]!) - evaluationForSwing(cp[ply + 1]!);
    if (swing < 100 || swing <= largestSwing) continue;
    turningPly = ply;
    largestSwing = swing;
  }
  const turningMove = moves[turningPly];
  if (turningMove && largestSwing > 0) {
    return [{ kind: "game-summary", ply: turningPly,
      explanation: `On move ${turningMove.before.split(" ")[5]} you played ${turningMove.san}. Win chance ${winPercentOfCp(cp[turningPly]!)}% → ${winPercentOfCp(cp[turningPly + 1]!)}%.` }];
  }
  if (finalMove && game.result === "win" && finalCp >= 200) {
    return [{ kind: "game-summary", ply: finalPly,
      explanation: `You won after ${finalMove.san}. Your win chance was ${winPercentOfCp(finalCp)}% when the game ended.` }];
  }
  if (finalMove) {
    const finish = game.result === "win" ? "You won" : game.result === "loss" ? "You lost" : "You drew";
    const position = finalCp >= 200 ? "you were ahead on the board"
      : finalCp <= -200 ? "your opponent was ahead on the board" : "the position was still close";
    return [{ kind: "game-summary", ply: finalPly, explanation: `${finish} after ${finalMove.san}. When play ended, ${position}.` }];
  }
  return [{ kind: "game-summary", explanation: "The game ended before either side made a move." }];
}
