import type { PlayerProgress } from "../../progress/query.ts";
import { el, link } from "../games/dom.ts";
import { gameUrl } from "../games/routes.ts";
import { hangingTrend } from "./summary.ts";
import "./evidence.css";

const format = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1, minimumFractionDigits: 1 });
const FEW = 5;
const done = { save: "saved it", take: "took it", mate: "found it" };
const tasks = { save: "Save a piece without a guard", take: "Take a piece without a guard", mate: "Checkmate in one" };
const verdicts = {
  fewer: "You leave fewer pieces hanging than before.",
  more: "You left more pieces hanging lately.",
  same: "About the same. A gap this small can be luck.",
};

/** Pieces left hanging, now against before, and the same chance met again after practice. */
export function evidencePanel(data: NonNullable<PlayerProgress["evidence"]>, selection: string, imported = 0) {
  const panel = el("section", el("h3", "Pieces left hanging"));
  panel.className = "game-evidence";
  const trend = hangingTrend(data.windows);
  const rows: Array<[string, number]> = trend.kind === "compare"
    ? [[`Last ${trend.games} games`, trend.latest / trend.games], [`${trend.games} before`, trend.prior / trend.games]]
    // A rate out of a game or two says nothing yet, and can contradict the mistakes listed below it.
    : trend.games >= FEW ? [[`Last ${trend.games} games`, trend.count / trend.games]] : [];
  const most = Math.max(1, ...rows.map(([, rate]) => rate));
  const bars = el("div", ...rows.map(([name, rate]) => {
    const bar = el("i");
    bar.style.setProperty("--share", String(rate / most));
    return el("p", el("span", name), bar, el("strong", format.format(rate)), el("small", "per game"));
  }));
  bars.className = "evidence-bars";
  if (rows.length) panel.append(bars);
  const all = 2 * data.windows[0]!.size;
  // Twice as long a bar is not "about the same" to anybody who looks at it.
  const wide = trend.kind === "compare" && trend.direction === "same" && 4 * Math.abs(trend.latest - trend.prior) >= Math.max(trend.latest, trend.prior, 1);
  panel.append(el("p", trend.kind === "compare" ? wide ? `${trend.latest > trend.prior ? "More" : "Fewer"} than before, but over ${trend.games} games that can still be luck.` : verdicts[trend.direction]
    // Enough were played. They only have to be looked at.
    : imported >= all ? `You’ll see if this goes down once ${all} games are checked.`
    : `Play ${trend.needed} more rated ${selection} ${trend.needed === 1 ? "game" : "games"} to see if this goes down.`));
  for (const example of data.examples) {
    const { original, later, opportunities, handled } = example;
    const board = (p: typeof original, label: string) => {
      const a = link(label + " · Move " + p.moveNumber, gameUrl(p.gameId, p.ply, true));
      a.title = "vs " + p.opponent + " · " + new Date(p.at * 1000).toLocaleDateString();
      return a;
    };
    const pair = el("div", el("h4", tasks[later.task]),
      el("p", `Since you practiced, you ${done[later.task]} ${handled} of ${opportunities} ${opportunities === 1 ? "time" : "times"}.`),
      el("p", board(original, "Missed before"), " → ", board(later, later.handled ? "Got it later" : "Missed later")));
    pair.className = "evidence-pair";
    panel.append(pair);
  }
  panel.append(el("details", el("summary", "What counts"),
    el("p", "Your knights, bishops, rooks and queens that had no guard and could be taken at once, after a move that was a mistake. Rated " + selection + " games only."),
    el("p", "Practice may not be the only reason a number changes: opponents change too.")));
  return panel;
}
