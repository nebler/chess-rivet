import { reviewMistakes } from "../vocab.ts";
import type { ReviewIndex, ReviewIndexGame } from "../../server/analysis/review-types.ts";
import { button, el, link, message, resultMark } from "../games/dom.ts";
import { resultLabel } from "../games/copy.ts";
import { ratings } from "./graphs.ts";
import { accuracy, block, date, delta, formatClass, ratingHelp, reviewUrl, title } from "./ui.ts";

function row(g: ReviewIndexGame, range?: number) {
  const entry = link("", reviewUrl(g), "rv-entry");
  const opponent = el("span", el("b", g.opponent || "Unknown opponent"), g.opponentRating ? " " + g.opponentRating : "");
  const time = el("time", date.format(g.playedAt * 1000));
  time.dateTime = new Date(g.playedAt * 1000).toISOString();
  time.title = new Date(g.playedAt * 1000).toUTCString();
  const rating = el("span", String(g.myRating ?? "—"), " ", delta(g.ratingDelta));
  const result = resultMark(g.result);
  result.removeAttribute("aria-hidden");
  result.setAttribute("aria-label", resultLabel[g.result]);
  const score = el("span");
  const estimate = el("span");
  const counts = el("span");
  entry.append(result, opponent, time, el("span", formatClass(g.timeClass)), rating, score, estimate, counts);
  function update(game: ReviewIndexGame, error?: number) {
    score.replaceChildren(accuracy(game.accuracy), el("small", "Accuracy"));
    const value = game.gameRating == null || error == null ? el("b", "—") : el("b", String(game.gameRating), el("span", " ±" + error));
    estimate.replaceChildren(value, el("small", "Game rating · est."));
    counts.replaceChildren(String(game.blunders ?? "—"), el("small", game.blunders === 1 ? "Blunder" : "Blunders"));
    counts.classList.toggle("rv-minus", !!game.blunders);
    counts.title = game.mistakes == null || game.blunders == null ? "" : reviewMistakes(game.mistakes, game.blunders);
  }
  update(g, range);
  return { entry, update };
}

function filter(name: string, values: readonly string[], update: () => void) {
  const select = el("select");
  select.className = "control";
  select.setAttribute("aria-label", name);
  select.add(new Option(name, ""));
  for (const value of values) select.add(new Option(value === "win" || value === "loss" || value === "draw" ? resultLabel[value] : title(value), value));
  select.onchange = update;
  return select;
}

export function historyView(body: HTMLElement) {
  const progress = message("");
  const heading = el("h2", "Rating history");
  const graph = block("graph");
  const tabs = block("tabs");
  const count = el("h3");
  const list = block("list");
  const types = filter("All time classes", [], () => selectClass(types.value));
  const results = filter("All results", ["win", "loss", "draw"], () => renderList());
  const pageSize = 8;
  const pager = block("pager");
  const help = block("about");
  const ledger = block("ledger", block("filters", count, help, results, types),
    block("columns", ...["", "Opponent", "Date", "Class", "Rating", "Accuracy", "Game rating · est.", "Blunders"].map(s => el("span", s))), list, pager);
  let games: readonly ReviewIndexGame[] = [];
  let chartable: string[] = [];
  let active = "";
  let index: ReviewIndex;
  let chart: ReturnType<typeof ratings> | undefined;
  const rows = new Map<string, ReturnType<typeof row>>();
  const series = () => games.filter(g => formatClass(g.timeClass) === active && g.myRating !== null).reverse();

  function selectClass(name: string) {
    types.value = name;
    active = chartable.includes(name) ? name : "";
    renderGraph();
    renderList();
  }

  function renderList(page = 0) {
    const filtered = games.filter(g => (!results.value || g.result === results.value) &&
      (!types.value || formatClass(g.timeClass) === types.value));
    count.textContent = filtered.length === 1 ? "1 game" : `${filtered.length} games`;
    rows.clear();
    const start = page * pageSize;
    list.replaceChildren(...filtered.slice(start, start + pageSize).map(game => {
      const item = row(game, index.gameRatingFit?.range);
      rows.set(game.gameId, item);
      return item.entry;
    }));
    if (!rows.size) list.append(message("No games match these filters."));
    pager.replaceChildren();
    if (filtered.length <= pageSize) return;
    const changePage = (next: number) => {
      renderList(next);
      ledger.scrollIntoView({ block: "start" });
      list.querySelector("a")?.focus({ preventScroll: true });
    };
    const newer = button("Newer", () => changePage(page - 1));
    const older = button("Older", () => changePage(page + 1));
    newer.disabled = !page;
    older.disabled = start + pageSize >= filtered.length;
    const jump = el("select");
    jump.className = "control";
    jump.setAttribute("aria-label", "Jump to games");
    for (let i = 0; i < filtered.length; i += pageSize) {
      jump.add(new Option(`${i + 1}–${Math.min(i + pageSize, filtered.length)} of ${filtered.length}`, String(i / pageSize)));
    }
    jump.value = String(page);
    jump.onchange = () => changePage(Number(jump.value));
    pager.append(newer, jump, older);
  }

  function renderGraph() {
    for (const tab of tabs.children) tab.setAttribute("aria-pressed", String(tab.textContent === active));
    graph.hidden = !active;
    if (!active) {
      graph.replaceChildren();
      chart = undefined;
      return;
    }
    const points = series();
    chart = points.length ? ratings(points) : undefined;
    graph.replaceChildren(chart?.chart ?? message("No ratings recorded for these games."));
    const range = index.strength?.find(r => formatClass(r.timeClass) === active);
    if (range && points.length) {
      const summary = el("summary", el("span", `In your last 20 rated ${active.toLowerCase()} games you scored like a `,
        el("b", `~${range.center}`), ` player (likely ${range.low}–${range.high}). Your rating is `, el("b", String(points.at(-1)!.myRating)), "."));
      graph.append(block("strength", el("details", summary, el("p", index.calibration))));
    }
  }

  return (data: ReviewIndex) => {
    const method = ratingHelp(data.gameRatingFit);
    method.open = !!help.querySelector("details[open]");
    help.replaceChildren(method);
    const next = data.games.toSorted((a, b) => b.playedAt - a.playedAt);
    const status = data.reviewed < data.total ? `Checked ${data.reviewed} of ${data.total}` : "";
    if (status !== progress.textContent) progress.textContent = status;
    if (index && next.length === games.length && next.every((g, i) =>
      g.gameId === games[i]!.gameId && g.myRating === games[i]!.myRating && g.timeClass === games[i]!.timeClass)) {
      next.forEach(g => rows.get(g.gameId)?.update(g, data.gameRatingFit?.range));
      games = next;
      chart?.update(series());
      index = data;
      return;
    }
    index = data;
    games = next;
    if (!games.length) {
      body.replaceChildren(block("intro", heading), message("Import games to see your ratings and review every move."), link("Open games", "/games", "review-link"));
      return;
    }
    tabs.replaceChildren();
    types.options.length = 1;
    const byClass = Map.groupBy(games, g => formatClass(g.timeClass));
    const classes = [...byClass.keys()].sort((a, b) => byClass.get(b)!.length - byClass.get(a)!.length);
    chartable = classes.filter(name => byClass.get(name)!.filter(g => g.myRating !== null).length >= 5);
    tabs.hidden = !chartable.length;
    for (const name of classes) {
      types.add(new Option(name, name));
      if (!chartable.includes(name)) continue;
      tabs.append(button(name, () => selectClass(name)));
    }
    body.replaceChildren(block("intro", heading, progress, tabs), block("history", graph, ledger));
    selectClass(chartable[0] ?? "");
  };
}
