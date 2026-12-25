import { cleanAttempt, gamePractice, practiceHistory, positionKey, isReady, reviewAt, nextReview, practiceIndex, readyPositions, type PracticeCache } from "./practice.ts";
import { isTrainableMoment } from "../../puzzles/eligibility.ts";
import { checkAlternative } from "../../puzzles/alternatives.ts";
import { eligible } from "../../puzzles/eligible-sql.ts";
import { randomUUID } from "node:crypto";
import { Chess } from "chess.js";
import { CONVERSION_VERSION, type ConversionEntry } from "../../domain/classify-conversion.ts";
import { DAY } from "../../domain/recall.ts";
import { endingTheme, puzzleFeedback } from "../../domain/motifs.ts";
import { moveUci } from "../../drill/judge.ts";
import { asStep, readCatalog } from "../../puzzles/catalog.ts";
import { catalogAssignment, lineHints, migratePuzzles, recordResult, saveDailySet, saveItems } from "../../puzzles/daily.ts";
import type { CatalogEntry, OwnEntry } from "../../puzzles/daily.ts";
import { momentFocus } from "../../puzzles/match.ts";
import { openingBefore, openingSet } from "../../puzzles/opening-set.ts";
import { puzzlesByOpening } from "../../puzzles/openings.ts";
import { openingBook } from "../../domain/opening-book.ts";
import { readSkill } from "../../puzzles/skill.ts";
import type { AttemptReceipt, CatalogReceipt, CatalogTurn, DailyQueue, Deferral } from "../../puzzles/types.ts";
import type { RawAccess } from "rivetkit/db";
import type { Color, EngineService, LineStep, MomentKind, MomentRecord, MomentRuleTags } from "../../domain/types.ts";
import type { DrillPosition, Judgment, Receipt, Submission } from "../../drill/judge.ts";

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
  // practiceHistory looks attempts up by time, once for each missed position.
  await sql.execute("CREATE INDEX IF NOT EXISTS drill_attempts_committed ON drill_attempts (committed_at)");
  // A later miss resets the recall streak, but the first clean solve still counts.
  if (!(await sql.execute("PRAGMA table_info(drills)")).some(column => column.name === "solved")) {
    await sql.execute("ALTER TABLE drills ADD COLUMN solved INTEGER NOT NULL DEFAULT 0");
    await sql.execute(`UPDATE drills SET solved=1 WHERE streak>0 OR (moment_id, revision_id) IN (
      SELECT x.moment_id, x.revision_id FROM drill_assignments x
      JOIN drill_attempts a ON a.id=x.consumed_attempt WHERE ${cleanAttempt})`);
  }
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
type StoredDrillPosition = Omit<DrillPosition, "pgn"> & { pgn?: string; sourceGame?: { gameId: string; pgnHash: string } };
const drillPosition = (value: unknown) => JSON.parse(String(value)) as StoredDrillPosition;

async function pruneAssignments(sql: Sql, now: number) {
  await sql.execute("DELETE FROM drill_assignments WHERE expires_at<=?", now);
}

