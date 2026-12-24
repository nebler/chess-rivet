import { attackTargets } from "../../puzzles/attacks.ts";
import { costOf, missedBy, outweighs } from "../../domain/reason.ts";
import type { MomentRecord } from "../../domain/types.ts";
import type { Warm } from "../../progress/evidence.ts";
import type { RawAccess } from "rivetkit/db";
import { gamePractice, isReady, positionKey, practiceHistory, practiceIndex, readyPositions, type PracticeCache } from "./practice.ts";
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

/** Themes a player can act on before every move. The kind of endgame is not one of them. */
const isHabit = (theme: string) => theme !== "advantage" && theme !== "recapture" && !/endgame/i.test(theme);

const replies = (m: MomentRecord) => m.evidence?.punishLine?.map(step => step.san) ?? [];

/**
 * How well this mistake shows a habit: not at all when the board can't prove what it cost, best when
 * a whole piece (or the king) falls at once. A pawn, or a piece three moves later, is harder to see.
 * Not at all either when the review of that game makes another point: a win that was missed.
 */
function clarity(m: MomentRecord) {
  const line = replies(m);
  try {
    if (line.some(san => san.endsWith("#"))) return 2;
    const cost = costOf(m.fen, m.playedSan, line, "your");
    const best = m.evidence?.bestLine?.map(step => step.san) ?? [];
    return !cost || outweighs(missedBy(m.fen, m.playedSan, best, line, "you"), cost) ? 0 : 1 + Number(cost.gain >= 2 && (cost.at === 0 || cost.kind === "fork"));
  } catch { return 0; }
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
    for (const theme of item.focus.themes) if (isHabit(theme)) themes.set(theme, (themes.get(theme) ?? 0) + 1);
  }
  const cue = [...themes].sort((a,b) => b[1] - a[1])[0]?.[0] ?? "defensiveMove";
  const history = await practiceHistory(sql);
  // The newest loss whose turning point is still open. Without a new game the same board would be the lesson
  // every day. The one just answered stays, so the step can still offer its replay.
  const [lost] = rated.filter(g => g.loss).slice(0, 10).flatMap(loss => {
    const turning = loss.items.find(i => i.primary && !i.hard) ?? loss.items.find(i => i.counted && !i.hard);
    const past = turning && history(turning.fen);
    return turning && (!past || isReady(past, now) || now - past.at < 6 * 3_600_000) ? [{ loss, turning }] : [];
  });
  const { loss, turning } = lost ?? {};
  const moment = turning && loss && (await practiceOf(sql, loss, profileId)).find(m => m.ply === turning.ply);
  const reply = moment?.evidence.punishLine[0];
  const lesson = moment && reply && loss ? {
    momentId: moment.momentId, fen: moment.fen, reply, line: replies(moment),
    opponent: loss.opponent, moveNumber: moment.moveNumber, san: moment.playedSan,
    origin: { gameId: loss.gameId, pgnHash: moment.pgnHash, ply: moment.ply },
  } : null;
  // What the habit cost in the player's own games. Another one each day, so it stays worth looking at.
  const costs = (item: typeof recent[number]["items"][number]) =>
    item.counted && item.focus.side !== "attack" && item.focus.themes.some(theme => theme === cue);
  const costly = recent.filter(g => g.items.some(costs));
  const examples = [];
  for (const game of costly.slice(0, 8)) {
    const moments = await practiceOf(sql, game, profileId);
    for (const item of game.items) {
      if (!costs(item)) continue;
      const m = moments.find(m => m.ply === item.ply), clear = m ? clarity(m) : 0;
      if (!m || !clear) continue;
      examples.push({ gameId: game.gameId, ply: m.ply, fen: m.fen, san: m.playedSan, line: replies(m), moveNumber: m.moveNumber, opponent: game.opponent, clear });
      break;
    }
  }
  const best = Math.max(...examples.map(e => e.clear)), pool = examples.filter(e => e.clear === best).slice(0, 5);
  const habit = { games: costly.length, of: recent.length, example: pool[Math.floor(now / 86_400_000) % pool.length] ?? null };
  // The lesson has its own step. Leave it out before the order is made, or its turn among the new ones is lost.
  const queue = readyPositions(lesson ? positions.filter(p => positionKey(p.fen) !== positionKey(lesson.fen)) : positions, history, now);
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
  const fresh = since ? reviewed.filter(g => g.imported > since).length : 0;
  const { ownPractice } = await getPlayerProgress(sql, { ...input, games: 10, weeks: 1 }, bank, disk, index);
  // Keep the instant so the browser can bucket activity by its local date.
  const attempts = await sql.execute(`SELECT DISTINCT CAST(committed_at/60000 AS INTEGER) AS minute FROM drill_attempts
    WHERE json_extract(receipt, '$.status') IN ('graded','puzzle-complete')`);
  const active = [...attempts.map(d => Number(d.minute) * 60000), ...(await coachRecalls(sql)).map(r => r.at)];
  // The next boards of one day. `due` counts them all.
  return { pending: false as const, queue: queue.slice(0, 200).map(r => r.item.momentId), due: queue.filter(r => r.due).length,
    warm, lesson, cue, habit, active, ownPractice, recent: { count: fresh } };
}

export type TodayPlan = Extract<Awaited<ReturnType<typeof todayPlan>>, { pending: false }>;
