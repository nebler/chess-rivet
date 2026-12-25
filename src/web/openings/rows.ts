import { Stage } from "../analysis/shared/stage.ts";
import { el } from "../games/dom.ts";
import { workedOn } from "./memory.ts";
import { openingUrl, results, side, verdictWords, worthFixing, type Opening, type Verdict } from "./words.ts";

/** The shape of a game: level, and where it drops. It repeats the words beside it, for a glance. */
const SHAPE: Record<Verdict, string> = {
  weak: "M2 5H8L15 16H34", unlucky: "M2 5H21L28 16H34", strong: "M2 13H10L18 4H34", fine: "M2 10H34", few: "M2 10H4M10 10H12M18 10H20M26 10H28M34 10H34",
};
export function verdict(opening: Opening) {
  const node = el("p");
  node.className = "op-verdict";
  node.dataset.verdict = opening.verdict;
  node.innerHTML = `<svg viewBox="0 0 36 20" aria-hidden="true"><path class="op-split" d="M18 1V19"/><path d="${SHAPE[opening.verdict]}"/></svg>`;
  node.append(verdictWords(opening));
  return node;
}

/** One tick per game: a win stands up, a loss hangs down, a draw is on the line. */
export function score(opening: Opening) {
  const ticks = el("span");
  ticks.className = "op-ticks";
  ticks.setAttribute("aria-hidden", "true");
  ticks.toggleAttribute("data-many", opening.games > 40);
  for (const [n, result] of [[opening.wins, "win"], [opening.draws, "draw"], [opening.losses, "loss"]] as const) {
    for (let i = 0; i < n; i++) { const tick = el("i"); tick.dataset.result = result; ticks.append(tick); }
  }
  const node = el("p", el("span", results(opening)), ticks);
  node.className = "op-score";
  return node;
}

const toFix = ({ verdict, leak }: Opening) => verdict === "fine" && worthFixing(leak);
/** The position that matters: where it goes wrong with the usual move on it, else the opening itself. */
function thumb(opening: Opening) {
  const board = new Stage(opening.color), leak = opening.verdict === "weak" || toFix(opening) ? opening.leak : null;
  board.set(leak?.fen ?? opening.fen);
  if (leak) {
    const from = leak.played.uci.slice(0, 2), to = leak.played.uci.slice(2, 4);
    board.wash(from, to);
    board.arrow(from, to, "played");
  }
  board.el.setAttribute("aria-hidden", "true");
  board.el.removeAttribute("role");
  board.el.inert = true;
  return board.el;
}

function row(player: string, opening: Opening, open: (id: string) => void) {
  const small = opening.verdict === "strong", worked = workedOn(player, opening);
  const link = el("a", ...small ? [] : [thumb(opening)], el("div", el("h4", opening.name), score(opening), verdict(opening)));
  if (worked && opening.verdict === "weak") link.lastElementChild!.append(note(worked.known ? "You know the better move now" : "You worked on this"));
  link.className = small ? "op-row op-small" : "op-row";
  link.dataset.verdict = opening.verdict;
  return go(link, opening, open);
}
/** Opens in place; with a modifier key it is a plain link. */
function go(link: HTMLAnchorElement, opening: Opening, open: (id: string) => void) {
  link.href = openingUrl(opening.id);
  link.addEventListener("click", event => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    open(opening.id);
  });
  return link;
}
/** Names only. Openings played once say nothing, so they are only counted. */
function names(label: string, openings: readonly Opening[], open: (id: string) => void) {
  const few = label !== "Fine", named = few ? openings.filter(o => o.games > 1).slice(0, 4) : openings, left = openings.length - named.length;
  const list = el("div", el("h4", label), el("p", ...named.map(o => go(el("a", el("span", o.name),...few ? [" ", note(results(o))] : []), o, open)),
    ...left ? [note(named.length ? `and ${left} more` : `${left} ${left === 1 ? "opening" : "openings"}, too few games each to say`)] : []));
  list.className = "op-names";
  return list;
}
function note(text: string) {
  const node = el("small", text);
  node.className = "op-note";
  return node;
}

/** The rest as White and as Black, in the server's order (worst first). What needs nothing gets one line. */
export function openingRows(player: string, openings: readonly Opening[], open: (id: string) => void) {
  const node = el("div");
  node.className = "op-rest";
  for (const color of ["white", "black"] as const) {
    const all = openings.filter(o => o.color === color), fine = all.filter(o => o.verdict === "fine" && !toFix(o)), few = all.filter(o => o.verdict === "few");
    if (!all.length) continue;
    node.append(el("section", el("h3", "As " + side(color)), ...all.filter(o => !fine.includes(o) && !few.includes(o)).map(o => row(player, o, open)),
      ...fine.length ? [names("Fine", fine, open)] : [], ...few.length ? [names("Too few games", few.sort((a, b) => b.games - a.games), open)] : []));
  }
  return node;
}
