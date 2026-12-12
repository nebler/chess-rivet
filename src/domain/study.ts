import type { Color, GameOutcome, MatchState } from "./types.ts";

export const focuses = ["hung-material", "fork", "allowed-mate"] as const;
export type Focus = typeof focuses[number];
export const focusName: Record<Focus, string> = {
  "hung-material": "Loose pieces", fork: "Forks", "allowed-mate": "King safety",
};
export interface StudyOrigin {
  gameId: string;
  pgnHash: string;
  ply: number;
}
export interface Takeover {
  studyId: string;
  prefix: string[];
  slot: number;
}
export interface StudySummary extends StudyOrigin {
  id: string;
  opponent: string;
  moveNumber: number;
  color: Color;
  original: string[];
  result: GameOutcome;
  fen: string;
}
export interface StudyLine {
  matchId: string;
  moves: string[];
  status: MatchState["status"];
  result?: string;
}
export interface StudyView extends StudySummary {
  lines: (StudyLine | null)[];
  selected: Focus | null;
  active: boolean;
}
export interface CoachingEntry {
  slot: number;
  prompt: string;
  answer: string;
  moves: string[];
}
