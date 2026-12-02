import { randomUUID } from "node:crypto";
import { Chess } from "chess.js";
import { CONVERSION_VERSION, type ConversionEntry } from "../../domain/classify-conversion.ts";
import { endingTheme, explainPuzzleMove } from "../../domain/motifs.ts";
import { moveUci } from "../../drill/judge.ts";
import { asStep, readCatalog } from "../../puzzles/catalog.ts";
import { catalogAssignment, lineHints, migratePuzzles, recordResult, saveDailySet } from "../../puzzles/daily.ts";
import type { CatalogEntry, OwnEntry } from "../../puzzles/daily.ts";
import { momentFocus } from "../../puzzles/match.ts";
import type { AttemptReceipt, CatalogReceipt, CatalogTurn, DailyQueue, Deferral } from "../../puzzles/types.ts";
import type { RawAccess } from "rivetkit/db";
import type { MomentKind, MomentRecord, MomentRuleTags } from "../../domain/types.ts";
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
  await sql.execute("CREATE INDEX IF NOT EXISTS drill_assignments_expiry ON drill_assignments (expires_at)");
  await sql.execute(`CREATE TABLE IF NOT EXISTS drill_attempts (
    id TEXT PRIMARY KEY, assignment_id TEXT NOT NULL, payload TEXT NOT NULL,
    receipt TEXT NOT NULL, committed_at INTEGER NOT NULL
  )`);
  await sql.execute(`CREATE TABLE IF NOT EXISTS conversion_entries (
    game_id TEXT NOT NULL, profile_id TEXT NOT NULL, version INTEGER NOT NULL,
    pgn_hash TEXT NOT NULL, entry_ply INTEGER NOT NULL, material TEXT NOT NULL,
    result TEXT NOT NULL, termination TEXT NOT NULL, PRIMARY KEY (game_id, profile_id, version, pgn_hash)
  )`);
  await migratePuzzles(sql);
}

/** Call inside the fenced review commit, including for reviews with no moments. */
export async function saveConversionEntry(
  sql: Sql, review: { gameId: string; profileId: string; pgnHash: string }, conversion: ConversionEntry | null,
) {
  const { gameId, profileId, pgnHash } = review;
  if (!conversion) {
    await sql.execute("DELETE FROM conversion_entries WHERE game_id=? AND profile_id=? AND version=? AND pgn_hash=?",
      gameId, profileId, CONVERSION_VERSION, pgnHash);
    return;
  }
  await sql.execute(`INSERT INTO conversion_entries
    (game_id, profile_id, version, pgn_hash, entry_ply, material, result, termination)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (game_id, profile_id, version, pgn_hash) DO UPDATE SET
    entry_ply=excluded.entry_ply, material=excluded.material,
    result=excluded.result, termination=excluded.termination`,
    gameId, profileId, conversion.version, pgnHash, conversion.entryPly, JSON.stringify(conversion.entry),
    conversion.result, conversion.termination);
}

// Keep this predicate aligned with isTrainableMoment in src/puzzles/eligibility.ts.
const eligible = `m.best_uci IS NOT NULL AND m.best_uci <> m.played_uci
  AND json_extract(m.evidence_json, '$.bestLine[0].uci') = m.best_uci AND (
    (m.kind='missed-threat' AND json_extract(m.evidence_json, '$.threat.uci') IS NOT NULL) OR
    (m.kind='thrown-win' AND json_extract(m.evidence_json, '$.conversion.source') IS NOT NULL) OR
    (m.kind='missed-tactic' AND json_array_length(m.motif) > 0
      AND json_array_length(m.evidence_json, '$.explanation') > 0) OR
    (m.kind='blunder' AND (
      json_type(m.evidence_json, '$.tacticalLesson') = 'true' OR
      (m.side IS NOT 'defend' AND json_type(m.evidence_json, '$.tacticalLesson') IS NULL AND (
        (m.best_san LIKE '%#' AND EXISTS (SELECT 1 FROM json_each(m.motif) WHERE value='mateIn1')) OR
        (json_array_length(m.evidence_json, '$.explanation') > 0 AND EXISTS (
          SELECT 1 FROM json_each(m.motif) WHERE value IN ('mateIn1','hangingPiece')
        ))
      ))
    ))
  )`;

