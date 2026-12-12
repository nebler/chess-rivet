import { setImmediate } from "node:timers/promises";
import { Chess } from "chess.js";
import type { KingGame, KingSource } from "../actors/bank/king-practice.ts";
import type { KingHistory, KingPosition } from "../domain/king-practice.ts";

// Chess.com playedAt is the game's end. An earlier end proves the whole
// game preceded practice. A later end alone cannot rule out overlap.
function eligibleTime(board: Chess, end: number, second: number, after: boolean) {
  if (!Number.isSafeInteger(end) || end <= 0 || (after ? end <= second : end >= second)) return false;
  const { UTCDate, UTCTime } = board.getHeaders();
  if (!UTCDate && !UTCTime) return !after;
  if (!UTCDate || !UTCTime || !/^\d{4}\.\d{2}\.\d{2}$/.test(UTCDate) || !/^\d{2}:\d{2}:\d{2}$/.test(UTCTime)) return false;
  const iso = UTCDate.replaceAll(".", "-") + "T" + UTCTime + ".000Z";
  const start = Date.parse(iso);
  return Number.isFinite(start) && new Date(start).toISOString() === iso
    && start <= end * 1000 && (!after || start > second * 1000);
}

// A null chance still belongs in the window. An unreadable record does not.
async function firstChance({ pgn, ...game }: KingGame, second: number, after: boolean) {
  await setImmediate();
  try {
    const source = new Chess();
    source.loadPgn(pgn);
    if (!eligibleTime(source, game.playedAt, second, after)) return;
    const moves = source.history({ verbose: true });
    if (!moves.length) return;
    for (const [ply, move] of moves.entries()) {
      if (ply && ply % 16 === 0) await setImmediate();
      if (move.color !== game.color[0]) continue;
      // chess.js generates SAN (including #) for all legal moves. Checking
      // the recorded move independently accepts every mating alternative.
      const board = new Chess(move.before);
      const san = board.moves().find(candidate => candidate.endsWith("#"));
      if (!san) continue;
      const position: KingPosition = { ...game, ply, fen: move.before, mate: board.move(san).lan, played: move.lan };
      return { position, converted: move.san.endsWith("#") };
    }
    return null;
  } catch {
    return;
  }
}

export async function kingHistory(source: KingSource): Promise<KingHistory> {
  const result: KingHistory = {
    lesson: source?.lesson ?? null, later: [], reviewed: 0,
    before: { chances: 0, converted: 0 }, after: { chances: 0, converted: 0 },
  };
  if (!source || !source.after.length) return result;
  const { second } = source;
  // Pair the nearest eligible games, never the nearest successes. These
  // descriptive samples are small and don't control for difficulty.
  async function* window(games: KingGame[], after: boolean) {
    let sampled = 0;
    for (const game of games) {
      const chance = await firstChance(game, second, after);
      if (chance === undefined) continue;
      yield chance;
      if (++sampled === 16) return;
    }
  }
  const earlier = window(source.before, false);
  for await (const later of window(source.after, true)) {
    // A later game is playable even without a paired game for the comparison.
    if (later) result.later.push(later.position);
    const prior = await earlier.next();
    if (prior.done) continue;
    if (prior.value) {
      result.before.chances++;
      if (prior.value.converted) result.before.converted++;
    }
    if (later) {
      result.after.chances++;
      if (later.converted) result.after.converted++;
    }
    result.reviewed++;
  }
  return result;
}
