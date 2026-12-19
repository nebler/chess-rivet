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
export const formatClass = (value: string | null) => title(value || "Practice");
export const date = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", timeZone: "UTC" });
export const accuracy = (value: number | null) => value === null ? "—" : Math.round(value * 10) / 10 + "%";
export const reviewUrl = (game: ReviewIndexGame) => "/review?" + new URLSearchParams({ game: game.gameId });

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

export function ratingHelp(fit?: GameRatingFit) {
  const details = el("details", el("summary", "How is this calculated?"),
    el("p", fit
      ? `Using opponent rating, time class and the accuracy gap, we averaged ${Math.round(fit.mae)} points of error across ${fit.n} player ratings tested one game at a time (R² ${fit.r2.toFixed(2)}, 90% within ±${fit.range}).`
      : "Game ratings need at least 20 reviewed games with ratings for both players and some variation in those ratings."));
  details.className = "rv-method";
  details.name = "review-help";
  return details;
}
