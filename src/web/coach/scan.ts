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
  let entry = null,
    mate: number | null = null;
  for (const [ply, m] of moves.entries()) {
    if (m.color !== game.color[0]) continue;
    entry ??= supportedEntry(m, ply);
    // Two bare kings can't checkmate; anything else may.
    if (mate !== null || !/[nbrqp]/i.test(m.before.split(" ")[0]!)) continue;
    if (new Chess(m.before).moves().some((s) => s.endsWith("#"))) mate = ply;
  }
  const side = game.color === "white" ? "w" : "b";
  const candidates = [...tactics(moves, side), ...endings(moves, side), ...endgamePlans(moves, side), ...centralBreaks(moves, side)];
  if (entry) candidates.push(entry);
  if (mate !== null) candidates.push(matingNet(moves[mate]!, mate));
  // One representative position per concept per game. Prefer a demonstrated miss.
  const seen = new Set<string>();
  const insights = candidates
    .sort((a, b) => Number(b.outcome === "missed") - Number(a.outcome === "missed"))
    .filter((i) => !seen.has(i.concept) && seen.add(i.concept))
    .map((i) => occurrence(i, moves, pgnHash));
  return { insights, gameId, pgnHash, timeClass, result, opponent, rated };
}
export type Evidence = ReturnType<typeof scan>;
