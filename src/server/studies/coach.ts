import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, Harness, type ConversationId } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { Chess } from "chess.js";
import { focuses, type CoachingEntry, type Focus, type StudySummary } from "../../domain/study.ts";
import { counters } from "../../web/rematch/planCopy.ts";
import { analysisEngine } from "../analysis/engine.ts";
import type { MatchState } from "../../domain/types.ts";

export async function openCoach(file: string) {
  return Harness.open(await openNodeSqliteStorage(file), { models: createModels(), registry: createRegistry() }, ctx);
}

/** Fork from a common observation. Branches inherit the position, PGN line and
 * review, then keep independent questions, analysis and player notes. */
export async function startSessions(pi: Harness, study: StudySummary, lesson: string | null) {
  const base = await pi.createConversation({ ownership: { kind: "ownerless" } }, ctx);
  await base.commit(tx => tx.appendEntry(base.id, {
    kind: "chess.position", data: { ...study, lesson },
  }), ctx);
  const sessions: ConversationId[] = [];
  for (const focus of focuses) sessions.push(await forkSession(pi, base.id, focus));
  return sessions;
}

export async function forkSession(pi: Harness, id: ConversationId, focus: Focus) {
  const parent = await pi.conversation(id, ctx);
  const head = (await parent?.entries({ order: "descending" }, 1, undefined, ctx))?.items[0];
  if (!parent || !head) throw Error("Coaching session missing");
  const branch = await parent.fork(head.id, { ownership: { kind: "ownerless" } }, ctx);
  await branch.commit(tx => tx.appendEntry(branch.id, {
    kind: "chess.focus", data: { focus, rule: counters[focus] },
  }), ctx);
  return branch.id;
}

export async function coaching(pi: Harness, id: ConversationId, match: MatchState, focus: Focus, note?: string) {
  const branch = await pi.conversation(id, ctx);
  if (!branch) throw Error("Coaching session missing");
  if (note !== undefined) {
    const answer = await feedback(match, focus);
    await branch.commit(tx => tx.appendEntry(id, { kind: "chess.feedback", data: {
      slot: match.study!.slot, prompt: note, answer, moves: match.history.map(m => m.san), fen: match.fen,
    } }), ctx);
  }
  const page = await branch.entries({ order: "descending" }, 30, undefined, ctx);
  return page.items.filter(item => item.kind === "chess.feedback").map(item => item.data as unknown as CoachingEntry);
}

// Local Stockfish supplies the variation. Pi stores the conversation. No personal
// games or journal text go to an external model.
async function feedback(match: MatchState, focus: Focus) {
  if (match.repetition) return "Threefold repetition (1/2-1/2). The same position occurred three times, counting the moves before your turn. Try a different move in another line.";
  if (match.status !== "ongoing") {
    const end = match.status === "resigned" ? "Resignation" : match.status === "checkmate" ? "Checkmate" : "Draw";
    return `${end} (${match.result}). Compare the last move with the original game to see where the lines differ.`;
  }
  const board = new Chess(match.fen);
  const [line] = await analysisEngine.analyse(match.fen, { nodes: 55_000 });
  if (!line?.pv.length) throw Error("Engine did not return a continuation");
  const side = board.turn();
  const loose = board.board().flatMap(row => row.flatMap(piece =>
    piece?.color === side && piece.type !== "k" && !board.isAttacked(piece.square, side) &&
      board.isAttacked(piece.square, side === "w" ? "b" : "w") ? [piece.square] : []));
  const check = board.inCheck();
  const moves = line.pv.slice(0, 4).map(uci => board.move(uci).san);
  const advice = check ? "You’re in check. Find a legal escape first."
    : focus === "hung-material" && loose.length ? `Attacked and unguarded on ${loose.join(", ")}. Check the exchanges before moving.`
    : counters[focus];
  return `${advice} Stockfish suggests ${moves.join(" ")}.`;
}
