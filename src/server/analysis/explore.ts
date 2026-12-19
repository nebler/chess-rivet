import { Chess, type Square } from "chess.js";
import { playLine } from "../../domain/threats.ts";
import { analysisEngine, winChance } from "./engine.ts";
import type { AnalysisRequest } from "./index.ts";

/** All scores are from White's perspective, like the saved game. PV includes the first move. */
export interface Exploration {
  eval: string;
  white: number;
  lines: { uci: string; san: string; cp: number; mate: number | null; eval: string; pv: string[] }[];
}

// chess.js validates the placement syntax and kings, but also accepts partial FEN,
// impossible castling rights and positions in which the other king can be captured.
function position(fen: unknown) {
  if (typeof fen !== "string" || fen.length > 128 ||
      !/^[prnbqkPRNBQK1-8/]+ [wb] (?:-|(?=[KQkq])K?Q?k?q?) (?:-|[a-h][36]) \d{1,4} [1-9]\d{0,5}$/.test(fen)) return;
  const board = new Chess(fen);
  const pieces = board.board().flat().filter(p => p !== null);
  const [,, rights, ep, half] = fen.split(" ");
  for (const color of ["w", "b"] as const) {
    const side = pieces.filter(p => p.color === color);
    const king = side.find(p => p.type === "k")!;
    if (color !== board.turn() && board.isAttacked(king.square, board.turn())) return;
    const count = (type: string) => side.filter(p => p.type === type).length;
    const promoted = Math.max(0, count("q") - 1) + ["r", "b", "n"].reduce((n, type) => n + Math.max(0, count(type) - 2), 0);
    if (side.length > 16 || count("p") + promoted > 8) return;
    const rank = color === "w" ? "1" : "8";
    for (const [file, flag] of [["a", "Q"], ["h", "K"]] as const) {
      if (!rights!.includes(color === "w" ? flag : flag.toLowerCase())) continue;
      const rook = board.get((file + rank) as Square);
      if (king.square !== "e" + rank || rook?.color !== color || rook.type !== "r") return;
    }
  }
  if (ep !== "-") {
    const file = ep![0]!;
    const white = board.turn() === "w";
    const pawn = board.get((file + (white ? 5 : 4)) as Square);
    if (half !== "0" || board.get(ep as Square) || board.get((file + (white ? 7 : 2)) as Square) ||
        pawn?.type !== "p" || pawn.color === board.turn()) return;
  }
  return board;
}

async function search(board: Chess): Promise<Exploration> {
  const sign = board.turn() === "w" ? 1 : -1;
  if (board.isGameOver()) {
    if (!board.isCheckmate()) return { lines: [], white: 50, eval: "0.0" };
    return { lines: [], white: sign === 1 ? 0 : 100, eval: sign === 1 ? "-M0" : "M0" };
  }
  // No background callback selects the interactive judge lane.
  const variations = await analysisEngine.analyse(board.fen(), { nodes: 55_000, multiPv: 3 });
  const lines = variations.flatMap(line => {
    const pv = playLine(board, line.pv, 5).moves.map(m => m.san);
    if (!pv[0]) return [];
    const cp = sign * line.cp;
    const mate = line.mate === null ? null : sign * line.mate;
    const pawns = (Math.round(Math.abs(cp) / 10) / 10).toFixed(1);
    const label = mate !== null ? (mate < 0 ? "-" : "") + "M" + Math.abs(mate)
      : pawns === "0.0" ? pawns : (cp > 0 ? "+" : "-") + pawns;
    return [{ uci: line.move, san: pv[0], cp, mate, pv, eval: label }];
  });
  const best = lines[0];
  if (!best) throw new Error("Missing engine line");
  return { lines, white: winChance(best.cp), eval: best.eval };
}

// A small, process-local cache also coalesces simultaneous visits to the same position.
const cache = new Map<string, Promise<Exploration>>();
export async function explore(request: AnalysisRequest) {
  let board;
  try {
    const body = await request.body() as { fen?: unknown } | null;
    board = position(body?.fen);
  } catch { /* Invalid FEN or malformed request. */ }
  if (!board) {
    request.sendJson(400, { error: "Expected a legal FEN." });
    return;
  }
  const key = board.fen();
  let result = cache.get(key);
  if (!result) {
    if (cache.size >= 256) cache.delete(cache.keys().next().value!);
    result = search(board);
    cache.set(key, result);
  }
  try {
    request.sendJson(200, await result);
  } catch {
    if (cache.get(key) === result) cache.delete(key);
    request.sendJson(503, { error: "The engine didn’t answer." });
  }
}
