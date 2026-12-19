import { supportedEntry } from "./coordination.ts";
import { Chess } from "chess.js";
import { tactics } from "./tactics.ts";
import { endings } from "./endings.ts";
import { endgamePlans } from "./endgame-plans.ts";
import { centralBreaks } from "./central.ts";
import { matingNet, occurrence } from "./personal.ts";
import type { GameRecord } from "../../domain/types.ts";

// Only count a real opportunity once per game. Never infer intent from a push.
export function scan(
  game: Pick<
    GameRecord,
    "pgn" | "color" | "result" | "timeClass" | "opponent" | "gameId" | "rated" | "pgnHash"
  >,
) {
  const { result, timeClass, opponent, gameId, rated, pgnHash } = game;
  const parsed = new Chess();
  parsed.loadPgn(game.pgn);
  const moves = parsed.history({ verbose: true });
  if (!moves.length) throw Error("No moves");
  let entry = null;
  let storm: number | null = null,
    ending: number | null = null,
    mate = null;
  const pushed = new Set<string>();
  for (const [ply, m] of moves.entries()) {
    if (m.color !== game.color[0]) continue;
    if (
      ply < 50 &&
      m.piece === "p" &&
      /^[gh]/.test(m.from) &&
      !m.captured &&
      (m.color === "w" ? +m.to[1]! >= 4 : +m.to[1]! <= 5)
    )
      pushed.add(m.from[0]!);
    if (pushed.size === 2) storm ??= ply;
    entry ??= supportedEntry(m, ply);
    const placement = m.before.split(" ")[0]!;
    if (!/[nbrq]/i.test(placement) && /p/i.test(placement)) ending ??= ply;
    if (mate || !/[nbrqp]/i.test(placement)) continue;
    const solution = new Chess(m.before).moves().find((s) => s.endsWith("#"));
    if (solution) mate = { fen: m.before, found: m.san.endsWith("#"), played: m.san, solution, ply };
  }
  const side = game.color === "white" ? "w" : "b";
  const candidates = [...tactics(moves, side), ...endings(moves, side), ...endgamePlans(moves, side), ...centralBreaks(moves, side)];
  if (entry) candidates.push(entry);
  if (mate) candidates.push(matingNet(moves[mate.ply]!, mate.ply));
  // One representative position per concept per game. Prefer a demonstrated miss.
  const seen = new Set<string>();
  const insights = candidates
    .sort((a, b) => Number(b.outcome === "missed") - Number(a.outcome === "missed"))
    .filter((i) => !seen.has(i.concept) && seen.add(i.concept))
    .map((i) => occurrence(i, moves, pgnHash));
  return { insights, gameId, pgnHash, timeClass, result, opponent, rated, storm, ending, mate };
}
export type Evidence = ReturnType<typeof scan>;