export async function publishDrill(sql: Sql, moment: MomentRecord, now: number) {
  await sql.execute(`INSERT OR IGNORE INTO drills (moment_id, revision_id, due_at)
    SELECT moment_id, revision_id, ? FROM moments m WHERE moment_id=? AND revision_id=? AND ${eligible}`,
    now, moment.momentId, moment.revisionId);
}

const current = `FROM drills d JOIN moments m USING (moment_id, revision_id)
  JOIN games g ON g.game_id=m.game_id AND g.pgn_hash=m.pgn_hash AND ${eligible}`;
const payload = (input: Submission) => JSON.stringify([
  input.assignmentId, input.move, input.square,
  ...(input.hinted || input.step !== undefined ? [Boolean(input.hinted), input.step ?? null] : []),
]);
type StoredDrillPosition = Omit<DrillPosition, "pgn"> & { pgn?: string };
const drillPosition = (value: unknown) => JSON.parse(String(value)) as StoredDrillPosition;

async function pruneAssignments(sql: Sql, now: number) {
  await sql.execute("DELETE FROM drill_assignments WHERE expires_at<=?", now);
}

type Sql = Pick<RawAccess, "execute">;
type Row = Record<string, unknown>;
const utcDay = (now: number) => new Date(now).toISOString().slice(0, 10);
function focusFor(row: Row) {
  const kind = String(row.kind) as MomentKind;
  const phase = row.phase as MomentRuleTags["phase"] | null | undefined;
  const side = row.side as MomentRuleTags["side"] | null | undefined;
  const motif = row.motif ? JSON.parse(String(row.motif)) as MomentRuleTags["motif"] | null : null;
  const ending = phase === "endgame" || kind === "thrown-win" ? endingTheme(String(row.fen)) : null;
  const tags = ending ? [...new Set([...(motif ?? []), ending])] : motif;
  return momentFocus(kind, {
    ...(tags?.length ? { motif: tags } : {}),
    ...(side ? { side } : {}),
    ...(phase ? { phase } : {}),
  }, String(row.opening));
}

export class DrillStore {
  constructor(private readonly sql: RawAccess) {}

  async nextAlarm(now: number, profileId: string) {
    await pruneAssignments(this.sql, now);
    const [row] = await this.sql.execute(
      `SELECT MIN(d.due_at) AS next ${current} WHERE d.due_at > ? AND m.profile_id = ?`, now, profileId);
    return row?.next == null ? null : Number(row.next);
  }

