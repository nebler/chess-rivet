import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { Chess } from "chess.js";
import { moveUci } from "../drill/judge.ts";
import type { LineStep } from "../domain/types.ts";
import type { CatalogPuzzle } from "./match.ts";

export type CatalogStatus = "ready" | "missing" | "error" | "unused";
export interface Catalog {
  status: CatalogStatus;
  puzzles: CatalogPuzzle[];
}

let cache: { path: string; version: string; catalog: Catalog } | undefined;

const stringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

function catalogRow(value: unknown): value is CatalogPuzzle {
  if (!value || typeof value !== "object") return false;
  const row = value as Partial<CatalogPuzzle>;
  return typeof row.id === "string" && typeof row.fen === "string"
    && Number.isInteger(row.rating) && Number.isInteger(row.popularity)
    && stringArray(row.moves) && row.moves.length >= 2 && stringArray(row.themes) && stringArray(row.openings);
}

export async function readCatalog(): Promise<Catalog> {
  const path = join(process.env.CHESS_PUZZLES_DIR || join(homedir(), ".local/share/chess-rivet/puzzles"), "catalog.json");
  try {
    const file = await stat(path);
    const version = `${file.ino}:${file.mtimeMs}:${file.size}`;
    if (cache?.path === path && cache.version === version) return cache.catalog;
    const value: unknown = JSON.parse(await readFile(path, "utf8"));
    const puzzles = Array.isArray(value) ? value.filter(catalogRow) : [];
    if (!puzzles.length) return { status: "error", puzzles };
    const catalog: Catalog = { status: "ready", puzzles };
    cache = { path, version, catalog };
    return catalog;
  } catch (error) {
    return { status: (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "error", puzzles: [] };
  }
}

const tops = new WeakMap<readonly CatalogPuzzle[], number>();
/** The hardest rating a puzzle can be asked for. A catalog ends somewhere, and a strong player should not run past it. */
export function hardest(puzzles: readonly CatalogPuzzle[]) {
  let top = tops.get(puzzles);
  if (top === undefined) tops.set(puzzles, top = puzzles.reduce((most, puzzle) => Math.max(most, puzzle.rating), 400) - 20);
  return top;
}

export function positionKey(fen: string) {
  return fen.split(" ").slice(0, 4).join(" ");
}

export function preparePuzzle(puzzle: CatalogPuzzle) {
  const board = new Chess(puzzle.fen);
  const trigger = asStep(moveUci(board, puzzle.moves[0]!));
  if (board.isGameOver()) throw new Error("Terminal puzzle start");
  const line = puzzle.moves.slice(1).map((uci) => asStep(moveUci(board, uci)));
  if (!line.length || line.length % 2 !== 1) throw new Error("Incomplete puzzle solution");
  return { fen: trigger.fen, trigger, line };
}

export function asStep(move: ReturnType<typeof moveUci>): LineStep {
  return { from: move.from, to: move.to, san: move.san, uci: move.lan, fen: move.after };
}
