import type { Color } from "../../domain/types.ts";
import { vocab } from "../vocab.ts";

export interface BoardFrame {
  /** The holder to place in the page: the board, with the win-chance rail beside it when asked for. */
  readonly el: HTMLDivElement;
  /** Set the owner’s win chance and optional White score. Null hides the rail. Pending dims it until a new score arrives. */
  readonly evaluate: (win: number | null | "pending", whiteEval?: string) => void;
}

/**
 * The one board frame. Whatever draws the squares (Board.ts, the analysis stage, a static
 * diagram) goes inside. The shared corner and edge come from ui.css; the frame adds the options
 * a screen may want around a board. Coordinates are an option of the board itself
 * (`new Stage(color, { coords: true })`).
 *
 * `evaluation`: show the win-chance rail for this player. Stored estimates are from the player's
 * perspective and their colour is at the bottom.
 */
export function boardFrame(board: Element, options: { className?: string; evaluation?: Color } = {}): BoardFrame {
  const el = document.createElement("div");
  el.className = options.className ? "ui-board " + options.className : "ui-board";
  el.append(board);
  if (!options.evaluation) return { el, evaluate: () => {} };
  const owner = options.evaluation;
  const rail = document.createElement("div");
  rail.className = "an-evaluation";
  rail.dataset.owner = owner;
  rail.setAttribute("role", "meter");
  rail.setAttribute("aria-label", vocab.winChance);
  rail.setAttribute("aria-valuemin", "0");
  rail.setAttribute("aria-valuemax", "100");
  const fill = document.createElement("span");
  const score = document.createElement("b");
  rail.append(fill, score);
  el.classList.add("an-evaluated");
  el.prepend(rail);
  return {
    el,
    evaluate(win, whiteEval) {
      const pending = win === "pending";
      rail.style.visibility = win === null ? "hidden" : "visible";
      rail.toggleAttribute("data-pending", pending);
      if (pending) {
        score.textContent = "";
        rail.title = "Checking position…";
        rail.removeAttribute("aria-valuenow");
        rail.setAttribute("aria-valuetext", rail.title);
        return;
      }
      if (win === null) return;
      const value = Math.max(0, Math.min(100, Math.round(win)));
      rail.title = `${vocab.winChance} · ${value}% (${owner}, engine estimate)`;
      rail.setAttribute("aria-valuenow", String(value));
      score.textContent = whiteEval ?? "";
      score.classList.toggle("long", (whiteEval?.length ?? 0) > 4);
      score.dataset.side = whiteEval?.startsWith("-") ? "black" : "white";
      if (whiteEval) rail.title += " · " + whiteEval + " (White)";
      rail.setAttribute("aria-valuetext", whiteEval ? rail.title : value + "%");
      // The fill is the full rail, scaled: only transform moves (see shared.css).
      fill.style.setProperty("--win", String(value / 100));
    },
  };
}