  async next(now: number, profileId: string): Promise<DailyQueue> {
    const day = utcDay(now);
    const catalog = await readCatalog();
    return this.sql.transaction(async (tx) => {
      await pruneAssignments(tx, now);
      // Existing banks published moments before drill rows existed.
      await tx.execute(`INSERT OR IGNORE INTO drills (moment_id, revision_id, due_at)
        SELECT moment_id, revision_id, ? FROM moments m WHERE profile_id = ? AND ${eligible}`, now, profileId);
      const [summary] = await tx.execute(`SELECT
        COUNT(CASE WHEN d.due_at <= ? THEN 1 END) AS due,
        MIN(CASE WHEN d.due_at > ? THEN d.due_at END) AS next
        ${current} WHERE m.profile_id = ?`, now, now, profileId);
      const [plan] = await tx.execute("SELECT catalog FROM puzzle_days WHERE profile_id=? AND day=?", profileId, day);
      const [count] = await tx.execute(`SELECT COUNT(*) AS total,
        COUNT(CASE WHEN source='own' THEN 1 END) AS personal FROM puzzle_daily_items
        WHERE profile_id=? AND day=?`, profileId, day);
      const offset = Number(count?.total ?? 0);
      const addOwn = !Number(count?.personal) && Number(summary?.due) > 0;
      const addCatalog = !plan || (plan.catalog !== "ready" && catalog.status === "ready");
      if (addOwn || addCatalog) {
        const personal = addOwn ? await tx.execute(`SELECT m.*, g.opening ${current}
          WHERE d.due_at <= ? AND m.profile_id = ?
          ORDER BY d.due_at, g.played_at DESC, d.moment_id, d.revision_id LIMIT 2`, now, profileId) : [];
        const own: OwnEntry[] = personal.map((row) => ({
          source: "own", momentId: String(row.moment_id), revisionId: String(row.revision_id),
          fen: String(row.fen), focus: focusFor(row),
        }));
        const recent = await tx.execute(`SELECT m.*, g.opening ${current} WHERE m.profile_id=?
          ORDER BY g.played_at DESC, m.moment_id LIMIT 4`, profileId);
        const openings = await tx.execute(`SELECT opening, COUNT(*) AS games FROM
          (SELECT opening FROM games WHERE provider='chesscom' ORDER BY played_at DESC LIMIT 100)
          WHERE opening != '' AND opening NOT IN ('Unknown', 'Unknown opening') GROUP BY opening
          ORDER BY games DESC, opening LIMIT 8`);
        const selectedCatalog = addCatalog ? catalog : {
          status: plan?.catalog === "ready" ? "ready" as const : catalog.status, puzzles: [],
        };
        await saveDailySet(tx, profileId, day, selectedCatalog, own, recent.map(focusFor),
          openings.map((row) => String(row.opening)), offset);
      }
      const items = await tx.execute(`SELECT * FROM puzzle_daily_items
        WHERE profile_id=? AND day=? AND retired=0 ORDER BY ordinal`, profileId, day);
      let assignment: DailyQueue["assignment"] = null;
      let total = items.length;
      for (const item of items) {
        if (item.clean != null) continue;
        if (item.source === "lichess") {
          assignment = catalogAssignment(String(item.assignment_id), JSON.parse(String(item.position)) as CatalogEntry,
            Number(item.cursor), Boolean(item.hinted));
        } else {
          const { momentId, revisionId } = JSON.parse(String(item.position)) as OwnEntry;
          assignment = await this.ownAssignment(tx, momentId, revisionId, now, profileId, String(item.id));
          if (!assignment) {
            await tx.execute("UPDATE puzzle_daily_items SET retired=1 WHERE id=?", String(item.id));
            total--;
            continue;
          }
        }
        break;
      }
      const [saved] = await tx.execute("SELECT catalog FROM puzzle_days WHERE profile_id=? AND day=?", profileId, day);
      const completed = items.filter((item) => item.clean != null);
      const firstMiss = completed.toReversed().findIndex((item) => !item.clean);
      return {
        day, due: Number(summary?.due ?? 0), nextDueAt: summary?.next == null ? null : Number(summary.next),
        assignment, catalog: saved?.catalog === "ready" ? "ready" : catalog.status, total, completed: completed.length,
        clean: completed.filter((item) => item.clean).length, streak: firstMiss < 0 ? completed.length : firstMiss,
      };
    });
  }

  async forMoment(now: number, profileId: string, momentId: string): Promise<DailyQueue> {
    return this.sql.transaction(async (tx) => {
      await pruneAssignments(tx, now);
      // The report may reference a moment reviewed before drill rows were introduced.
      await tx.execute(`INSERT OR IGNORE INTO drills (moment_id, revision_id, due_at)
        SELECT moment_id, revision_id, ? FROM moments m
        WHERE moment_id=? AND profile_id=? AND ${eligible}`, now, momentId, profileId);
      const [row] = await tx.execute(`SELECT m.game_id, m.revision_id, d.due_at ${current}
        WHERE m.moment_id=? AND m.profile_id=?`, momentId, profileId);
      const dueAt = row ? Number(row.due_at) : null;
      const assignment = row && dueAt !== null && dueAt <= now
        ? await this.ownAssignment(tx, momentId, String(row.revision_id), now, profileId) : null;
      return {
        day: utcDay(now), practice: { gameId: row ? String(row.game_id) : null },
        due: Number(Boolean(assignment)), nextDueAt: dueAt !== null && dueAt > now ? dueAt : null,
        assignment, catalog: "missing", total: Number(Boolean(assignment)), completed: 0, clean: 0, streak: 0,
      };
    });
  }

