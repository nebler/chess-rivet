import type { RawAccess } from "rivetkit/db";
import { leadInMoves } from "./drills.ts";
import type { Level } from "../../domain/level.ts";
import { blitzRound, type BlitzCandidate, type BlitzProfile, type BlitzPuzzle } from "../../puzzles/blitz.ts";
import { readCatalog } from "../../puzzles/catalog.ts";
import { eligible } from "../../puzzles/eligible-sql.ts";
import { isPlain, wasWinning } from "../../puzzles/eligibility.ts";
import { readSkill, validBlitz } from "../../puzzles/skill.ts";

/** The next round, as hard as all practice so far says. */
export async function nextBlitz(sql: RawAccess, profileId: string, now: number) {
  const { points, level } = await readSkill(sql, now);
  const [profile, catalog] = await Promise.all([blitzProfile(sql, profileId, level), readCatalog()]);
  return blitzContext(sql, blitzRound(catalog.puzzles, profile, points), profileId);
}

/** Keep the answers of a round and say whether the next one gets harder or easier. Null when they make no sense. */
export async function saveBlitz(sql: RawAccess, input: unknown, now: number): Promise<{ change: -1 | 0 | 1 } | null> {
  if (!validBlitz(input)) return null;
  const ratings = new Map((await readCatalog()).puzzles.map(p => [p.id, p.rating]));
  const before = await readSkill(sql, now);
  for (const [i, { puzzleId, clean }] of input.answers.entries()) {
    const rating = ratings.get(puzzleId);
    // One after the other in time, because the order moves the result.
    if (rating) await sql.execute("INSERT OR IGNORE INTO blitz_answers (id, puzzle_id, rating, clean, at) VALUES (?, ?, ?, ?, ?)",
      input.round + ":" + puzzleId, puzzleId, rating, Number(clean), now - input.answers.length + i);
  }
  const moved = (await readSkill(sql, now)).points - before.points;
  return { change: moved > 30 ? 1 : moved < -30 ? -1 : 0 };
}

/** The actor's database is player-scoped. Only use the active review of each current PGN. */
export async function blitzProfile(sql: RawAccess, profileId: string, level: Level = 0): Promise<BlitzProfile> {
  const rows = await sql.execute(
    `WITH recent AS (
      SELECT g.game_id, g.pgn_hash, g.time_class, g.color, g.opponent, g.result,
        r.profile_id, r.insights_json,
        row_number() OVER (PARTITION BY g.time_class ORDER BY g.played_at DESC, g.game_id DESC) AS rank
      FROM games g JOIN reviews r USING (game_id, pgn_hash)
      WHERE g.provider = 'chesscom' AND g.rated = 1 AND g.time_class IN ('blitz', 'rapid')
        AND r.profile_id = ? AND r.review_committed_at IS NOT NULL
    )
    SELECT g.game_id, g.time_class, g.color, g.opponent, g.result,
      m.pgn_hash, m.ply, m.moment_id, m.fen, m.move_number, m.played_san, m.best_uci, m.best_san, m.evidence_json, m.motif, (${eligible}) AS trainable,
      EXISTS (SELECT 1 FROM json_each(g.insights_json) i
        WHERE json_extract(i.value, '$.kind') = 'time-pressure'
        AND json_extract(i.value, '$.ply') = m.ply) AS pressure
    FROM recent g JOIN moments m USING (game_id, pgn_hash, profile_id)
    WHERE g.rank <= 50 ORDER BY g.rank, m.drop_points DESC`,
    profileId,
  );

  const own: BlitzCandidate[] = [];
  const counts = { blitz: new Map<string, Set<string>>(), rapid: new Map<string, Set<string>>() };
  for (const row of rows) {
    const group = row.time_class === "blitz" ? "blitz" : "rapid";
    const themes: string[] = JSON.parse(String(row.motif ?? "[]"));
    for (const theme of themes) {
      const games = counts[group].get(theme) ?? new Set<string>();
      games.add(String(row.game_id));
      counts[group].set(theme, games);
    }
    if (group !== "blitz" || !row.trainable) continue;
    if (String(row.fen).split(" ")[1] !== (row.color === "white" ? "w" : "b")) continue;
    const mistake = { fen: String(row.fen), playedSan: String(row.played_san), bestSan: String(row.best_san), evidence: JSON.parse(String(row.evidence_json)) };
    if (!wasWinning(mistake) || level > 1 && isPlain(mistake)) continue;
    own.push({
      outcome: row.result as BlitzCandidate["outcome"],
      gameId: String(row.game_id), pgnHash: String(row.pgn_hash),
      ply: Number(row.ply), momentId: String(row.moment_id),
      fen: String(row.fen), solution: String(row.best_uci),
      opponent: String(row.opponent), moveNumber: Number(row.move_number),
      played: String(row.played_san), pressure: Boolean(row.pressure),
    });
  }
  const recurring = (group: keyof typeof counts) => [...counts[group]]
    .filter(([, games]) => games.size >= 2)
    .map(([theme, games]) => ({ theme, games: games.size, group }))
    .sort((a, b) => b.games - a.games || a.theme.localeCompare(b.theme));
  return { own, recurring: [...recurring("blitz"), ...recurring("rapid")] };
}

// Parse PGNs only for the selected boards. Never ship the rest of the game.
export async function blitzContext(sql: RawAccess, round: BlitzPuzzle[], profileId: string) {
  for (const item of round) {
    if (item.source !== "own") continue;
    const [row] = await sql.execute(`SELECT g.pgn, g.time_class, g.time_control, m.evidence_json FROM games g
      JOIN moments m USING(game_id, pgn_hash) WHERE m.moment_id=? AND m.pgn_hash=? AND m.profile_id=?`,
      item.momentId, item.pgnHash, profileId);
    if (!row) continue;
    item.timeClass = String(row.time_class);
    item.timeControl = String(row.time_control);
    item.leadIn = leadInMoves(String(row.pgn), item.fen, item.ply, 4);
    item.line = JSON.parse(String(row.evidence_json)).bestLine;
  }
  return round;
}
