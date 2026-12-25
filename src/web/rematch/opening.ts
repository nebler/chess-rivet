import { Chess } from "chess.js";
import type { Color, MomentSummary } from "../../domain/types.ts";
import { emptyState } from "../ui/state.ts";

/** `/rematch?opening=e2e4.c7c5&color=white`: a game that starts with these moves. */
export interface Opening { moves: string[]; color: Color }

export const openingsUrl = "/progress?view=openings";
const LONGEST = 40;

export function openingUrl({ moves, color }: Opening) {
  return `/rematch?opening=${moves.join(".")}&color=${color}`;
}

/** Null when the address does not describe a playable start. */
export function readOpening(query: URLSearchParams): Opening | null {
  const moves = (query.get("opening") ?? "").split("."), color = query.get("color");
  if ((color !== "white" && color !== "black") || moves.length > LONGEST) return null;
  const board = new Chess();
  try {
    for (const uci of moves) if (board.move(uci).lan !== uci) return null;
  } catch {
    return null;
  }
  // Two named openings end in mate. The server starts them one move earlier.
  return board.isGameOver() && !board.isCheckmate() ? null : { moves, color };
}

export function badOpening() {
  const node = emptyState({ text: "This opening can’t be played: a move in the address is missing or not allowed.",
    action: { label: "Choose an opening", href: openingsUrl } });
  return node;
}

export interface EarlyMistake { ply: number; fen: string; played: { uci: string; san: string }; better: { uci: string; san: string } }
/** How far after the moves that were set up it is still about the opening. */
const OPENING_FOR = 16;

/** The player's most expensive mistake soon after the opening they chose, from the finished review. */
export function earlyMistake(moments: readonly Partial<MomentSummary>[], setUp: number): EarlyMistake | null {
  const early = moments.filter(m => m.ply !== undefined && m.ply >= setUp && m.ply < setUp + OPENING_FOR && m.fen && m.playedUci && m.playedSan && m.bestUci && m.bestSan)
    .sort((a, b) => (b.drop ?? 0) - (a.drop ?? 0))[0];
  return early ? { ply: early.ply!, fen: early.fen!, played: { uci: early.playedUci!, san: early.playedSan! }, better: { uci: early.bestUci!, san: early.bestSan! } } : null;
}

type Unfinished = { url: string; matchId: string }[];
/** Unfinished opening games on this device, newest first. The daily game has its own place and is never touched. */
export function unfinishedOpenings(player: string) {
  const key = "chess-rivet:rematch-openings:" + player;
  const read = (): Unfinished => {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
      return Array.isArray(saved) ? saved.filter((entry): entry is Unfinished[number] =>
        typeof entry?.matchId === "string" && typeof entry.url === "string" && entry.url.startsWith("/rematch?opening=")) : [];
    } catch {
      return [];
    }
  };
  const write = (entries: Unfinished) => {
    try { localStorage.setItem(key, JSON.stringify(entries.slice(0, 5))); } catch { /* Browser storage disabled. */ }
  };
  return {
    latest: () => read()[0]?.url,
    find: (url: string) => read().find(entry => entry.url === url)?.matchId,
    keep: (url: string, matchId: string) => write([{ url, matchId }, ...read().filter(entry => entry.url !== url)]),
    drop: (matchId: string) => write(read().filter(entry => entry.matchId !== matchId)),
  };
}
