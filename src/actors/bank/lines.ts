import { Chess } from "chess.js";
import type { RawAccess } from "rivetkit/db";
import { bookLineOf } from "../../domain/opening-book.ts";
import type { LearnedLine, LineResult } from "../../domain/opening.ts";
import { isFixed, isReady, positionKey, reviewAt, type Status } from "./practice.ts";

/** Opening lines the player has played from memory. They come back like mistakes do: the next day, after three days and after a week. */
export async function migrateLines(sql: RawAccess) {
  await sql.execute(`CREATE TABLE IF NOT EXISTS opening_lines (
    moves TEXT NOT NULL, color TEXT NOT NULL, at INTEGER NOT NULL, streak INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (moves, color)
  )`);
}

/** The same line again in one sitting proves nothing yet, so it leaves the plan as it is. A miss starts it over. */
export function nextLine(state: Status | undefined, clean: boolean, at: number): Status {
  if (!clean) return { at, streak: 0, solved: false };
  if (state && !isReady(state, at)) return state;
  return { at, streak: (state?.streak ?? 0) + 1, solved: true };
}

/** From the address of a page or a request: every move has to be legal, and one of them the player's own. */
export function readLineResult(input: unknown): LineResult | null {
  const { moves, color, clean, stop } = (input ?? {}) as Partial<LineResult>;
  if (!Array.isArray(moves) || moves.length > 60 || color !== "white" && color !== "black" || (stop ? stop !== true : typeof clean !== "boolean")) return null;
  if (moves.length < (color === "white" ? 1 : 2)) return null;
  const board = new Chess();
  try {
    for (const uci of moves) if (typeof uci !== "string" || board.move(uci).lan !== uci) return null;
  } catch { return null; }
  return stop ? { moves, color, stop } : { moves, color, clean: clean! };
}

const status = (row: Record<string, unknown>): Status => ({ at: Number(row.at), streak: Number(row.streak), solved: Number(row.streak) > 0 });

export async function saveLine(sql: RawAccess, { moves, color, clean, stop }: LineResult, now: number) {
  const key = moves.join(".");
  if (stop) { await sql.execute(`DELETE FROM opening_lines WHERE moves = ? AND color = ?`, key, color); return; }
  const [row] = await sql.execute(`SELECT at, streak FROM opening_lines WHERE moves = ? AND color = ?`, key, color);
  const next = nextLine(row && status(row), !!clean, now);
  await sql.execute(`INSERT INTO opening_lines(moves, color, at, streak) VALUES (?, ?, ?, ?)
    ON CONFLICT(moves, color) DO UPDATE SET at = excluded.at, streak = excluded.streak`, key, color, next.at, next.streak);
}

function nameOf(moves: readonly string[]) {
  const board = new Chess(), positions = [positionKey(board.fen())];
  for (const uci of moves) positions.push(positionKey(board.move(uci).after));
  return bookLineOf(positions)?.name ?? "Your line";
}

/** Every line that still comes back, the longest waiting first. One that was known after a week is done. */
export async function learnedLines(sql: RawAccess, now: number): Promise<LearnedLine[]> {
  const rows = await sql.execute(`SELECT moves, color, at, streak FROM opening_lines`);
  return rows.map(row => ({ row, state: status(row) })).filter(({ state }) => !isFixed(state))
    .sort((a, b) => reviewAt(a.state) - reviewAt(b.state)).map(({ row, state }) => {
      const moves = String(row.moves).split(".");
      return { moves, color: row.color === "black" ? "black" as const : "white" as const, name: nameOf(moves), at: reviewAt(state), due: isReady(state, now) };
    });
}
