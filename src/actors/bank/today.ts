import { costOf, missedBy, outweighs } from "../../domain/reason.ts";
import type { MomentRecord, TimeClass } from "../../domain/types.ts";
import type { RawAccess } from "rivetkit/db";
import { gamePractice, isReady, positionKey, practiceHistory, practiceIndex, readyPositions, type PracticeCache } from "./practice.ts";
import { playedKinds, playerRating } from "../../progress/rating.ts";
import { getPlayerProgress } from "../../progress/query.ts";
import { coachRecalls } from "./recalls.ts";
import { learnedLines } from "./lines.ts";

// Belongs to a cached projection in practice.ts, which is replaced when its game is reviewed again.
const boards = new WeakMap<object, Promise<readonly MomentRecord[]>>();

function practiceOf(sql: RawAccess, game: { gameId: string; items: object }, profileId: string) {
  let practice = boards.get(game.items);
  if (!practice) {
    boards.set(game.items, practice = gamePractice(sql, game.gameId, profileId));
    practice.catch(() => boards.delete(game.items));
  }
  return practice;
}

/** A game for the warm-up: only its moves. The browser finds the boards in it, so the first one is there at once. */
export type WarmGame = { color: "white" | "black"; sans: string[] };
/** Newest first. More than enough for weeks, and small to send. */
const WARM_GAMES = 60;
/** The moves of a game from the usual start, without clocks, comments and move numbers. */
export function movesOf(pgn: string): string[] {
  const text = pgn.replace(/^\s*\[.*\]\s*$/gm, "");
  if (/^\s*\[(SetUp|FEN)\s/m.test(pgn)) return [];
  return text.replace(/\{[^}]*\}|\([^()]*\)|;.*$|\$\d+/gm, " ").replace(/\d+\.+/g, " ").split(/\s+/)
    .filter(token => token && !/^(1-0|0-1|1\/2-1\/2|\*)$/.test(token)).map(token => token.replace(/[!?]+$/, ""));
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

/** The example of one day. Each kind of slip has its own advice, and they take turns: the same sentence every
 * evening is soon read by nobody. One that happened only once waits as long as others keep coming back. */
export function exampleOf<T extends { fen: string; san: string; line: string[]; clear: number }>(examples: readonly T[], day: number): T | null {
  const groups = [...Map.groupBy(examples, ({ fen, san, line }) =>
    line.some(move => move.endsWith("#")) ? "mate" : costOf(fen, san, line, "your")!.kind).values()].sort((a, b) => b.length - a.length);
  const often = groups.filter(group => group.length > 1), turns = often.length > 1 ? often : groups, group = turns[day % turns.length];
  if (!group) return null;
  // The clearest ones of that kind, another one each time.
  const best = Math.max(...group.map(e => e.clear)), pool = group.filter(e => e.clear === best);
  return pool[Math.floor(day / turns.length) % pool.length]!;
}

/** A read-only preview. Ask for the actual assignment only once its board opens. */
export async function todayPlan(sql: RawAccess, bank: object, input: {
  playerId: string; profileId: string; selection?: TimeClass; now: number; since: number;
}, disk?: PracticeCache) {
  const { playerId, profileId, now, since } = input;
  const loading = { pending: true as const, checked: 0, total: 0 };
  const index = await practiceIndex(sql, bank, playerId, profileId, disk, (checked, total) => {
    loading.checked = checked;
    loading.total = total;
  });
  if (!index) return loading;
  const { reviewed } = index;
  // A kind the player never plays has nothing to teach. Before the first rated game every game counts:
  // somebody who only plays friends, or Nemesis, loses to the same mistakes.
  const kinds = await playedKinds(sql);
  const selection = kinds.find(kind => kind === input.selection) ?? kinds[0] ?? null;
  const rated = selection ? reviewed.filter(g => g.time === selection) : reviewed;
  // New mistakes from the chosen kind first. The order is otherwise the one of the practice page.
  const chosen = new Set(rated.map(g => g.gameId));
  const positions = [...index.positions].sort((a, b) => Number(b.clear) - Number(a.clear) || Number(chosen.has(b.gameId)) - Number(chosen.has(a.gameId)));
  const recent = rated.slice(0, 20);
  const themes = new Map<string, number>();
  for (const g of recent) for (const item of g.items) {
    if (!item.counted) continue;
    for (const theme of item.focus.themes) if (isHabit(theme)) themes.set(theme, (themes.get(theme) ?? 0) + 1);
  }
  const cue = [...themes].sort((a,b) => b[1] - a[1])[0]?.[0] ?? "defensiveMove";
  const history = await practiceHistory(sql);
  // The newest loss whose turning point was never tried, first of all one that the board can explain. One that comes back belongs to "Your mistakes":
  // as the lesson it would be the same game as a day or three ago. Without a new one it is still a step of its own.
  const lost = rated.filter(g => g.loss).slice(0, 10).flatMap(loss => {
    const turning = loss.items.find(i => i.primary && !i.hard) ?? loss.items.find(i => i.counted && !i.hard);
    const past = turning && history(turning.fen);
    return turning ? [{ loss, turning, past }] : [];
  });
  const { loss, turning } = lost.find(l => !l.past && l.turning.clear) ?? lost.find(l => !l.past) ?? lost.find(l => isReady(l.past, now)) ?? {};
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
  const habit = { games: costly.length, of: recent.length, example: exampleOf(examples, Math.floor(now / 86_400_000)) };
  // The lesson has its own step. Leave it out before the order is made, or its turn among the new ones is lost.
  const queue = readyPositions(lesson ? positions.filter(p => positionKey(p.fen) !== positionKey(lesson.fen)) : positions, history, now);
  // The warm-up shows what can be taken. It leaves out every position that is practised, even if it came up in another game.
  const played = [...rated, ...reviewed.filter(g => !chosen.has(g.gameId))].slice(0, WARM_GAMES);
  const pgns = new Map((await sql.execute(`SELECT game_id, color, pgn FROM games WHERE game_id IN (${played.map(() => "?").join()})`,
    ...played.map(g => g.gameId))).map(row => [String(row.game_id), row]));
  const games: WarmGame[] = played.flatMap(({ gameId }) => {
    const row = pgns.get(gameId), sans = row ? movesOf(String(row.pgn)) : [];
    return sans.length ? [{ color: row!.color === "black" ? "black" as const : "white" as const, sans }] : [];
  });
  const warm = { games, avoid: positions.map(item => positionKey(item.fen)), rating: await playerRating(sql, selection) };
  const fresh = since ? reviewed.filter(g => g.imported > since).length : 0;
  const { ownPractice } = await getPlayerProgress(sql, { playerId, profileId, now, ...(selection && { selection }), games: 10, weeks: 1 }, bank, disk, index);
  // Keep the instant so the browser can bucket activity by its local date.
  const attempts = await sql.execute(`SELECT DISTINCT CAST(committed_at/60000 AS INTEGER) AS minute FROM drill_attempts
    WHERE json_extract(receipt, '$.status') IN ('graded','puzzle-complete')`);
  const active = [...attempts.map(d => Number(d.minute) * 60000), ...(await coachRecalls(sql)).map(r => r.at)];
  const lines = (await learnedLines(sql, now)).filter(line => line.due);
  // The next boards of one day. `due` counts them all.
  return { pending: false as const, queue: queue.slice(0, 200).map(r => r.item.momentId), due: queue.filter(r => r.due).length,
    warm, lesson, lines, cue, habit, active, ownPractice, recent: { count: fresh }, selection, kinds };
}

export type TodayPlan = Extract<Awaited<ReturnType<typeof todayPlan>>, { pending: false }>;
