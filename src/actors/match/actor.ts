import { randomInt } from "node:crypto";
import { createBotSession } from "../../bot/index.ts";
import type { Focus, Takeover } from "../../domain/study.ts";
import { practiceStyle, matchPlan, resolveMatchStyle, type PinnedStyle } from "./style.ts";
import { loadMatchStrength, strengthLimit, type ListStrengthGames } from "./strength.ts";
import { chosenOpening, movesOf, ON_PURPOSE, openingForToday, OPENING_PLIES, preparedLines, reportedMistakes, type ChosenOpening, type OpeningMistake } from "./opening.ts";
import type { OpeningsReply } from "../../domain/opening.ts";
import type { NemesisWeaknesses } from "../nemesis/update.ts";
import { Chess } from "chess.js";
import { actor, UserError, type ActorSchedule } from "rivetkit";
import { db, type RawAccess } from "rivetkit/db";
import { hashPgn, makeGameId } from "../../domain/game-identity.ts";
import type { BotInput, BotMove, Color, ImportedGame, MatchImportStatus, MatchState, NemesisCommitInfo } from "../../domain/types.ts";

type BotReply = Pick<BotMove, "uci" | "reason" | "planId">;

export interface MatchDeps {
  choose?: (input: BotInput) => Promise<BotReply>;
  internalToken?: string;
  importRematch?: (game: ImportedGame, send: (game: ImportedGame) => Promise<void>) => Promise<void>;
}

type PinnedBotInput = PinnedStyle & { takeover?: Takeover; opening?: ChosenOpening; targetElo: number; ownerRating?: number };

type Lookup = { matchId: string; playerId?: string };
type MoveInput = Lookup & { ply: number; uci: string; clientMoveId: string };
type StartInput = { playerId: string; ownerColor: Color | "random"; initialFen?: string; focus?: Focus;
  /** The game starts with these moves (UCI) already on the board. */
  opening?: string[];
  study?: { takeover: Takeover; opponent: Opponent };
};
export type Opponent = { nemesisCommit: string | null; botInput: PinnedBotInput };
type Context = {
  key: string[];
  db: RawAccess;
  vars: { work: { fence: number; importing: boolean; job: Promise<void> } | null };
  schedule: ActorSchedule;
  broadcast: (event: string, state: MatchState) => void;
  client: () => {
    mistakeBank: { getOrCreate: (key: string[]) => {
      importRematch: (game: ImportedGame, token: string) => Promise<void>;
      listGames: ListStrengthGames & ((input: { limit: number }) => Promise<{ games: ImportedGame[] }>);
      getOpenings?: (input: { selection: "rapid" | "blitz" | "bullet" | "daily" }) => Promise<OpeningsReply>;
    } };
    nemesis: { getOrCreate: (key: string[]) => {
      log: (limit: number) => Promise<NemesisCommitInfo[]>;
      readFile: (path: string, commit: string) => Promise<string | null>;
    } };
  };
};

/** Where the player went wrong after these moves: saved reviews, and the opening report when it is already there. */
async function openingLines(client: ReturnType<Context["client"]>, playerId: string, opening: Pick<ChosenOpening, "moves">, color: Color, weaknesses: NemesisWeaknesses | null) {
  const bank = client.mistakeBank.getOrCreate([playerId]);
  const reviewed: OpeningMistake[] = Object.values(weaknesses?.patterns ?? {})
    .flatMap(({ recent }) => recent.map(({ gameId, ply }) => ({ gameId, ply, times: 1 })));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>(resolve => { timer = setTimeout(resolve, 1_500, null); });
  try {
    const reports = await Promise.all((["rapid", "blitz", "bullet", "daily"] as const).map(selection =>
      Promise.race([Promise.resolve(bank.getOpenings?.({ selection }) ?? null).catch(() => null), late])));
    const mistakes = [...reports.flatMap(report => reportedMistakes(report, color)), ...reviewed];
    if (!mistakes.length) return [];
    const wanted = new Set(mistakes.filter(({ moves }) => !moves).map(({ gameId }) => gameId));
    const { games } = wanted.size ? await bank.listGames({ limit: 500 }) : { games: [] };
    return preparedLines(opening, color, mistakes, games.filter(({ gameId }) => wanted.has(gameId)));
  } catch {
    return []; // The opening can be played without knowing the player.
  } finally {
    clearTimeout(timer);
  }
}