  private async ownAssignment(tx: Sql, momentId: string, revisionId: string, now: number, profileId: string, dailyItemId?: string) {
    const [row] = await tx.execute(`SELECT m.*, d.generation, g.opponent, g.opening, r.profile_fingerprint
      ${current} LEFT JOIN reviews r
        ON r.game_id=m.game_id AND r.pgn_hash=m.pgn_hash AND r.profile_id=m.profile_id
      WHERE d.moment_id=? AND d.revision_id=? AND d.due_at<=? AND m.profile_id=?`,
      momentId, revisionId, now, profileId);
    if (!row) return null;
    const [active] = await tx.execute(`SELECT id, position FROM drill_assignments
      WHERE moment_id=? AND revision_id=? AND generation=? AND expires_at>? AND consumed_attempt IS NULL
      LIMIT 1`, momentId, revisionId, Number(row.generation), now);
    const id = active ? String(active.id) : randomUUID();
    const context = {
      opponent: String(row.opponent), moveNumber: Number(row.move_number),
      playedSan: String(row.played_san),
    };
    const position: StoredDrillPosition = active ? drillPosition(active.position) : {
      fen: String(row.fen), ply: Number(row.ply), kind: String(row.kind),
      fingerprint: row.profile_fingerprint == null ? null : String(row.profile_fingerprint),
      evidence: JSON.parse(String(row.evidence_json)),
      review: { themes: focusFor(row).themes, profileId },
    };
    if (!active) {
      await tx.execute(`INSERT INTO drill_assignments
        (id, moment_id, revision_id, generation, position, expires_at)
        VALUES (?, ?, ?, ?, ?, ?)`, id, momentId, revisionId, Number(row.generation),
        JSON.stringify(position), now + 30 * 60_000);
    }
    await tx.execute("UPDATE puzzle_daily_items SET assignment_id=NULL WHERE assignment_id=? AND day<>?", id, utcDay(now));
    if (dailyItemId !== undefined) {
      await tx.execute("UPDATE puzzle_daily_items SET assignment_id=? WHERE id=?", id, dailyItemId);
    } else {
      await tx.execute(`UPDATE puzzle_daily_items SET assignment_id=? WHERE profile_id=? AND day=?
        AND source='own' AND retired=0 AND clean IS NULL
        AND json_extract(position, '$.momentId')=? AND json_extract(position, '$.revisionId')=?`,
        id, profileId, utcDay(now), momentId, revisionId);
    }
    const threat = position.kind === "missed-threat" ? position.evidence.threat : undefined;
    const prompt = threat ? "Find the piece your opponent could capture on their next move."
      : position.kind === "thrown-win" ? "Look for a move that keeps your winning position."
      : position.kind === "missed-tactic" ? "Look at your checks, captures and threats."
      : "Check what your opponent can do after your candidate move.";
    const hints = lineHints(position.evidence.bestLine[0], prompt, threat?.square);
    return {
      source: "own" as const, id, fen: position.fen, kind: position.kind, hints, needsSquare: Boolean(threat),
      context,
    };
  }

  async receipt(input: Submission, sql: Pick<RawAccess, "execute"> = this.sql) {
    const [row] = await sql.execute("SELECT payload, receipt FROM drill_attempts WHERE id=?", input.attemptId);
    if (!row) return null;
    return row.payload === payload(input)
      ? JSON.parse(String(row.receipt)) as AttemptReceipt : { status: "conflict" } as const;
  }

