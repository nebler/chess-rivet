import { createHash, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Client } from "rivetkit";
import { Chess } from "chess.js";
import type { ChessRegistry } from "../../registry.ts";
import { pinOpponent, type Opponent } from "../../actors/match/actor.ts";
import { focuses, type Focus, type StudyOrigin, type StudySummary, type StudyView } from "../../domain/study.ts";
import type { GameRecord } from "../../domain/types.ts";
import { hasLedger, selectPlan } from "./selection.ts";
import type { openCoach, startSessions } from "./coach.ts";

export class StudyError extends Error {
  constructor(public readonly status: number, message: string) { super(message); }
}

export function position(game: GameRecord, origin: StudyOrigin) {
  if (game.pgnHash !== origin.pgnHash) throw new StudyError(409, "This game has changed. Reopen its analysis.");
  const chess = new Chess();
  chess.loadPgn(game.pgn);
  const moves = chess.history({ verbose: true });
  const first = moves[0];
  const move = moves[origin.ply];
  if (!first || !move || move.color !== game.color[0]) throw new StudyError(400, "Choose one of your moves.");
  const prefix = moves.slice(0, origin.ply).map(m => m.lan);
  const check = new Chess(first.before);
  for (const uci of prefix) check.move(uci);
  if (check.isGameOver()) throw new StudyError(409, "This position is already drawn or finished.");
  return {
    initialFen: first.before, prefix,
    summary: { ...origin, color: game.color, fen: move.before, result: game.result, opponent: game.opponent,
      moveNumber: check.moveNumber(), original: moves.slice(origin.ply).map(m => m.san) },
  };
}

type RecordData = {
  summary: StudySummary;
  opponent: Opponent;
  initialFen: string;
  prefix: string[];
  sessions: Awaited<ReturnType<typeof startSessions>>;
  matches: string[];
};
type Row = { data: string; selected: Focus | null; pending: Focus | null };
type Body = Record<string, unknown>;

/** Local owner index. Each board and its retry state belong to an independent Rivet match.
 * The index holds the immutable fork point, Pi handles and the Sekali decision receipt. */
export class Studies {
  private db: DatabaseSync;
  private pi?: ReturnType<typeof openCoach>;
  private tail = Promise.resolve();
  constructor(private client: Client<ChessRegistry>, private dir: string) {
    mkdirSync(dir, { recursive: true });
    this.db = new DatabaseSync(join(dir, "index.sqlite"));
    this.db.exec(`PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS studies (
        id TEXT PRIMARY KEY, player TEXT NOT NULL, data TEXT NOT NULL, opened INTEGER NOT NULL,
        pending TEXT, selected TEXT, receipt TEXT, touched INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS by_player ON studies(player,touched DESC);
      CREATE TABLE IF NOT EXISTS practice (player TEXT PRIMARY KEY, study TEXT, focus TEXT);`);
  }

  private async coach() {
    const { openCoach } = await import("./coach.ts");
    return this.pi ??= openCoach(join(this.dir, "coach.sqlite"));
  }
  async close() {
    await this.tail;
    if (this.pi) {
      const { BACKGROUND_CONTEXT } = await import("@earendil-works/chord/context");
      await (await this.pi).close(BACKGROUND_CONTEXT);
    }
    this.db.close();
  }
  focus(player: string) {
    return this.db.prepare("SELECT focus,study FROM practice WHERE player=?").get(player) as
      { focus: Focus; study: string } | undefined;
  }
  private read(player: string, id: string) {
    const row = this.db.prepare("SELECT * FROM studies WHERE player=? AND id=?").get(player, id) as
      (Row & { opened: number }) | undefined;
    if (!row) throw new StudyError(404, "Study not found.");
    return { ...row, data: JSON.parse(row.data) as RecordData };
  }
  private async create(player: string, body: Body) {
    const { gameId, pgnHash, ply } = body;
    if (typeof gameId !== "string" || !gameId || gameId.length > 256 || typeof pgnHash !== "string" ||
      !pgnHash || pgnHash.length > 128 || typeof ply !== "number" || !Number.isSafeInteger(ply) || ply < 0) {
      throw new StudyError(400, "A game, revision and move are required.");
    }
    const id = createHash("sha256").update(JSON.stringify([player, gameId, pgnHash, ply])).digest("hex");
    const review = await this.client.mistakeBank.get([player]).getReview({ gameId });
    if (!review) throw new StudyError(404, "Game unavailable.");
    const { prefix, summary, initialFen } = position(review.game, { gameId, pgnHash, ply });
    if (!this.db.prepare("SELECT 1 FROM studies WHERE id=?").get(id)) {
      const opponent = await pinOpponent(this.client, player, this.focus(player)?.focus);
      const lesson = review.moments.find(m => m.ply === ply && m.fen === summary.fen);
      const { startSessions } = await import("./coach.ts");
      const sessions = await startSessions(await this.coach(), { ...summary, id }, lesson?.bestSan ?? null);
      const data: RecordData = { summary: { ...summary, id }, initialFen, prefix, opponent, sessions,
        matches: focuses.map(() => randomUUID()) };
      this.db.prepare("INSERT OR IGNORE INTO studies(id,player,data,opened,touched) VALUES(?,?,?,0,?)")
        .run(id, player, JSON.stringify(data), Date.now());
    }
    return id;
  }

