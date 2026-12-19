import { cause, mistakeName, vocab } from "../vocab.ts";
import type { GameInsightKind, GameRecord, MomentKind, ReviewPhase } from "../../domain/types.ts";

export const formatCount = new Intl.NumberFormat().format;
const day = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
export const gameDate = (game: GameRecord) => day.format(game.playedAt * 1000);

export const insightLabel: Record<GameInsightKind, string> = {
  "time-pressure": cause.time,
  "too-fast": "Played too quickly",
  "resign-in-non-lost": "Playable at resignation",
  "flag-in-non-lost": "Playable when time ran out",
  "opening-loss": cause.opening,
  "thrown-win": cause.slip,
  stalemate: "Stalemate",
  conversion: "Kept the lead and won",
  moment: vocab.mistake,
  "game-summary": "Game takeaway",
};

// Earlier imports keep the original takeaway in storage.
export const takeawayText = (text: string) => text.replace(
  /^You had a winning advantage earlier\. After (.+), it slipped and you never regained it\.$/,
  "You were winning earlier. After $1, you lost the lead and never got it back.",
).replace(
  /^You won and still held an advantage of about \+[\d.]+ when the game ended after (.+)\.$/,
  "You were still ahead when the game ended after $1.",
).replace(
  /^A position worth replaying is move (\d+)\. You played (.+) and lost about [\d.]+ points of advantage\.$/,
  "Look at move $1. Your win chance fell after $2.",
).replace(
  "Replay the final position and look at which pieces covered your king's escape squares.",
  "Look at the final position. Which pieces covered your king’s escape squares?",
);

export const momentLabel = (kind: MomentKind) => mistakeName[kind] ?? vocab.mistake;

export const resultLabel = { win: "Won", loss: "Lost", draw: "Drew" } as const;

export const reviewReady = (phase?: ReviewPhase | null) => phase === "completed" || phase === "nemesis_pending";

export const pageSize = 12;
export function historyOffset() {
  const offset = Number(new URLSearchParams(location.search).get("offset"));
  return Number.isSafeInteger(offset) && offset > 0 && offset % pageSize === 0 ? offset : 0;
}

export function historyUrl(offset: number, gameId?: string) {
  return `/games${offset ? `?offset=${offset}` : ""}#${gameId ? `game-${encodeURIComponent(gameId)}` : "recent-games"}`;
}

export function reportUrl(gameId: string, offset = 0) {
  const query = new URLSearchParams({ gameId });
  if (offset) query.set("offset", String(offset));
  return `/timeline?${query}`;
}
