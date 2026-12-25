import { gradeMarks, gradeName as gradeLabels } from "../vocab.ts";
import type { GameRatingFit, MoveGrade, ReviewIndexGame } from "../../server/analysis/review-types.ts";
import { el } from "../games/dom.ts";
import { errorState, loadingState } from "../ui/state.ts";

export function block(name: string, ...children: (Node | string)[]) {
  const node = el("div", ...children);
  node.className = "rv-" + name;
  return node;
}

export function failure(target: HTMLElement, error: unknown, retry: () => void) {
  target.replaceChildren(errorState(error, () => {
    target.replaceChildren(loadingState());
    retry();
  }));
}

export const title = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);
export const formatClass = (value: string | null) => title(value || "Nemesis");
export const date = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", timeZone: "UTC" });
/** An old game needs its year, or a player who comes back after one reads it as last month's. */
export const listDate = (seconds: number) => {
  const at = new Date(seconds * 1000), year = at.getUTCFullYear();
  return date.format(at) + (year === new Date().getUTCFullYear() ? "" : ` ${year}`);
};
export const accuracy = (value: number | null) => value === null ? "—" : Math.round(value * 10) / 10 + "%";
export const reviewUrl = (game: ReviewIndexGame) => "/games?" + new URLSearchParams({ game: game.gameId });

export function delta(value: number | null) {
  const node = el("span", value === null ? "—" : value > 0 ? "+" + value : String(value));
  node.className = value && value > 0 ? "rv-plus" : value && value < 0 ? "rv-minus" : "";
  return node;
}

export const marks = gradeMarks;
export const gradeName = (grade: MoveGrade) => gradeLabels[grade];

export function marked(grade: MoveGrade): grade is keyof typeof marks {
  return grade in marks;
}

const variants: Record<string, string> = {
  chess960: "Chess960", crazyhouse: "Crazyhouse", kingofthehill: "King of the Hill", threecheck: "Three-Check", bughouse: "Bughouse",
};
/** Games that were played and are missing in the list, and why. Null when none is. */
export function leftOutNote(kinds: readonly { kind: string; games: number }[] = []) {
  const special = ["unreadable", "unplayed"], other = kinds.filter(k => !special.includes(k.kind));
  const [broken, unplayed] = special.map(kind => kinds.find(k => k.kind === kind)?.games);
  const text = [
    other.length && `Not in this list: ${other.map(k => `${k.games} ${variants[k.kind] ?? title(k.kind)}`).join(", ")}. We only check normal chess.`,
    unplayed && (unplayed === 1 ? "One game ended before the first move." : `${unplayed} games ended before the first move.`),
    broken && (broken === 1 ? "One game came without its moves." : `${broken} games came without their moves.`),
  ].filter(Boolean).join(" ");
  if (!text) return null;
  const note = el("p", text);
  note.className = "drill-meta rv-left-out";
  return note;
}

export function ratingHelp(fit?: GameRatingFit) {
  const details = el("details", el("summary", "How game rating works"),
    el("p", fit
      ? `A guess at how strong this one game looked. It starts from the opponent’s rating and moves with how accurately both of you played. Tested on ${fit.n} player ratings from these games, it was off by ${Math.round(fit.mae)} points on average, and 9 times out of 10 by less than ${fit.range}.`
      : "Game ratings need at least 20 checked games with ratings for both players."));
  details.className = "rv-method";
  details.name = "review-help";
  return details;
}
