import type { GameInsightKind, GameRecord, MomentKind, ReviewPhase } from "../../domain/types.ts";

export const formatCount = new Intl.NumberFormat().format;
const day = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
export const gameDate = (game: GameRecord) => day.format(game.playedAt * 1000);

export const insightLabel: Record<GameInsightKind, string> = {
  "time-pressure": "Time trouble",
  "too-fast": "Played too quickly",
  "resign-in-non-lost": "Playable at resignation",
  "flag-in-non-lost": "Playable when time ran out",
  "opening-loss": "Opening trouble",
  "thrown-win": "A win slipped away",
  stalemate: "Stalemate",
  conversion: "Converted an advantage",
  moment: "Turning point",
  "game-summary": "Game takeaway",
};

const momentLabels: Record<MomentKind, string> = {
  blunder: "Blunder", mistake: "Mistake", "missed-tactic": "Missed tactic", "missed-threat": "Missed threat",
  "thrown-win": "Lost winning position", "hung-material": "Hung material", "allowed-mate": "Allowed mate",
  "missed-mate": "Missed mate", other: "Turning point",
};
export const momentLabel = (kind: MomentKind) => momentLabels[kind] ?? "Turning point";

export const resultLabel = { win: "Won", loss: "Lost", draw: "Drew" } as const;

export const reviewReady = (phase?: ReviewPhase | null) => phase === "completed" || phase === "nemesis_pending";
export function reportUrl(gameId: string) {
  return `/timeline?${new URLSearchParams({ gameId })}`;
}
