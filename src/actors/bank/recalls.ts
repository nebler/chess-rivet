import type { RawAccess } from "rivetkit/db";
import { coachResult } from "../../domain/coach.ts";
import { recallOutcome, recallTheme } from "../../domain/recall.ts";

/** Match a generated Coach exercise to its original scan by hash AND
 * zero-based ply. A fresh test never solves the cue board it was based on. */
export async function coachRecalls(sql: RawAccess) {
  const rows = await sql.execute("SELECT result FROM coach_attempts WHERE mode='recall' ORDER BY completed_at");
  const recalls = rows.flatMap(row => {
    const r = coachResult(JSON.parse(String(row.result)));
    if (!r || r.pending) return [];
    const outcome = recallOutcome(r);
    if (outcome !== "remembered" && outcome !== "missed") return [];
    const [, , hash, ply] = r.id.split(":");
    return [{ at: r.at, theme: recallTheme(r.id), clean: outcome === "remembered", hash, ply }];
  });
  const targets = recalls.filter(r => r.hash).map(r => [r.hash, "ply:" + r.ply]);
  const positions = targets.length ? await sql.execute(`SELECT DISTINCT e.pgn_hash, e.step_key, e.fen
    FROM evaluations e JOIN games g USING(game_id, pgn_hash)
    WHERE (e.pgn_hash, e.step_key) IN (SELECT value->>0, value->>1 FROM json_each(?))`, JSON.stringify(targets)) : [];
  const fens = new Map(positions.map(r => [r.pgn_hash + ":" + r.step_key, String(r.fen)]));
  return recalls.map(r => ({ ...r, fen: fens.get(r.hash + ":ply:" + r.ply) }));
}
