import { randomUUID } from "node:crypto";
import type { RawAccess } from "rivetkit/db";
import type { MomentRecord } from "../../domain/types.ts";
import type { DrillPosition, Judgment, Receipt, Submission } from "../../drill/judge.ts";
import { nextDue } from "../../drill/schedule.ts";

export async function migrateDrills(sql: RawAccess) {
  await sql.execute(`CREATE TABLE IF NOT EXISTS drills (
    moment_id TEXT NOT NULL, revision_id TEXT NOT NULL, due_at INTEGER NOT NULL,
    streak INTEGER NOT NULL DEFAULT 0, generation INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (moment_id, revision_id)
  )`);
  await sql.execute(`CREATE INDEX IF NOT EXISTS drills_due ON drills (due_at)`);
  await sql.execute(`CREATE TABLE IF NOT EXISTS drill_assignments (
    id TEXT PRIMARY KEY, moment_id TEXT NOT NULL, revision_id TEXT NOT NULL,
    generation INTEGER NOT NULL, position TEXT NOT NULL, expires_at INTEGER NOT NULL,
    consumed_attempt TEXT
  )`);
  await sql.execute(`CREATE INDEX IF NOT EXISTS drill_assignments_source
    ON drill_assignments (moment_id, revision_id, generation, expires_at)`);
  await sql.execute(`CREATE TABLE IF NOT EXISTS drill_attempts (
    id TEXT PRIMARY KEY, assignment_id TEXT NOT NULL, payload TEXT NOT NULL,
    receipt TEXT NOT NULL, committed_at INTEGER NOT NULL
  )`);
}

export async function publishDrill(sql: Pick<RawAccess, "execute">, moment: MomentRecord, now: number) {
  if (!moment.bestUci) return;
  await sql.execute(`INSERT OR IGNORE INTO drills (moment_id, revision_id, due_at)
    VALUES (?, ?, ?)`, moment.momentId, moment.revisionId, now);
}

const current = `FROM drills d JOIN moments m USING (moment_id, revision_id)
  JOIN games g ON g.game_id=m.game_id AND g.pgn_hash=m.pgn_hash`;
const payload = (input: Submission) => JSON.stringify([input.assignmentId, input.move, input.square]);
const drillPosition = (value: unknown) => JSON.parse(String(value)) as DrillPosition;

export class DrillStore {
  constructor(private readonly sql: RawAccess) {}

  async nextAlarm(now: number, profileId: string) {
    const [row] = await this.sql.execute(
      `SELECT MIN(d.due_at) AS next ${current} WHERE d.due_at > ? AND m.profile_id = ?`, now, profileId);
    return row?.next == null ? null : Number(row.next);
  }

  async next(now: number, profileId: string) {
    return this.sql.transaction(async (tx) => {
      // Existing banks published moments before drill rows existed.
      await tx.execute(`INSERT OR IGNORE INTO drills (moment_id, revision_id, due_at)
        SELECT moment_id, revision_id, ? FROM moments WHERE profile_id = ? AND best_uci IS NOT NULL`, now, profileId);
      const [summary] = await tx.execute(`SELECT
        COUNT(CASE WHEN d.due_at <= ? THEN 1 END) AS due,
        MIN(CASE WHEN d.due_at > ? THEN d.due_at END) AS next
        ${current} WHERE m.profile_id = ?`, now, now, profileId);
      const queue = { due: Number(summary?.due ?? 0), nextDueAt: summary?.next == null ? null : Number(summary.next) };
      if (!queue.due) return { ...queue, assignment: null };
      const [row] = await tx.execute(`SELECT d.*, m.fen, m.ply, m.kind, m.evidence_json,
        g.pgn, r.profile_fingerprint ${current} LEFT JOIN reviews r
          ON r.game_id=m.game_id AND r.pgn_hash=m.pgn_hash AND r.profile_id=m.profile_id
        WHERE d.due_at <= ? AND m.profile_id = ?
        ORDER BY d.due_at, g.played_at DESC, d.moment_id, d.revision_id LIMIT 1`, now, profileId);
      if (!row) return { ...queue, assignment: null };
      const [active] = await tx.execute(`SELECT id, position FROM drill_assignments
        WHERE moment_id=? AND revision_id=? AND generation=? AND expires_at>? AND consumed_attempt IS NULL
        LIMIT 1`, row.moment_id!, row.revision_id!, row.generation!, now);
      const id = active ? String(active.id) : randomUUID();
      const position: DrillPosition = active ? drillPosition(active.position) : {
        fen: String(row.fen), ply: Number(row.ply), kind: String(row.kind), pgn: String(row.pgn),
        fingerprint: row.profile_fingerprint == null ? null : String(row.profile_fingerprint),
        evidence: JSON.parse(String(row.evidence_json)),
      };
      if (!active) {
        await tx.execute(`INSERT INTO drill_assignments
          (id, moment_id, revision_id, generation, position, expires_at)
          VALUES (?, ?, ?, ?, ?, ?)`, id, row.moment_id!, row.revision_id!, row.generation!,
          JSON.stringify(position), now + 30 * 60_000);
      }
      return { ...queue, assignment: { id, fen: position.fen, kind: position.kind } };
    });
  }

  async receipt(input: Submission, sql: Pick<RawAccess, "execute"> = this.sql) {
    const [row] = await sql.execute("SELECT payload, receipt FROM drill_attempts WHERE id=?", input.attemptId);
    if (!row) return null;
    return row.payload === payload(input)
      ? JSON.parse(String(row.receipt)) as Receipt : { status: "conflict" } as const;
  }

  async submit(input: Submission, now: () => number, judge: (position: DrillPosition) => Promise<Judgment>) {
    const prior = await this.receipt(input);
    if (prior) return prior;
    const [assignment] = await this.sql.execute(
      "SELECT * FROM drill_assignments WHERE id=?", input.assignmentId);
    if (!assignment || Number(assignment.expires_at) <= now()) return { status: "expired" } as const;
    if (assignment.consumed_attempt) return await this.receipt(input) ?? { status: "consumed" } as const;
    const verdict = await judge(drillPosition(assignment.position));
    if (verdict.status !== "graded") return await this.receipt(input) ?? verdict;

    return this.sql.transaction(async (tx) => {
      const committed = await this.receipt(input, tx);
      if (committed) return committed;
      const at = now();
      if (Number(assignment.expires_at) <= at) return { status: "expired" } as const;
      const [drill] = await tx.execute(`SELECT streak FROM drills
        WHERE moment_id=? AND revision_id=? AND generation=?`,
        assignment.moment_id!, assignment.revision_id!, assignment.generation!);
      if (!drill) return { status: "consumed" } as const;
      const due = nextDue(Number(drill.streak), verdict.movePassed && verdict.squarePassed !== false, at);
      const result: Receipt = { ...verdict, attemptId: input.attemptId, dueAt: due.dueAt };

      await tx.execute(`INSERT INTO drill_attempts (id, assignment_id, payload, receipt, committed_at)
        VALUES (?, ?, ?, ?, ?)`, input.attemptId, input.assignmentId, payload(input), JSON.stringify(result), at);
      await tx.execute("UPDATE drill_assignments SET consumed_attempt=? WHERE id=?", input.attemptId, input.assignmentId);
      await tx.execute(`UPDATE drills SET streak=?, due_at=?, generation=generation+1
        WHERE moment_id=? AND revision_id=?`, due.streak, due.dueAt, assignment.moment_id!, assignment.revision_id!);
      return result;
    });
  }
}
