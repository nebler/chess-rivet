import { readTimeControl, saveTimeControl } from "../time-control.ts";
import { reviewMistakes } from "../vocab.ts";
import type { ReviewIndex, ReviewIndexGame } from "../../server/analysis/review-types.ts";
import { button, el, link, message, resultMark } from "../games/dom.ts";
import { resultLabel } from "../games/copy.ts";
import { withList } from "../games/routes.ts";
import { ratings } from "./graphs.ts";
import { accuracy, block, date, delta, formatClass, ratingHelp, reviewUrl, title } from "./ui.ts";

function row(g: ReviewIndexGame, range?: number) {
  const entry = link("", reviewUrl(g), "rv-entry");
  // A practice game has no rating to win or lose.
  const practice = g.gameId.startsWith("rematch:");
  const opponent = el("span", el("b", g.opponent || "Unknown opponent"), g.opponentRating && !practice ? " " + g.opponentRating : "");
  if (g.opening && !/^unknown(?: opening)?$/i.test(g.opening)) {
    const opening = el("span", g.opening);
    opening.className = "rv-opening";
    opponent.append(opening);
  }
  const time = el("time", date.format(g.playedAt * 1000));
  time.dateTime = new Date(g.playedAt * 1000).toISOString();
  time.title = new Date(g.playedAt * 1000).toUTCString();
  // A rise after a loss means games in between are missing here, so the change is not from this game.
  const change = g.result === "loss" && g.ratingDelta! > 0 || g.result === "win" && g.ratingDelta! < 0 ? null : g.ratingDelta;
  const rating = practice ? el("span") : el("span", String(g.myRating ?? "—"), " ", change === null ? "" : delta(change));
  const result = resultMark(g.result);
  result.removeAttribute("aria-hidden");
  result.setAttribute("role", "img");
  result.setAttribute("aria-label", resultLabel[g.result]);
  const score = el("span");
  const estimate = el("span");
  const counts = el("span");
  entry.append(result, opponent, time, el("span", formatClass(g.timeClass)), rating, score, estimate, counts);
  function update(game: ReviewIndexGame, error?: number) {
    const ready = game.accuracy !== null;
    score.replaceChildren(ready ? accuracy(game.accuracy) : "Not checked", el("small", ready ? "Accuracy" : ""));
    entry.dataset.ready = String(ready);
    const value = game.gameRating == null || error == null ? el("b", "—") : el("b", String(game.gameRating), el("span", " ±" + error));
    estimate.classList.toggle("rv-none", game.gameRating == null || error == null);
    estimate.replaceChildren(value, el("small", "Game rating · est."));
    counts.replaceChildren(String(game.mistakes ?? "—"), el("small", game.mistakes === 1 ? "Mistake" : "Mistakes"));
    counts.classList.toggle("rv-minus", !!game.mistakes);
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

export function historyView(body: HTMLElement, player: string) {
  const progress = message("");
  const heading = el("h2", "Recent games");
  const graph = block("graph");
  const tabs = block("tabs");
  tabs.setAttribute("role", "group");
  tabs.setAttribute("aria-label", "Time control");
  const latest = link("", "/games", "button-primary rv-last");
  const trends = el("details", el("summary", "Rating and accuracy trends"), graph);
  trends.className = "rv-trends";
  const count = el("h3");
  const list = block("list");
  let selectedClass = "";
  const results = filter("All results", ["win", "loss", "draw"], () => renderList());
  const pageSize = 8;
  const pager = block("pager");
  const help = block("about");
  const ledger = block("ledger", block("filters", count, help, results, latest),
    block("columns", ...["", "Opponent", "Date", "Speed", "Rating", "Accuracy", "Game rating · est.", "Mistakes"].map(s => el("span", s))), list, pager);
  let games: readonly ReviewIndexGame[] = [];
  let chartable: string[] = [];
  let active = "";
  let index: ReviewIndex;
  let chart: ReturnType<typeof ratings> | undefined;
  let pick = () => {};
  const rows = new Map<string, ReturnType<typeof row>>();
  const series = () => games.filter(g => formatClass(g.timeClass) === active && g.myRating !== null).reverse();

  function selectClass(name: string, remember = false, page = 0) {
    if (remember) saveTimeControl(player, name.toLowerCase());
    selectedClass = name;
    active = chartable.includes(name) ? name : "";
    renderGraph();
    renderList(page);
  }

  const shown = (g: ReviewIndexGame) => (!results.value || g.result === results.value) &&
    (!selectedClass || formatClass(g.timeClass) === selectedClass);

  function renderList(page = 0) {
    const filtered = games.filter(shown);
    const type = selectedClass ? " " + selectedClass : "";
    count.textContent = `${filtered.length}${type} ${filtered.length === 1 ? "game" : "games"}`;
    if (page * pageSize >= filtered.length) page = 0;
    history.replaceState({ page, time: selectedClass, result: results.value }, "");
    rows.clear();
    const start = page * pageSize;
    const filters = new URLSearchParams();
    if (start) filters.set("offset", String(start));
    if (results.value) filters.set("result", results.value);
    if (selectedClass !== title(readTimeControl(player))) filters.set("time", selectedClass);
    pick = () => {
      // A loss has the most to teach, so it is the next thing to do whatever was played since. Only a checked game can teach yet.
      const checked = games.filter(g => g.accuracy !== null && shown(g));
      const next = checked.find(g => g.result === "loss") ?? checked[0];
      latest.hidden = !next;
      if (next) latest.href = withList(reviewUrl(next), filters);
      latest.textContent = next?.result === "loss" ? "Review your last loss" : "Review your last game";
    };
    pick();
    list.replaceChildren(...filtered.slice(start, start + pageSize).map(game => {
      const item = row(game, index.gameRatingFit?.range);
      item.entry.href = withList(reviewUrl(game), filters);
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
    for (const tab of tabs.children) tab.setAttribute("aria-pressed", String(tab.textContent === (selectedClass || "All")));
    trends.hidden = !active;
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
    const status = data.reviewed < data.total ? `${data.reviewed} of ${data.total} checked` : "";
    if (status !== progress.textContent) progress.textContent = status;
    if (index && next.length === games.length && next.every((g, i) =>
      g.gameId === games[i]!.gameId && g.myRating === games[i]!.myRating && g.timeClass === games[i]!.timeClass)) {
      next.forEach(g => rows.get(g.gameId)?.update(g, data.gameRatingFit?.range));
      games = next;
      pick();
      chart?.update(series());
      index = data;
      return;
    }
    const state = history.state;
    const params = new URLSearchParams(location.search);
    const selected = state?.time ?? params.get("time") ?? title(readTimeControl(player));
    results.value = state?.result ?? params.get("result") ?? "";
    if (results.selectedIndex < 0) results.value = "";
    index = data;
    games = next;
    if (!games.length) {
      body.replaceChildren(block("intro", heading), message("Games will appear here as they’re imported."));
      return;
    }
    tabs.replaceChildren();
    const byClass = Map.groupBy(games, g => formatClass(g.timeClass));
    const classes = [...byClass.keys()].sort((a, b) => byClass.get(b)!.length - byClass.get(a)!.length);
    chartable = classes.filter(name => byClass.get(name)!.filter(g => g.myRating !== null).length >= 5);
    tabs.hidden = classes.length < 2;
    for (const name of ["", ...classes]) {
      tabs.append(button(name || "All", () => selectClass(name, true)));
    }
    body.replaceChildren(block("intro", heading, progress, tabs), block("history", ledger, trends,
      ...(games.some(g => g.result === "loss") ? [block("more", link("What your losses have in common", "/analysis?view=streak", "review-link"))] : [])));
    const page = state?.page ?? Math.floor(Number(params.get("offset")) / pageSize);
    selectClass(classes.includes(selected) ? selected : selected ? classes[0]! : "", false, Number.isSafeInteger(page) && page > 0 ? page : 0);
  };
}
