import { attackTargets } from "../../puzzles/attacks.ts";
import type { MomentRecord } from "../../domain/types.ts";
import type { Warm } from "../../progress/evidence.ts";
import type { RawAccess } from "rivetkit/db";
import { gamePractice, positionKey, practiceHistory, practiceIndex, readyPositions, type PracticeCache } from "./practice.ts";
import { getPlayerProgress } from "../../progress/query.ts";
import { coachRecalls } from "./recalls.ts";

// Both belong to a cached projection in practice.ts, which is replaced when its game is reviewed again.
const attacked = new WeakMap<Warm, string[]>();
const boards = new WeakMap<object, Promise<readonly MomentRecord[]>>();

function targetsOf(item: Warm) {
  let targets = attacked.get(item);
  if (!targets) attacked.set(item, targets = attackTargets(item.fen, item.to));
  return targets;
}

function practiceOf(sql: RawAccess, game: { gameId: string; items: object }, profileId: string) {
  let practice = boards.get(game.items);
  if (!practice) {
    boards.set(game.items, practice = gamePractice(sql, game.gameId, profileId));
    practice.catch(() => boards.delete(game.items));
  }
  return practice;
}

/** A read-only preview. Ask for the actual assignment only once its board opens. */
export async function todayPlan(sql: RawAccess, bank: object, input: {
  playerId: string; profileId: string; selection: "blitz" | "rapid"; now: number; since: number;
}, disk?: PracticeCache) {
  const { playerId, profileId, selection, now, since } = input;
  const loading = { pending: true as const, checked: 0, total: 0 };
  const index = await practiceIndex(sql, bank, playerId, profileId, disk, (checked, total) => {
    loading.checked = checked;
    loading.total = total;
  });
  if (!index) return loading;
  const { positions, reviewed } = index;
  const rated = reviewed.filter(g => g.time === selection);
  const recent = rated.slice(0, 20);
  const themes = new Map<string, number>();
  for (const g of recent) for (const item of g.items) {
    if (!item.counted) continue;
    for (const theme of item.focus.themes) if (theme !== "advantage") themes.set(theme, (themes.get(theme) ?? 0) + 1);
  }
  const cue = [...themes].sort((a,b) => b[1] - a[1])[0]?.[0] ?? "defensiveMove";
  const loss = rated.find(g => g.loss);
  const turning = loss?.items.find(i => i.primary) ?? loss?.items.find(i => i.counted);
  const moment = turning && loss && (await practiceOf(sql, loss, profileId)).find(m => m.ply === turning.ply);
  const reply = moment?.evidence.punishLine[0];
  const lesson = moment && reply && loss ? {
    momentId: moment.momentId, fen: moment.fen, reply,
    opponent: loss.opponent, moveNumber: moment.moveNumber, san: moment.playedSan,
    origin: { gameId: loss.gameId, pgnHash: moment.pgnHash, ply: moment.ply },
  } : null;
  const history = await practiceHistory(sql);
  const ready = readyPositions(positions, history, now);
  const queue = ready.filter(r => !lesson || positionKey(r.item.fen) !== positionKey(lesson.fen));
  // A warm-up gives away the attacked square. Keep those boards out of
  // the timed exercises, even if they came from another game.
  const seen = new Set(positions.map(item => positionKey(item.fen)));
  const warm = [...rated, ...reviewed.filter(g => g.time !== selection)].flatMap(g => g.warm).filter(item => {
    const key = positionKey(item.fen);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, 120).map(item => ({ ...item, targets: targetsOf(item) }))
    .filter(item => item.targets.length);
  const fresh = since ? reviewed.filter(g => g.imported > since) : [];
  const biggest = fresh.flatMap(g => g.items).filter(m => m.counted).sort((a,b) => b.drop - a.drop)[0];
  const { ownPractice, evidence } = await getPlayerProgress(sql, { ...input, games: 10, weeks: 1 }, bank, disk, index);
  // Keep the instant so the browser can bucket activity by its local date.
  const attempts = await sql.execute(`SELECT DISTINCT CAST(committed_at/60000 AS INTEGER) AS minute FROM drill_attempts
    WHERE json_extract(receipt, '$.status') IN ('graded','puzzle-complete')`);
  const active = [...attempts.map(d => Number(d.minute) * 60000), ...(await coachRecalls(sql)).map(r => r.at)];
  // The next boards of one day. `due` counts them all.
  return { pending: false as const, queue: queue.slice(0, 200).map(r => r.item.momentId), due: queue.filter(r => r.due).length,
    warm, lesson, cue, active, ownPractice, evidence, recent: { count: fresh.length,
      biggest: biggest && { id: biggest.momentId, number: biggest.moveNumber, san: biggest.playedSan } } };
}

export type TodayPlan = Extract<Awaited<ReturnType<typeof todayPlan>>, { pending: false }>;