  // A retry after a crash uses the same tree, fork point, and winner. Updating the
  // local projection and clearing pending are a single SQLite transaction.
  private async commitChoice(player: string, id: string, focus: Focus) {
    if (!hasLedger()) throw new StudyError(503, "Plan selection needs Jom. Run pnpm setup:jom on the server.");
    const receipt = await selectPlan(join(this.dir, "sekali.sqlite"), id, player, focus);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const updated = this.db.prepare("UPDATE studies SET selected=?,pending=NULL,receipt=? WHERE id=? AND player=? AND pending=?")
        .run(focus, JSON.stringify(receipt), id, player, focus);
      if (updated.changes) this.db.prepare("INSERT OR REPLACE INTO practice(player,study,focus) VALUES(?,?,?)").run(player, id, focus);
      this.db.exec("COMMIT");
    } catch (error) { this.db.exec("ROLLBACK"); throw error; }
  }

  private async openLine(player: string, id: string, slot: number, data: RecordData) {
    const matchId = data.matches[slot]!;
    await this.client.match.getOrCreate([matchId]).start({
      playerId: player, ownerColor: data.summary.color, initialFen: data.initialFen,
      study: { takeover: { studyId: id, prefix: data.prefix, slot }, opponent: data.opponent },
    });
    this.db.prepare("UPDATE studies SET opened=opened | ?,touched=? WHERE player=? AND id=?")
      .run(1 << slot, Date.now(), player, id);
    return { id, matchId, slot };
  }

  async view(player: string, id: string): Promise<StudyView> {
    const { data, opened, selected } = this.read(player, id);
    const lines = await Promise.all(data.matches.map(async (matchId, i) => {
      if (!(opened & (1 << i))) return null;
      const match = await this.client.match.get([matchId]).get({ playerId: player, matchId });
      return { matchId, moves: match.history.map(m => m.san), status: match.status,
        ...(match.result && { result: match.result }) };
    }));
    return { ...data.summary, lines, selected, active: this.focus(player)?.study === id };
  }

  async request(player: string, path: string, method: string, body: Body): Promise<unknown> {
    // Serialise local Pi writes and decision recovery. Gameplay never goes through this queue.
    const action = this.tail.then(() => this.run(player, path, method, body));
    this.tail = action.then(() => {}, () => {});
    return action;
  }

  private async run(player: string, path: string, method: string, body: Body) {
    const pending = this.db.prepare("SELECT id,pending FROM studies WHERE player=? AND pending IS NOT NULL").all(player);
    // Keep journals and boards available if the optional ledger was removed after a crash.
    if (hasLedger()) {
      for (const row of pending) await this.commitChoice(player, String(row.id), row.pending as Focus);
    }
    if (path === "studies") {
      if (method === "GET") return this.db.prepare("SELECT data FROM studies WHERE player=? ORDER BY touched DESC LIMIT 50")
        .all(player).map(row => (JSON.parse(String(row.data)) as RecordData).summary);
      if (method === "POST") {
        const id = await this.create(player, body);
        return this.openLine(player, id, 0, this.read(player, id).data);
      }
    }
    const route = /^studies\/([a-f0-9]{64})(?:\/([0-2])\/(open|coach|choose|clear))?$/.exec(path);
    if (!route) throw new StudyError(404, "Unknown study.");
    const id = route[1]!;
    const slot = Number(route[2]);
    const action = route[3];
    if (method === "GET" && !action) return this.view(player, id);
    const { data, opened, selected } = this.read(player, id);
    if (method === "POST" && action === "open") {
      // Only a new line can inherit another transcript. Reopening never erases notes.
      if (!(opened & (1 << slot)) && body.inherit !== undefined) {
        const from = body.inherit;
        if (typeof from !== "number" || !Number.isInteger(from) || !focuses[from] || !(opened & (1 << from))) {
          throw new StudyError(400, "Choose an open coaching session.");
        }
        const { forkSession } = await import("./coach.ts");
        data.sessions[slot] = await forkSession(await this.coach(), data.sessions[from]!, focuses[slot]!);
        this.db.prepare("UPDATE studies SET data=? WHERE player=? AND id=?").run(JSON.stringify(data), player, id);
      }
      return this.openLine(player, id, slot, data);
    }
    if (!(opened & (1 << slot))) throw new StudyError(409, "Open this line first.");
    const matchId = data.matches[slot]!;
    const focus = focuses[slot]!;
    const match = await this.client.match.get([matchId]).get({ playerId: player, matchId });
    if (action === "coach" && (method === "GET" || method === "POST")) {
      if (method === "POST" && (typeof body.note !== "string" || body.note.length > 500)) throw new StudyError(400, "Use up to 500 characters.");
      if (method === "POST" && match.botThinking) throw new StudyError(409, "Wait for Nemesis to reply.");
      const { coaching } = await import("./coach.ts");
      return coaching(await this.coach(), data.sessions[slot]!, match, focus, method === "POST" ? String(body.note).trim() : undefined);
    }
    if (method === "POST" && action === "choose") {
      if (!match.history.length) throw new StudyError(409, "Play a move before choosing a plan.");
      if (selected && selected !== focus) throw new StudyError(409, "This study already has a selected plan.");
      if (!selected) {
        if (!hasLedger()) throw new StudyError(503, "Plan selection needs Jom. Run pnpm setup:jom on the server.");
        const claim = this.db.prepare("UPDATE studies SET pending=? WHERE player=? AND id=? AND selected IS NULL AND pending IS NULL")
          .run(focus, player, id);
        if (!claim.changes) throw new StudyError(409, "Another plan was selected. Refresh this page.");
        await this.commitChoice(player, id, focus);
      }
      return this.view(player, id);
    }
    if (method === "POST" && action === "clear") {
      this.db.prepare("DELETE FROM practice WHERE player=? AND study=? AND focus=?").run(player, id, focus);
      return this.view(player, id);
    }
    throw new StudyError(405, "Unsupported study request.");
  }
}
