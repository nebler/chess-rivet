import type { OpeningLeak, OpeningLine } from "../../domain/opening.ts";
import type { Color } from "../../domain/types.ts";

export type Leak = OpeningLeak;
export type Opening = OpeningLine;
export type Verdict = OpeningLine["verdict"];

export const side = (color: Color) => color === "white" ? "White" : "Black";

export function results({ wins, draws, losses }: Pick<Opening, "wins" | "draws" | "losses">) {
  return [[wins, "won"], [draws, "drawn"], [losses, "lost"]].filter(([n]) => n).map(([n, word]) => `${n} ${word}`).join(", ") || "No games";
}

/** A slip that came back is worth a look, even where nothing is wrong with the opening. */
export const worthFixing = (leak: Leak | null) => !!leak && leak.times > 1;

/** One sentence per verdict. It says where the games are lost, never how sure a formula is. */
export function verdictWords({ verdict, games, leak, score, expected }: Pick<Opening, "verdict" | "games" | "leak" | "score" | "expected">) {
  switch (verdict) {
    case "weak": return "Goes wrong in the opening";
    case "unlucky": return "Good opening, lost later";
    case "strong": return "Works well for you";
    // Seven of eight lost is not "fine" to anybody. When the ratings explain it, that is the news.
    case "fine": return score < .4 && expected !== null && expected < .35 ? `They were stronger players${worthFixing(leak) ? ". One move to fix" : ", not the opening"}`
      : worthFixing(leak) ? "Fine, with one move to fix" : score < .4 ? "Nothing wrong in the opening itself" : "Nothing to fix";
    case "few": return `${games} ${games === 1 ? "game" : "games"}. Too few to say.`;
  }
}

/** The engine's estimate, in the same words as game review. A small cost is only called small. */
export function costWords(cost: number) {
  return cost < 10 ? "It costs you a little each time." : `Your win chance drops by about ${Math.round(cost)} points.`;
}

export const usual = ({ times, reached }: Pick<Leak, "times" | "reached">) => times > 1 && times * 2 > reached;
/** How often the move was played, and only then a habit when it was one. */
export function timesWords(leak: Pick<Leak, "times" | "reached">) {
  const { times, reached } = leak, often = times < reached ? `${times} of ${reached} times` : times === 2 ? "both times" : `all ${times} times`;
  return times === 1 && reached === 1 ? "what you played here" : `${usual(leak) ? "your usual move," : "you played this"} ${often}`;
}

/** Zero-based index of a half-move, as a book prints it. */
export const moveNumber = (ply: number) => `${Math.floor(ply / 2) + 1}${ply % 2 ? "…" : "."}`;

/** The game starts as this opening; Nemesis then steers towards the place where it goes wrong. */
export const nemesisUrl = ({ moves, color }: Opening) => playUrl(moves.map(m => m.uci), color);
// The dots and moves are plain: the address stays readable.
export const playUrl = (moves: readonly string[], color: Color) => `/rematch?opening=${moves.join(".")}&color=${color}`;

export function openingUrl(id?: string) {
  return "/progress?" + new URLSearchParams({ view: "openings", ...(id && { opening: id }) });
}

/** Any opening of the book, and any position on the way. */
export const familyUrl = (id: string) => "/progress?" + new URLSearchParams({ view: "openings", family: id });
export const positionUrl = (moves: readonly string[], color?: Color) => `/progress?view=openings&moves=${moves.join(".")}${color ? "&color=" + color : ""}`;

/** Who stands better, from White's win chance. */
export function standing(white: number, color: Color) {
  const edge = color === "white" ? white - 50 : 50 - white, size = Math.abs(edge);
  if (size <= 5) return "The game is about even.";
  return (edge > 0 ? "You are " : "They are ") + (size <= 9 ? "a little better." : size <= 17 ? "better." : size <= 28 ? "clearly better." : "winning.");
}

/** What an opening gives away against good answers. White starts a little ahead, so Black never quite has half. */
export function risk(white: number | null | undefined, chosenBy: Color) {
  if (white === null || white === undefined) return null;
  const loss = chosenBy === "white" ? 52 - white : white - 52;
  return loss >= 16 ? "bad" as const : loss >= 10 ? "risky" as const : loss >= 6 ? "loose" as const : "sound" as const;
}
export const riskWords = {
  sound: "A sound opening.", loose: "Playable, but it gives a little away.", risky: "Risky: good answers punish it.", bad: "It doesn’t hold up against good answers.",
};

/** The better move was there, but whoever missed it still stands no worse than level: that is no mistake a player would call one. */
export function missedOnly(before: number, after: number, mover: Color) {
  const [had, has] = mover === "white" ? [before, after] : [100 - before, 100 - after];
  return had - has < 20 && has >= 45;
}

/** The model's share of a move in words. A bar beside it shows the size. */
export function shareWords(share: number) {
  return share >= 85 ? "nearly all" : share >= 56 ? "most" : share >= 45 ? "half" : `1 in ${Math.round(100 / share)}`;
}