type Sql = Pick<RawAccess, "execute">;
type Row = Record<string, unknown>;
type History = Awaited<ReturnType<typeof practiceHistory>>;
const utcDay = (now: number) => new Date(now).toISOString().slice(0, 10);
const HOUR = 3_600_000;
/** The daily puzzles are over with their day. A round from an opening ("day/opening/round") may run into the next one. */
const isOpen = (day: string, now: number) => day === utcDay(now) || day.includes("/") && [utcDay(now), utcDay(now - DAY)].includes(day.slice(0, 10));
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
  constructor(private readonly sql: RawAccess, private readonly engine?: EngineService) {}

  /**
   * Apply spacing when reading the queue. Direct practice stays available at any time.
   * `drills.due_at` records the last attempt, so no background alarm is needed.
   */
  async nextAlarm(now: number, _profileId: string): Promise<number | null> {
    await pruneAssignments(this.sql, now);
    return null;
  }

  async next(now: number, profileId: string, bank: object = this.sql, playerId = "", cache?: PracticeCache): Promise<DailyQueue> {
    const day = utcDay(now);
    // Build the same complete index as Progress before opening a write transaction.
    let index;
    do { index = await practiceIndex(this.sql, bank, playerId, profileId, cache); } while (!index);
    const positions = index.positions;
    // A strong player's own mistakes were made in a hurry. Two longer puzzles a day ask for more, and keep the difficulty right.
    const quota = index.level > 1 ? 6 : 8;
    const personalOnly = quota === 8 && positions.length >= 8 && readyPositions(positions, await practiceHistory(this.sql), now).length >= 8;
    const catalog = personalOnly ? { status: "unused" as const, puzzles: [] } : await readCatalog();
    return this.sql.transaction(async (tx) => {
      await pruneAssignments(tx, now);
      // Existing banks published moments before drill rows existed.
      await tx.execute(`INSERT OR IGNORE INTO drills (moment_id, revision_id, due_at)
        SELECT moment_id, revision_id, ? FROM moments m WHERE profile_id = ? AND ${eligible}`, now, profileId);
      const history = await practiceHistory(tx);
      const ready = readyPositions(positions, history, now);
      // Legacy banks can have published lessons without a reviews row.
      const legacy = await tx.execute(`SELECT m.*, g.opening ${current} WHERE m.profile_id=?
        AND NOT EXISTS (SELECT 1 FROM reviews r WHERE r.game_id=m.game_id AND r.profile_id=m.profile_id)
        ORDER BY g.played_at DESC, m.drop_points DESC`, profileId);
      const own: OwnEntry[] = ready.slice(0, quota).map(({ item: { momentId, revisionId, fen, focus } }) =>
        ({ source: "own", momentId, revisionId, fen, focus }));
      const seen = new Set(own.map(p => positionKey(p.fen)));
      for (const row of legacy) {
        const fen = String(row.fen);
        if (own.length >= quota) break;
        if (!isReady(history(fen), now) || seen.has(positionKey(fen))) continue;
        seen.add(positionKey(fen));
        own.push({ source: "own", momentId: String(row.moment_id), revisionId: String(row.revision_id), fen, focus: focusFor(row) });
      }
      // Lichess puzzles fill the set while there is nothing of the player's own, as on the first day before a
      // game is checked. Their own positions take the place of any that was not started yet.
      const today = await tx.execute(`SELECT id, position_key, source, source='lichess' AND clean IS NULL AND retired=0 AND cursor=0 AND hinted=0 AS spare
        FROM puzzle_daily_items WHERE profile_id=? AND day=? ORDER BY ordinal`, profileId, day);
      const spare = today.filter(row => row.spare), held = new Set(today.map(row => String(row.position_key)));
      let personal = today.filter(row => row.source === "own").length;
      for (const item of own) {
        const key = positionKey(item.fen);
        if (held.has(key)) continue;
        if (personal++ >= quota) break;
        const slot = spare.shift();
        if (!slot) break;
        await tx.execute("UPDATE puzzle_daily_items SET source='own', puzzle_id=NULL, position_key=?, position=?, assignment_id=NULL WHERE id=?",
          key, JSON.stringify(item), String(slot.id));
      }
      const [plan] = await tx.execute("SELECT catalog FROM puzzle_days WHERE profile_id=? AND day=?", profileId, day);
      const [count] = await tx.execute(`SELECT COUNT(*) AS total,
        COUNT(CASE WHEN source='own' THEN 1 END) AS personal FROM puzzle_daily_items
        WHERE profile_id=? AND day=?`, profileId, day);
      const offset = Number(count?.total ?? 0);
      const addOwn = !Number(count?.personal) && own.length > 0;
      const addCatalog = !plan || (offset < 8 && plan.catalog !== "ready" && catalog.status === "ready");
      if (addOwn || addCatalog) {
        const recent = await tx.execute(`SELECT m.*, g.opening ${current} WHERE m.profile_id=?
          ORDER BY g.played_at DESC, m.moment_id LIMIT 4`, profileId);
        const openings = await tx.execute(`SELECT opening, COUNT(*) AS games FROM
          (SELECT opening FROM games WHERE provider='chesscom' ORDER BY played_at DESC LIMIT 100)
          WHERE opening != '' AND opening NOT IN ('Unknown', 'Unknown opening') GROUP BY opening
          ORDER BY games DESC, opening LIMIT 8`);
        const selectedCatalog = addCatalog ? catalog : {
          status: plan?.catalog === "ready" ? "ready" as const : catalog.status, puzzles: [],
        };
        await saveDailySet(tx, profileId, day, selectedCatalog, addOwn ? own.slice(0, Math.max(0, 8 - offset)) : [], recent.map(focusFor),
          openings.map((row) => String(row.opening)), offset, await readSkill(tx, now));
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
          const { momentId, revisionId, fen } = JSON.parse(String(item.position)) as OwnEntry;
          // Coach or direct practice can complete a scheduled board in another tab.
          if (isReady(history(fen), now)) {
            assignment = await this.resolveOwn(tx, now, profileId, momentId, revisionId, String(item.id), history);
          }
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
        day, due: Math.max(ready.length, own.length),
        assignment, catalog: saved?.catalog === "ready" ? "ready" : catalog.status, total, completed: completed.length,
        clean: completed.filter((item) => item.clean).length, streak: firstMiss < 0 ? completed.length : firstMiss,
        again: completed.filter((item) => !item.clean && item.source === "own").length,
      };
    });
  }

  /** Puzzles that come from one opening, in rounds. A round belongs to its day like the daily puzzles and is kept under
   * "2026-12-25/caro-kann-defense/1", so results, difficulty and the boards already seen are shared with them. */
  async forOpening(now: number, profileId: string, id: string, options: { color?: Color; more?: boolean } = {}): Promise<DailyQueue | null> {
    const family = openingBook().families.get(id);
    if (!family) return null;
    const color = options.color ?? family.color, catalog = await readCatalog();
    const puzzles = puzzlesByOpening(catalog.puzzles), pool = puzzles.get(id) ?? [];
    return this.sql.transaction(async (tx) => {
      const today = utcDay(now) + "/" + id + "/", yesterday = utcDay(now - DAY) + "/" + id + "/";
      const items = await tx.execute(`SELECT i.*, (SELECT max(committed_at) FROM drill_attempts a WHERE a.assignment_id=i.assignment_id) AS answered_at
        FROM puzzle_daily_items i WHERE profile_id=? AND (day LIKE ? OR day LIKE ?) ORDER BY substr(day, 1, 10), length(day), day, ordinal`, profileId, today + "%", yesterday + "%");
      // With max(), SQLite takes the other columns from the newest row: the last time counts, and what was missed comes first.
      const seen = new Map((await tx.execute(`SELECT puzzle_id, clean, max(rowid) AS turn
        FROM puzzle_daily_items WHERE profile_id=? AND source='lichess' GROUP BY puzzle_id`, profileId))
        .map(row => [String(row.puzzle_id), Number(row.turn) + (row.clean ? 1e9 : 0)]));
      let day = String(items.at(-1)?.day ?? today + 0), round = items.filter(item => item.day === day);
      // The day changes in the middle of the evening somewhere. A round goes on, and its end can still be seen.
      if (!day.startsWith(today) && round.every(item => item.clean != null && Number(item.answered_at) < now - HOUR)) [day, round] = [today + 0, []];
      if (pool.length && (!round.length || options.more && round.every(item => item.clean != null))) {
        day = today + (day.startsWith(today) ? Number(day.slice(today.length)) + 1 : 1);
        await saveItems(tx, profileId, day, openingSet(pool, color, await readSkill(tx, now), day, seen));
        round = await tx.execute("SELECT * FROM puzzle_daily_items WHERE profile_id=? AND day=? ORDER BY ordinal", profileId, day);
        for (const item of round) seen.set(String(item.puzzle_id), 0);
      }
      const next = round.find(item => item.clean == null), done = round.filter(item => item.clean != null);
      const instead = openingBefore(family, puzzles, pool.length);
      return {
        day, due: 0, catalog: catalog.status, total: round.length, completed: done.length, clean: done.filter(item => item.clean).length, streak: 0,
        assignment: next ? catalogAssignment(String(next.assignment_id), JSON.parse(String(next.position)) as CatalogEntry, Number(next.cursor), Boolean(next.hinted)) : null,
        opening: { id, name: family.name, color, moves: family.moves, puzzles: pool.length, unseen: pool.filter(puzzle => !seen.has(puzzle.id)).length, ...(instead && { instead }) },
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
      const [row] = await tx.execute(`SELECT m.game_id, m.revision_id ${current}
        WHERE m.moment_id=? AND m.profile_id=?`, momentId, profileId);
      const assignment = await this.resolveOwn(tx, now, profileId, momentId, row ? String(row.revision_id) : undefined);
      return {
        day: utcDay(now), practice: { gameId: row ? String(row.game_id) : assignment?.context.origin.gameId ?? null },
        due: Number(Boolean(assignment)),
        assignment, catalog: "missing", total: Number(Boolean(assignment)), completed: 0, clean: 0, streak: 0,
      };
    });
  }

  private async resolveOwn(tx: RawAccess, now: number, profileId: string, momentId: string, revisionId?: string, dailyItemId?: string, history?: History) {
    if (revisionId) {
      const lesson = await this.ownAssignment(tx, momentId, revisionId, now, profileId, dailyItemId, undefined, history);
      if (lesson) return lesson;
    }
    const gameId = /^(.*):ply:\d+$/.exec(momentId)?.[1];
    if (!gameId) return null;
    const moment = (await gamePractice(tx, gameId, profileId)).find(m => m.momentId === momentId &&
      (!revisionId || revisionId === m.revisionId) && isTrainableMoment(m));
    if (!moment) return null;
    await tx.execute("INSERT OR IGNORE INTO drills (moment_id, revision_id, due_at) VALUES (?, ?, ?)",
      momentId, moment.revisionId, now);
    return this.ownAssignment(tx, momentId, moment.revisionId, now, profileId, dailyItemId, moment, history);
  }

  private async ownAssignment(tx: Sql, momentId: string, revisionId: string, now: number, profileId: string, dailyItemId?: string, extra?: MomentRecord, history?: History) {
    const [row] = extra ? await tx.execute(`SELECT d.generation, g.opponent, g.time_class, g.time_control, g.opening, g.pgn, r.profile_fingerprint,
      g.game_id, g.pgn_hash, ? AS ply, ? AS move_number, ? AS played_san, ? AS fen, ? AS kind, ? AS evidence_json
      FROM games g JOIN reviews r USING(game_id, pgn_hash) JOIN drills d ON d.moment_id=? AND d.revision_id=?
      WHERE g.game_id=? AND g.pgn_hash=? AND r.profile_id=? AND r.review_committed_at IS NOT NULL`,
      extra.ply, extra.moveNumber, extra.playedSan, extra.fen, extra.kind, JSON.stringify(extra.evidence),
      momentId, revisionId, extra.gameId, extra.pgnHash, profileId)
      : await tx.execute(`SELECT m.*, d.generation, g.opponent, g.time_class, g.time_control, g.opening, g.pgn, r.profile_fingerprint
      ${current} LEFT JOIN reviews r
        ON r.game_id=m.game_id AND r.pgn_hash=m.pgn_hash AND r.profile_id=m.profile_id
      WHERE d.moment_id=? AND d.revision_id=? AND m.profile_id=?`,
      momentId, revisionId, profileId);
    if (!row) return null;
    const [active] = await tx.execute(`SELECT id, position FROM drill_assignments
      WHERE moment_id=? AND revision_id=? AND generation=? AND expires_at>? AND consumed_attempt IS NULL
      LIMIT 1`, momentId, revisionId, Number(row.generation), now);
    const id = active ? String(active.id) : randomUUID();
    // Tell the player when a mistake comes back, or the return means nothing to them.
    const past = (history ?? await practiceHistory(tx as RawAccess))(String(row.fen));
    const context = {
      ...(past && { last: { at: past.at, solved: past.streak > 0 } }),
      origin: { gameId: String(row.game_id), pgnHash: String(row.pgn_hash), ply: Number(row.ply) },
      momentId,
      opponent: String(row.opponent), moveNumber: Number(row.move_number),
      playedSan: String(row.played_san), timeClass: String(row.time_class ?? ""), timeControl: String(row.time_control),
      leadIn: leadInMoves(String(row.pgn ?? ""), String(row.fen), Number(row.ply)),
    };
    const position: StoredDrillPosition = active ? drillPosition(active.position) : {
      fen: String(row.fen), ply: Number(row.ply), kind: String(row.kind),
      fingerprint: row.profile_fingerprint == null ? null : String(row.profile_fingerprint),
      ...(extra && { sourceGame: { gameId: extra.gameId, pgnHash: extra.pgnHash } }),
      evidence: JSON.parse(String(row.evidence_json)),
      review: { themes: extra ? momentFocus(extra.kind, extra, String(row.opening)).themes : focusFor(row).themes, profileId },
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
    const { level } = await readSkill(tx as RawAccess, now);
    const first = position.evidence.bestLine[0], strong = level > 1;
    const prompt = strong ? (/[+#]/.test(first?.san ?? "") ? "It starts with a check." : first?.san.includes("x") ? "It starts with a capture." : "It is a quiet move.")
      : threat ? "Find the piece your opponent could capture on their next move."
      : position.kind === "thrown-win" ? "Look for a move that keeps your winning position."
      : position.kind === "missed-tactic" ? "Look at your checks, captures and threats."
      : "Check what your opponent can do after your candidate move.";
    const hints = lineHints(first, prompt, strong ? undefined : threat?.square);
    // A single PV says nothing about the runner-up. Only call out a unique
    // finish when it can be verified directly on the board.
    const clearAnswer = !!first?.san.endsWith("#") &&
      new Chess(position.fen).moves().filter(san => san.endsWith("#")).length === 1;
    return {
      source: "own" as const, id, fen: position.fen, kind: position.kind, clearAnswer, hints, level, needsSquare: Boolean(threat) && !strong,
      ...(strong && threat && { danger: threat.square }),
      context,
      evaluation: { cp: position.evidence.cpBefore, mate: position.evidence.mateBefore },
    };
  }

  async receipt(input: Submission, sql: Pick<RawAccess, "execute"> = this.sql) {
    const [row] = await sql.execute("SELECT payload, receipt FROM drill_attempts WHERE id=?", input.attemptId);
    if (!row) return null;
    return row.payload === payload(input)
      ? JSON.parse(String(row.receipt)) as AttemptReceipt : { status: "conflict" } as const;
  }

  // Preview and commit resolve the same pinned revision. Preview never opens a write transaction.
  async assigned(input: Pick<Submission, "assignmentId">, now: () => number) {
    const [assignment] = await this.sql.execute(
      "SELECT * FROM drill_assignments WHERE id=?", input.assignmentId);
    if (!assignment || Number(assignment.expires_at) <= now()) return null;
    if (assignment.consumed_attempt) return { consumed: true } as const;
    const position = drillPosition(assignment.position);
    // Older assignments carry a pinned PGN. New ones resolve their exact moment
    // revision and expire if the source moved to a different PGN.
    const pgn = position.sourceGame ? (await this.sql.execute("SELECT pgn FROM games WHERE game_id=? AND pgn_hash=?",
      position.sourceGame.gameId, position.sourceGame.pgnHash))[0]?.pgn
      : position.pgn ?? (await this.sql.execute(`SELECT g.pgn FROM moments m
      JOIN games g ON g.game_id=m.game_id AND g.pgn_hash=m.pgn_hash
      WHERE m.moment_id=? AND m.revision_id=?`, assignment.moment_id!, assignment.revision_id!))[0]?.pgn;
    if (typeof pgn !== "string") return null;
    return { assignment, position, pgn };
  }

  async submit(input: Submission | Deferral, now: () => number, judge: (position: DrillPosition) => Promise<Judgment>) {
    if ("defer" in input) return this.deferOwn(input, now());
    const prior = await this.receipt(input);
    if (prior) return prior;
    if (input.step !== undefined) return this.submitCatalog(input, now);
    const source = await this.assigned(input, now);
    if (!source) return await this.receipt(input) ?? { status: "expired" } as const;
    if ("consumed" in source) return await this.receipt(input) ?? { status: "consumed" } as const;
    const { assignment, position, pgn } = source;
    const verdict = await judge({ ...position, pgn });
    if (verdict.status !== "graded") return await this.receipt(input) ?? verdict;

    return this.sql.transaction(async (tx) => {
      const committed = await this.receipt(input, tx);
      if (committed) return committed;
      const at = now();
      if (Number(assignment.expires_at) <= at) return { status: "expired" } as const;
      const [drill] = await tx.execute(`SELECT 1 AS found FROM drills
        WHERE moment_id=? AND revision_id=? AND generation=?`,
        assignment.moment_id!, assignment.revision_id!, assignment.generation!);
      if (!drill) return { status: "consumed" } as const;
      const [daily] = await tx.execute("SELECT profile_id, position, retired FROM puzzle_daily_items WHERE assignment_id=?", input.assignmentId);
      if (daily?.retired) return { status: "deferred" } as const;
      const clean = verdict.movePassed && verdict.squarePassed !== false && !input.hinted;
      // An immediate retry is still graded, but cannot skip a spaced review.
      const past = position.fen ? (await practiceHistory(tx))(position.fen) : undefined;
      const schedule = nextReview(past, clean, at), dueAt = reviewAt(schedule);
      const result: Receipt = { ...verdict, attemptId: input.attemptId, clean, dueAt: Number.isFinite(dueAt) ? dueAt : null };

      await tx.execute(`INSERT INTO drill_attempts (id, assignment_id, payload, receipt, committed_at)
        VALUES (?, ?, ?, ?, ?)`, input.attemptId, input.assignmentId, payload(input), JSON.stringify(result), at);
      await tx.execute("UPDATE drill_assignments SET consumed_attempt=? WHERE id=?", input.attemptId, input.assignmentId);
      await tx.execute(`UPDATE drills SET due_at=?, generation=generation+1, streak=?, solved=?
        WHERE moment_id=? AND revision_id=?`, schedule.at, schedule.streak, Number(schedule.solved), assignment.moment_id!, assignment.revision_id!);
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
    // Check an off-line move before locking SQLite. Validate the assignment
    // and cursor again below, in case another tab advanced during the search.
    const [snapshot] = await this.sql.execute(`SELECT day, cursor, position FROM puzzle_daily_items
      WHERE assignment_id=? AND source='lichess' AND clean IS NULL`, input.assignmentId);
    let accepted: boolean | null = false;
    if (snapshot && isOpen(String(snapshot.day), now()) && input.step !== undefined && input.step === Number(snapshot.cursor)) {
      const entry = JSON.parse(String(snapshot.position)) as CatalogEntry;
      const fen = entry.line[input.step - 1]?.fen ?? entry.fen;
      const solution = entry.line[input.step]!.uci;
      if (solution !== input.move) {
        try { accepted = await checkAlternative(this.engine, fen, solution, input.move); }
        catch { return { status: "illegal" } as const; }
      }
    }
    return this.sql.transaction(async (tx) => {
      const committed = await this.receipt(input, tx);
      if (committed) return committed;
      const [item] = await tx.execute(`SELECT * FROM puzzle_daily_items
        WHERE assignment_id=? AND source='lichess'`, input.assignmentId);
      const at = now();
      if (!item || !isOpen(String(item.day), at)) return { status: "expired" } as const;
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
      if (!snapshot || snapshot.position !== item.position || accepted === null) return { status: "indeterminate" } as const;
      const solved = candidate.uci === expected.uci || accepted;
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
          ...(accepted && { alternative: expected.san }),
          ...(!solved && puzzleFeedback(played, moveUci(new Chess(played.before), expected.uci))),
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

const fenKey = (fen: string) => fen.split(" ").slice(0, 4).join(" ");

/** The last moves of the game before the puzzle position, so the player can see how it arose. */
export function leadInMoves(pgn: string, fen: string, ply: number, limit = 12): { start: string; moves: LineStep[] } | undefined {
  if (!pgn) return undefined;
  try {
    const game = new Chess();
    game.loadPgn(pgn);
    const history = game.history({ verbose: true });
    const target = fenKey(fen);
    // A repeated position can occur several times in the same PGN.
    const end = ply - 1;
    if (!history[end] || fenKey(history[end].after) !== target) return undefined;
    const first = Math.max(0, end + 1 - limit);
    return {
      start: history[first]!.before,
      moves: history.slice(first, end + 1).map((move) => ({
        san: move.san, uci: move.lan, fen: move.after, from: move.from, to: move.to,
      })),
    };
  } catch {
    return undefined;
  }
}