  async submit(input: Submission | Deferral, now: () => number, judge: (position: DrillPosition) => Promise<Judgment>) {
    if ("defer" in input) return this.deferOwn(input, now());
    const prior = await this.receipt(input);
    if (prior) return prior;
    if (input.step !== undefined) return this.submitCatalog(input, now);
    const [assignment] = await this.sql.execute(
      "SELECT * FROM drill_assignments WHERE id=?", input.assignmentId);
    if (!assignment || Number(assignment.expires_at) <= now()) return { status: "expired" } as const;
    if (assignment.consumed_attempt) return await this.receipt(input) ?? { status: "consumed" } as const;
    const position = drillPosition(assignment.position);
    // Older assignments carry a pinned PGN. New ones resolve their exact moment
    // revision and expire if the source moved to a different PGN.
    const pgn = position.pgn ?? (await this.sql.execute(`SELECT g.pgn FROM moments m
      JOIN games g ON g.game_id=m.game_id AND g.pgn_hash=m.pgn_hash
      WHERE m.moment_id=? AND m.revision_id=?`, assignment.moment_id!, assignment.revision_id!))[0]?.pgn;
    if (typeof pgn !== "string") return await this.receipt(input) ?? { status: "expired" } as const;
    const verdict = await judge({ ...position, pgn });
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
      const [daily] = await tx.execute("SELECT profile_id, position, retired FROM puzzle_daily_items WHERE assignment_id=?", input.assignmentId);
      if (daily?.retired) return { status: "deferred" } as const;
      const clean = verdict.movePassed && verdict.squarePassed !== false && !input.hinted;
      const due = nextDue(Number(drill.streak), clean, at);
      const result: Receipt = { ...verdict, attemptId: input.attemptId, dueAt: due.dueAt, clean };

      await tx.execute(`INSERT INTO drill_attempts (id, assignment_id, payload, receipt, committed_at)
        VALUES (?, ?, ?, ?, ?)`, input.attemptId, input.assignmentId, payload(input), JSON.stringify(result), at);
      await tx.execute("UPDATE drill_assignments SET consumed_attempt=? WHERE id=?", input.attemptId, input.assignmentId);
      await tx.execute(`UPDATE drills SET streak=?, due_at=?, generation=generation+1
        WHERE moment_id=? AND revision_id=?`, due.streak, due.dueAt, assignment.moment_id!, assignment.revision_id!);
      const review = position.review;
      if (review || daily) {
        const themes = review?.themes ?? (JSON.parse(String(daily?.position)) as OwnEntry).focus.themes;
        await recordResult(tx, input.attemptId, themes, clean, at, review?.profileId ?? String(daily?.profile_id));
        await tx.execute("UPDATE puzzle_daily_items SET clean=? WHERE assignment_id=?", Number(clean), input.assignmentId);
      }
      return result;
    });
  }

  private async deferOwn(input: Deferral, at: number) {
    if (input.day !== utcDay(at)) return { status: "expired" } as const;
    return this.sql.transaction(async (tx) => {
      const [item] = await tx.execute(`SELECT clean FROM puzzle_daily_items
        WHERE assignment_id=? AND source='own' AND day=?`, input.assignmentId, input.day);
      if (!item) return { status: "expired" } as const;
      if (item.clean != null) return { status: "consumed" } as const;
      await tx.execute("UPDATE puzzle_daily_items SET retired=1 WHERE assignment_id=?", input.assignmentId);
      return { status: "deferred" } as const;
    });
  }

  private async submitCatalog(input: Submission, now: () => number) {
    return this.sql.transaction(async (tx) => {
      const committed = await this.receipt(input, tx);
      if (committed) return committed;
      const [item] = await tx.execute(`SELECT * FROM puzzle_daily_items
        WHERE assignment_id=? AND source='lichess'`, input.assignmentId);
      const at = now();
      if (!item || item.day !== utcDay(at)) return { status: "expired" } as const;
      const cursor = Number(item.cursor);
      if (item.clean != null || input.step !== cursor) return { status: "consumed" } as const;

      const entry = JSON.parse(String(item.position)) as CatalogEntry;
      const board = new Chess(entry.line[cursor - 1]?.fen ?? entry.fen);
      let played;
      try {
        played = moveUci(board, input.move);
      } catch {
        return { status: "illegal" } as const;
      }
      const candidate = asStep(played);
      const expected = entry.line[cursor]!;
      const solved = candidate.uci === expected.uci || board.isCheckmate();
      const hinted = Boolean(item.hinted || input.hinted);
      const next = entry.line[cursor + 1];
      let result: CatalogTurn | CatalogReceipt;
      if (candidate.uci === expected.uci && next) {
        result = { status: "continue", attemptId: input.attemptId, move: candidate,
          assignment: catalogAssignment(input.assignmentId, entry, cursor + 2, hinted) };
        await tx.execute("UPDATE puzzle_daily_items SET cursor=?, hinted=? WHERE id=?",
          cursor + 2, Number(hinted), String(item.id));
      } else {
        const clean = solved && !hinted;
        const line = solved ? [...entry.line.slice(0, cursor), candidate] : entry.line;
        result = { status: "puzzle-complete", attemptId: input.attemptId, solved, clean, line,
          candidate, puzzleId: entry.puzzleId, rootFen: entry.fen,
          ...(!solved && { explanation: explainPuzzleMove(played, moveUci(new Chess(played.before), expected.uci)) }),
        };
        await tx.execute("UPDATE puzzle_daily_items SET clean=? WHERE id=?", Number(clean), String(item.id));
        await recordResult(tx, input.attemptId, [entry.theme], clean, at, String(item.profile_id));
      }
      await tx.execute(`INSERT INTO drill_attempts (id, assignment_id, payload, receipt, committed_at)
        VALUES (?, ?, ?, ?, ?)`, input.attemptId, input.assignmentId, payload(input), JSON.stringify(result), at);
      return result;
    });
  }
}