/** How the latest games against Nemesis with this colour began. */
async function lastStarts(client: ReturnType<Context["client"]>, playerId: string, color: Color): Promise<string[][]> {
  const { games } = await client.mistakeBank.getOrCreate([playerId]).listGames({ selection: "rematch", limit: 8 });
  return games.filter(game => game.color === color).slice(0, 2).map(({ pgn }) => movesOf(pgn, 40));
}

export async function pinOpponent(client: ReturnType<Context["client"]>, playerId: string, focus?: Focus,
  start?: { color: Color; opening?: ChosenOpening | null }): Promise<Opponent> {
  const nemesis = client.nemesis.getOrCreate([playerId]);
  const bank = client.mistakeBank.getOrCreate([playerId]);
  const [[tip], recent, strength] = await Promise.all([
    nemesis.log(1),
    bank.listGames({ limit: 60 }),
    loadMatchStrength((query) => bank.listGames(query)),
  ]);
  const nemesisCommit = tip?.oid ?? null;
  const [styleFile, weaknessesFile] = nemesisCommit
    ? await Promise.all([
        nemesis.readFile("style.json", nemesisCommit),
        nemesis.readFile("weaknesses.json", nemesisCommit),
      ])
    : [null, null];
  const weaknesses: NemesisWeaknesses | null = weaknessesFile ? JSON.parse(weaknessesFile) : null;
  const resolved = resolveMatchStyle({
    style: styleFile ? JSON.parse(styleFile) : null,
    weaknesses,
    bankGames: recent.games,
  });
  const botInput: PinnedBotInput = { ...strength, ...resolved };
  const practiced = practiceStyle(botInput, focus);
  if (!start || (focus && !start.opening)) return { nemesisCommit, botInput: practiced };
  const { color, opening } = start;
  const known = () => openingLines(client, playerId, opening ?? { moves: [] }, color, weaknesses);
  const openingTargets = opening ? await known() : Math.random() >= ON_PURPOSE ? []
    : openingForToday([...await known(), ...practiced.style.openingTargets ?? []], color, await lastStarts(client, playerId, color));
  return { nemesisCommit, botInput: { ...practiced, ...(opening ? { opening } : {}), style: { ...practiced.style, openingTargets } } };
}

function play(chess: Chess, uci: string) {
  if (!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(uci)) {
    throw new UserError("Invalid UCI move", { code: "invalid_move" });
  }
  try {
    const move = chess.move({
      from: uci.slice(0, 2),
      to: uci.slice(2, 4),
      ...(uci[4] ? { promotion: uci[4] } : {}),
    });
    if (move.lan === uci) return move;
  } catch {
    throw new UserError("Illegal move", { code: "invalid_move" });
  }
  throw new UserError("Illegal promotion", { code: "invalid_move" });
}

function terminal(chess: Chess): Pick<MatchState, "status" | "result"> {
  if (chess.isCheckmate()) return { status: "checkmate", result: chess.turn() === "w" ? "0-1" : "1-0" };
  if (chess.isStalemate()) return { status: "stalemate", result: "1/2-1/2" };
  if (chess.isDraw()) return { status: "draw", result: "1/2-1/2" };
  return { status: "ongoing" };
}

