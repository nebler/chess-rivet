import type { Color } from "./types.ts";
export interface KingPosition {
  fen: string;
  color: Color;
  mate: string;
  played: string;
  opponent: string;
  gameId: string;
  ply: number;
  playedAt: number;
}
export interface KingHistory {
  lesson: KingPosition | null;
  later: KingPosition[];
  before: { chances: number; converted: number };
  after: { chances: number; converted: number };
  reviewed: number;
}
