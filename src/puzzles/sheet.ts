import { Chess, type Square } from "chess.js";
import { isCounted, type GameSheet } from "../domain/game-sheet.ts";
import { playLine } from "../domain/threats.ts";
import type { MomentRecord } from "../domain/types.ts";
import { isTrainableMoment } from "./eligibility.ts";

/** Practice for each owner mistake. Keep the confirmed lessons and their richer questions intact. */
export function practiceFromSheet(sheet: GameSheet, lessons: readonly MomentRecord[],
  source: { gameId: string; profileId: string; pgnHash: string }, queueOnly = false): MomentRecord[] {
  const { gameId, pgnHash, profileId } = source;
  const revisionId = pgnHash + ":" + profileId;
  const seen = new Map<string, number>();
  const repeated = new Set<number>();
  for (const [ply, position] of sheet.positions.entries()) {
    const key = position.fen.split(" ").slice(0, 4).join(" ");
    const count = (seen.get(key) ?? 0) + 1;
    seen.set(key, count);
    if (count >= 3) repeated.add(ply);
  }
  return sheet.moves.flatMap((move): MomentRecord[] => {
    if (move.color !== sheet.owner || !(isCounted(move.grade) || move.practice)) return [];
    const { ply, grade, moveNumber, before, after, san } = move;
    const start = sheet.positions[ply]!, end = sheet.positions[ply + 1]!;
    const lesson = lessons.find(m => m.ply === ply && m.fen === start.fen && m.playedUci === move.uci);
    const board = new Chess(start.fen);
    const over = repeated.has(ply) || board.isGameOver();
    if (!over && lesson && isTrainableMoment(lesson)) return [lesson];
    const bestLine = over ? [] : playLine(board, start.pv, queueOnly ? 1 : 6).steps;
    const best = bestLine[0];
    const capturesLoosePiece = (position: Chess, uci: string | undefined) => {
      if (!uci) return false;
      const to = uci.slice(2, 4) as Square, victim = position.get(to);
      return victim && "nbrq".includes(victim.type) && !position.isAttacked(to, victim.color);
    };
    const hangs = capturesLoosePiece(new Chess(end.fen), end.pv[0]);
    const take = capturesLoosePiece(board, best?.uci);
    const kind = grade === "blunder" ? "blunder" : "mistake";
    return [{
      gameId, pgnHash, profileId, revisionId, momentId: gameId + ":ply:" + ply,
      ply, moveNumber, fen: start.fen, playedUci: move.uci, playedSan: san,
      beforeWin: before, afterWin: after, drop: move.loss, kind, tags: [], patternKey: kind,
      ...(hangs || take ? { motif: ["hangingPiece"], side: hangs ? "defend" : "attack" }
        : best?.san.endsWith("#") ? { motif: ["mateIn1"], side: "attack" } : {}),
      bestUci: best?.uci ?? null, bestSan: best?.san ?? null,
      evidence: {
        classifierVersion: over ? "game-over" : "game-sheet-v1",
        bestLine, punishLine: queueOnly ? [] : playLine(new Chess(end.fen), end.pv).steps,
        cpBefore: start.cp, cpAfter: -end.cp, mateBefore: start.mate, mateAfter: end.mate == null ? null : -end.mate,
      },
    }];
  });
}
