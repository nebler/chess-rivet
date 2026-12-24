import type { PlayerProgress } from "../../progress/query.ts";
import { el, link } from "../games/dom.ts";
import { gameUrl } from "../games/routes.ts";
import "./evidence.css";

const format = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const done = { save: "you saved it", take: "you took it", mate: "you found it" };
const tasks = { save: "Save a loose piece", take: "Take a loose piece", mate: "Mate in one" };
export function evidencePanel(data: NonNullable<PlayerProgress["evidence"]>, selection: string, compact = false) {
  const panel = el("section", el("h2", "Hanging pieces per game"), el("p", "Rated " + selection + " · Your pieces · Fully checked games"));
  panel.className = "game-evidence";
  for (const { latest, prior, size } of data.windows) {
    const row = el("div");
    row.className = "evidence-window";
    for (const [label, group] of [["Last", latest], ["Previous", prior]] as const) {
      const rate = group.games ? format.format(group.count / group.games) : "—";
      row.append(el("span", group.games ? label + " " + group.games : label + " group", el("strong", rate),
        el("span", group.count + (group.count === 1 ? " piece in " : " pieces in ") + group.games + (group.games === 1 ? " game" : " games"))));
    }
    panel.append(row);
    if (prior.games < size) panel.append(el("p", "Small sample. This comparison needs " + 2 * size + " fully checked games."));
  }
  for (const example of compact ? data.examples.slice(0, 1) : data.examples) {
    const { original, later, opportunities, handled } = example;
    const board = (p: typeof original, label: string) => {
      const a = link(label + " · " + p.moveNumber + (p.ply % 2 ? "…" : ".") + p.san, gameUrl(p.gameId, p.ply, true));
      a.title = "vs " + p.opponent + " · " + new Date(p.at * 1000).toLocaleDateString();
      return a;
    };
    const pair = el("div", el("h3", tasks[later.task]), el("p", board(original, "Missed before"), " → ",
      board(later, later.handled ? "Got it later" : "Missed later")),
      el("p", (opportunities < 10 ? "Small sample. " : "") + "Since you practiced, " + done[later.task] + " " + handled + " of " + opportunities + " times."));
    pair.className = "evidence-pair";
    panel.append(pair);
  }
  if (!data.examples.length) panel.append(el("p", "No matching before-and-after positions yet."));
  if (compact) panel.append(link("See progress", "/progress", "review-link"));
  else panel.append(el("details", el("summary", "What counts"),
    el("p", "The rate counts defensive hanging-piece lessons and mistakes that allow an immediate engine capture of an undefended knight, bishop, rook or queen. A move counts once."),
    el("p", "Examples pair a miss before the first graded practice of a theme with a later chance in the same time control. The scan checks direct escapes, captures of loose pieces and mate in one. It can miss alternatives. A change here doesn’t prove practice caused it.")));
  return panel;
}