async function load(sql: RawAccess, matchId: string) {
  const rows = await sql.execute(
    "SELECT matches.*, moves.* FROM matches LEFT JOIN moves ON 1 = 1 WHERE matches.id = ? ORDER BY moves.ply",
    matchId,
  );
  const row = rows[0];
  if (!row) return null;
  const moves = rows.filter((entry) => entry.ply != null);
  const chess = new Chess(String(row.initial_fen));
  const botInput = JSON.parse(String(row.bot_input)) as PinnedBotInput;
  const { takeover } = botInput;
  // Replay the actual game before the attempt to preserve repetition and opening context.
  for (const uci of takeover?.prefix ?? []) play(chess, uci);
  const history: MatchState["history"] = moves.map((move) => {
    const uci = String(move.uci);
    const san = play(chess, uci).san;
    return { uci, san, by: move.side as "owner" | "bot", at: Number(move.at),
      ...(move.decision ? { decision: JSON.parse(String(move.decision)) } : {}) };
  });
  const ownerColor = row.owner_color as Color;
  const status = row.status as MatchState["status"];
  const importStatus: MatchImportStatus = row.imported ? { state: "imported" }
    : row.import_retry_at ? { state: "retrying", failures: Number(row.import_failures), retryAt: Number(row.import_retry_at) }
    : row.import_failures ? { state: "failed" } : { state: "pending" };
  const limit = strengthLimit(botInput.targetElo);
  const state: MatchState = {
    plan: matchPlan(botInput, ownerColor),
    matchId, playerId: String(row.player_id), ownerColor, fen: chess.fen(), history, status,
    ...(status === "draw" && chess.isThreefoldRepetition() ? { repetition: true as const } : {}),
    ...(botInput.opening ? { opening: botInput.opening } : {}),
    ...(limit ? { limit } : {}),
    ...(takeover ? { study: { studyId: takeover.studyId, slot: takeover.slot } } : {}),
    ...(row.result && !takeover ? { importStatus } : {}),
    ...(row.result ? { result: row.result as NonNullable<MatchState["result"]> } : {}),
    nemesisCommit: row.nemesis_commit == null ? null : String(row.nemesis_commit),
    ...(row.bot_retry_at ? { botRetry: { failures: Number(row.bot_failures), retryAt: Number(row.bot_retry_at) } } : {}),
    botThinking: status === "ongoing" && chess.turn() !== ownerColor[0],
  };
  return { state, chess, moves, finishedAt: Number(row.finished_at),
    fence: Number(row.fence), botInput };
}

async function requireMatch(c: Context, sql: RawAccess, input: Lookup) {
  const match = input.matchId === c.key[0] ? await load(sql, input.matchId) : null;
  if (!match || (input.playerId !== undefined && match.state.playerId !== input.playerId)) {
    throw new UserError("Match not found", { code: "match_not_found" });
  }
  return match;
}

async function saveStatus(tx: RawAccess, state: MatchState, status: Pick<MatchState, "status" | "result">) {
  await tx.execute(`UPDATE matches SET status = ?, result = ?, finished_at = ?,
    fence = fence + 1, bot_failures = 0, bot_retry_at = NULL WHERE id = ?`,
    status.status, status.result ?? null, status.result ? Date.now() : null, state.matchId);
}

async function wake(c: Context) {
  await c.schedule.at(Date.now() + 2_000, "recover");
}

function workDue(state: MatchState): boolean {
  if (state.botThinking) return !state.botRetry || state.botRetry.retryAt <= Date.now();
  const status = state.importStatus;
  return status?.state === "pending" || (status?.state === "retrying" && status.retryAt <= Date.now());
}

async function scheduleRetry(c: Context, failures: number) {
  const retryAt = Date.now() + Math.min(60_000, 2_000 * 2 ** (failures - 1));
  // Arm recovery first so a restart cannot strand a turn or an import.
  await c.schedule.at(retryAt, "recover");
  return retryAt;
}

function publish(c: Context, state: MatchState, move: boolean) {
  if (move) c.broadcast("movePlayed", state);
  if (state.result) c.broadcast("finished", state);
}

export function createMatchActor(deps: MatchDeps = {}) {
  let bot: ReturnType<typeof createBotSession> | undefined;
  async function advance(c: Context, match: NonNullable<Awaited<ReturnType<typeof load>>>) {
    const matchId = match.state.matchId;
    await wake(c);
    if (match.state.botThinking) {
      const { state, fence, botInput } = match;
      const ply = state.history.length;
      const seed = `${botInput.takeover?.studyId ?? matchId}:${ply}`;
      const history = [...(botInput.takeover?.prefix ?? []), ...state.history.map(move => move.uci)];
      let reply: BotReply;
      try {
        const choose = deps.choose ?? (bot ??= createBotSession()).choose;
        reply = await choose({
          ...botInput, fen: state.fen, history, seed,
          // Mostly spent waiting when many people play at once. A late answer is better than a failed one.
          deadlineMs: Date.now() + 15_000,
        });
        play(match.chess, reply.uci);
      } catch {
        const failures = (state.botRetry?.failures ?? 0) + 1;
        const retryAt = await scheduleRetry(c, failures);
        const updated = await c.db.transaction(async (tx) => {
          const current = await load(tx, matchId);
          if (!current?.state.botThinking || current.fence !== fence) return null;
          await tx.execute("UPDATE matches SET bot_failures = ?, bot_retry_at = ? WHERE id = ?",
            failures, retryAt, matchId);
          return { ...current.state, botRetry: { failures, retryAt } };
        });
        if (updated) c.broadcast("state", updated);
        return;
      }
      const committed = await c.db.transaction(async (tx) => {
        const current = await load(tx, matchId);
        if (!current?.state.botThinking || current.fence !== fence) return null;
        let decision: string | null = null;
        if (reply.planId && reply.reason) {
          const plan = matchPlan(botInput, state.ownerColor, {
            planId: reply.planId, history, uci: reply.uci,
          });
          decision = JSON.stringify({
            planId: reply.planId, reason: reply.reason, patternKey: plan?.patternKey,
            gamesSeen: plan?.gamesSeen, source: plan?.source,
          });
        }
        await tx.execute("INSERT INTO moves (ply, uci, side, at, seed, decision) VALUES (?, ?, 'bot', ?, ?, ?)",
          ply, reply.uci, Date.now(), seed, decision);
        await saveStatus(tx, state, terminal(match.chess));
        return load(tx, matchId);
      });
      if (committed) publish(c, committed.state, true);
      if (committed?.state.result) await runPending(c);
      return;
    }

    const { state, chess, finishedAt, botInput } = match;
    // Given up before a move of your own: not a game to learn from. A dozen of them would push everything Nemesis
    // knows about you out of its window.
    if (!state.history.slice(botInput.opening?.moves.length ?? 0).some(({ by }) => by === "owner")) {
      await c.db.execute("UPDATE matches SET imported = 1 WHERE id = ?", matchId);
      c.broadcast("state", { ...state, importStatus: { state: "imported" } });
      return;
    }
    const externalId = state.matchId;
    chess.setHeader("White", state.ownerColor === "white" ? state.playerId : "Nemesis");
    chess.setHeader("Black", state.ownerColor === "black" ? state.playerId : "Nemesis");
    chess.setHeader("Result", state.result!);
    if (botInput.opening) chess.setHeader(OPENING_PLIES, String(botInput.opening.moves.length));
    const pgn = chess.pgn();
    const game: ImportedGame = {
      gameId: makeGameId("rematch", externalId), provider: "rematch", externalId, pgn, pgnHash: hashPgn(pgn),
      playedAt: Math.floor(finishedAt / 1000), color: state.ownerColor,
      result: state.result === "1/2-1/2" ? "draw" : state.result === (state.ownerColor === "white" ? "1-0" : "0-1") ? "win" : "loss",
      termination: state.status, rated: false, timeControl: "-", timeClass: null,
      myRating: botInput.ownerRating ?? botInput.targetElo - 125, opponentRating: botInput.targetElo,
      opponent: "Nemesis", opening: "", url: "",
      ...(state.nemesisCommit ? { nemesisCommit: state.nemesisCommit } : {}),
    };
    const send = (payload: ImportedGame) => c.client().mistakeBank.getOrCreate([state.playerId])
      .importRematch(payload, deps.internalToken ?? "");
    let importStatus: MatchImportStatus;
    try {
      if (deps.importRematch) await deps.importRematch(game, send);
      else await send(game);
      importStatus = { state: "imported" };
    } catch (error) {
      const failures = (state.importStatus?.state === "retrying" ? state.importStatus.failures : 0) + 1;
      const invalid = error && typeof error === "object" && "code" in error && error.code === "invalid_game";
      const retryAt = invalid ? null : await scheduleRetry(c, failures);
      // A failure without a deadline is permanent. Do not retain or publish service error text.
      await c.db.execute("UPDATE matches SET import_failures = ?, import_retry_at = ? WHERE id = ?",
        failures, retryAt, matchId);
      importStatus = retryAt === null ? { state: "failed" } : { state: "retrying", failures, retryAt };
    }
    if (importStatus.state === "imported") {
      await c.db.execute("UPDATE matches SET imported = 1, import_failures = 0, import_retry_at = NULL WHERE id = ?", matchId);
    }
    c.broadcast("state", { ...state, importStatus });
  }

  async function runPending(c: Context): Promise<void> {
    const match = await load(c.db, c.key[0]!);
    if (!match || !workDue(match.state)) return;
    // A resignation can start importing immediately even while the obsolete bot turn runs.
    if (c.vars.work && c.vars.work.fence >= match.fence) return c.vars.work.job;
    const job = advance(c, match).finally(() => {
      if (c.vars.work?.job === job) c.vars.work = null;
    });
    c.vars.work = { fence: match.fence, importing: Boolean(match.state.result), job };
    return job;
  }

  return actor({
    createVars: (): Context["vars"] => ({ work: null }),
    db: db({ onMigrate: async (sql) => {
      await sql.execute(`CREATE TABLE IF NOT EXISTS matches (
        id TEXT PRIMARY KEY, player_id TEXT NOT NULL, owner_color TEXT NOT NULL,
        initial_fen TEXT NOT NULL, bot_input TEXT NOT NULL, status TEXT NOT NULL,
        result TEXT, finished_at INTEGER, fence INTEGER NOT NULL DEFAULT 0,
        imported INTEGER NOT NULL DEFAULT 0, nemesis_commit TEXT,
        bot_failures INTEGER NOT NULL DEFAULT 0, bot_retry_at INTEGER,
        import_failures INTEGER NOT NULL DEFAULT 0, import_retry_at INTEGER
      )`);
      const columns = await sql.execute("PRAGMA table_info(matches)");
      if (!columns.some(({ name }) => name === "nemesis_commit")) {
        await sql.execute("ALTER TABLE matches ADD COLUMN nemesis_commit TEXT");
      }
      if (!columns.some(({ name }) => name === "bot_failures")) {
        await sql.execute("ALTER TABLE matches ADD COLUMN bot_failures INTEGER NOT NULL DEFAULT 0");
      }
      if (!columns.some(({ name }) => name === "bot_retry_at")) {
        await sql.execute("ALTER TABLE matches ADD COLUMN bot_retry_at INTEGER");
      }
      if (!columns.some(({ name }) => name === "import_failures")) {
        await sql.execute("ALTER TABLE matches ADD COLUMN import_failures INTEGER NOT NULL DEFAULT 0");
      }
      if (!columns.some(({ name }) => name === "import_retry_at")) {
        await sql.execute("ALTER TABLE matches ADD COLUMN import_retry_at INTEGER");
      }
      await sql.execute(`CREATE TABLE IF NOT EXISTS moves (
        ply INTEGER PRIMARY KEY, uci TEXT NOT NULL, side TEXT NOT NULL, at INTEGER NOT NULL,
        client_move_id TEXT UNIQUE, seed TEXT, decision TEXT
      )`);
      const moveColumns = await sql.execute("PRAGMA table_info(moves)");
      if (!moveColumns.some(({ name }) => name === "decision")) {
        await sql.execute("ALTER TABLE moves ADD COLUMN decision TEXT");
      }
    } }),
    onWake: async (raw) => {
      const c = raw as unknown as Context;
      const match = await load(c.db, c.key[0]!);
      if (match && workDue(match.state)) {
        raw.waitUntil(runPending(c));
      }
    },
    actions: {
      start: async (raw, input: StartInput) => {
        const c = raw as unknown as Context;
        const matchId = c.key[0]!;
        if (!input.playerId || !["white", "black", "random"].includes(input.ownerColor)) {
          throw new UserError("Invalid match settings", { code: "invalid_match" });
        }
        let chess: Chess;
        try { chess = new Chess(input.initialFen); }
        catch { throw new UserError("Invalid initial FEN", { code: "invalid_match" }); }
        const existing = await load(c.db, matchId);
        if (existing) return (await requireMatch(c, c.db, { matchId, playerId: input.playerId })).state;
        const ownerColor = input.ownerColor === "random" ? (randomInt(2) ? "white" : "black") : input.ownerColor;
        const opening = input.opening === undefined ? null : chosenOpening(input.opening, ownerColor);
        if (input.opening !== undefined && (!opening || input.study || input.initialFen !== undefined)) {
          throw new UserError("These opening moves can’t be played", { code: "invalid_match" });
        }
        const { nemesisCommit, botInput: pinned } = input.study?.opponent ??
          await pinOpponent(c.client(), input.playerId, input.focus, { color: ownerColor, opening });
        const botInput = input.study ? { ...pinned, takeover: input.study.takeover } : pinned;
        const initialFen = chess.fen();
        if (input.study) {
          for (const move of input.study.takeover.prefix) play(chess, move);
          if (chess.isGameOver() || chess.turn() !== ownerColor[0]) throw new UserError("Invalid takeover", { code: "invalid_match" });
        }
        await wake(c);
        const outcome = terminal(chess);
        const { state, created } = await c.db.transaction(async (tx) => {
          const prior = await load(tx, matchId);
          if (prior) {
            if (prior.state.playerId !== input.playerId) {
              throw new UserError("Match not found", { code: "match_not_found" });
            }
            return { state: prior.state, created: false };
          }
          await tx.execute(`INSERT INTO matches
            (id, player_id, owner_color, initial_fen, bot_input, status, result, finished_at, nemesis_commit)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, matchId, input.playerId, ownerColor, initialFen,
            JSON.stringify(botInput), outcome.status, outcome.result ?? null, outcome.result ? Date.now() : null,
            nemesisCommit);
          for (const [ply, uci] of (opening?.moves ?? []).entries()) {
            const side = (ply % 2 ? "black" : "white") === ownerColor ? "owner" : "bot";
            await tx.execute("INSERT INTO moves (ply, uci, side, at) VALUES (?, ?, ?, ?)", ply, uci, side, Date.now());
          }
          return { state: (await requireMatch(c, tx, { matchId })).state, created: true };
        });
        if (created) {
          publish(c, state, false);
          if (state.botThinking || state.result) raw.waitUntil(runPending(c));
        }
        return state;
      },
      get: async (raw, input: Lookup) => {
        const c = raw as unknown as Context;
        const match = await requireMatch(c, c.db, input);
        if (workDue(match.state)) {
          raw.waitUntil(runPending(c));
        }
        return match.state;
      },
      move: async (raw, input: MoveInput) => {
        const c = raw as unknown as Context;
        if (!Number.isSafeInteger(input.ply) || input.ply < 0 ||
            typeof input.clientMoveId !== "string" || !input.clientMoveId || input.clientMoveId.length > 128) {
          throw new UserError("Invalid move submission", { code: "invalid_move" });
        }
        await requireMatch(c, c.db, input);
        await wake(c);
        const { state, changed } = await c.db.transaction(async (tx) => {
          const match = await requireMatch(c, tx, input);
          const prior = match.moves.find((move) => move.client_move_id === input.clientMoveId);
          if (prior) {
            if (Number(prior.ply) !== input.ply || prior.uci !== input.uci) {
              throw new UserError("Move ID already used", { code: "move_conflict" });
            }
            return { state: match.state, changed: false };
          }
          if (input.ply !== match.state.history.length || match.state.botThinking || match.state.result) {
            throw new UserError("Move does not match the current turn", { code: "move_conflict" });
          }
          play(match.chess, input.uci);
          await tx.execute("INSERT INTO moves (ply, uci, side, at, client_move_id) VALUES (?, ?, 'owner', ?, ?)",
            input.ply, input.uci, Date.now(), input.clientMoveId);
          await saveStatus(tx, match.state, terminal(match.chess));
          return { state: (await requireMatch(c, tx, input)).state, changed: true };
        });
        if (changed) {
          publish(c, state, true);
          if (state.botThinking || state.result) raw.waitUntil(runPending(c));
        }
        return state;
      },
      resign: async (raw, input: Lookup) => {
        const c = raw as unknown as Context;
        await requireMatch(c, c.db, input);
        await wake(c);
        const { state, changed } = await c.db.transaction(async (tx) => {
          const { state } = await requireMatch(c, tx, input);
          if (state.result) return { state, changed: false };
          await saveStatus(tx, state, { status: "resigned", result: state.ownerColor === "white" ? "0-1" : "1-0" });
          return { state: (await requireMatch(c, tx, input)).state, changed: true };
        });
        if (changed) {
          publish(c, state, false);
          raw.waitUntil(runPending(c));
        }
        return state;
      },
      recover: async (raw) => {
        const c = raw as unknown as Context;
        if (c.vars.work) {
          const { importing, job } = c.vars.work;
          await wake(c);
          if (importing) await job;
          return;
        }
        await runPending(c);
      },
    },
  });
}
