import { readTimeControl, saveTimeControl } from "../time-control.ts";
import { reviewMistakes } from "../vocab.ts";
import type { ReviewIndex, ReviewIndexGame } from "../../server/analysis/review-types.ts";
import { button, el, link, message, resultMark } from "../games/dom.ts";
import { resultLabel } from "../games/copy.ts";
import { withList } from "../games/routes.ts";
import { ratings } from "./graphs.ts";
import { accuracy, block, delta, formatClass, listDate, ratingHelp, reviewUrl, title } from "./ui.ts";

/** Played in the last day and not checked yet, while checks are still running: the game somebody comes here for. */
const beingChecked = (g: ReviewIndexGame, index: ReviewIndex) =>
  g.mistakes === null && (index.waiting ?? 0) > 0 && g.playedAt > Date.now() / 1000 - 86_400;

function row(g: ReviewIndexGame, index: ReviewIndex) {
  const entry = link("", reviewUrl(g), "rv-entry");
  // A practice game has no rating to win or lose.
  const practice = g.gameId.startsWith("rematch:");
  const opponent = el("span", el("b", g.opponent || "Unknown opponent"), g.opponentRating && !practice ? " " + g.opponentRating : "");
  if (g.opening && !/^unknown(?: opening)?$/i.test(g.opening)) {
    const opening = el("span", g.opening);
    opening.className = "rv-opening";
    opponent.append(opening);
  }
  const time = el("time", listDate(g.playedAt));
  time.dateTime = new Date(g.playedAt * 1000).toISOString();
  time.title = new Date(g.playedAt * 1000).toUTCString();
  // A rise after a loss means games in between are missing here, so the change is not from this game.
  const change = g.result === "loss" && g.ratingDelta! > 0 || g.result === "win" && g.ratingDelta! < 0 ? null : g.ratingDelta;
  const rating = practice ? el("span") : el("span", String(g.myRating ?? "—"), " ", !change ? "" : delta(change));
  const result = resultMark(g.result);
  result.removeAttribute("aria-hidden");
  result.setAttribute("role", "img");
  result.setAttribute("aria-label", resultLabel[g.result]);
  const score = el("span");
  const estimate = el("span");
  const counts = el("span");
  entry.append(result, opponent, time, el("span", practice ? "" : formatClass(g.timeClass)), rating, score, estimate, counts);
  function update(game: ReviewIndexGame, index: ReviewIndex) {
    const error = index.gameRatingFit?.range;
    const ready = game.mistakes !== null;
    score.replaceChildren(ready ? accuracy(game.accuracy) : beingChecked(game, index) ? "Checking…" : "Not checked", el("small", ready ? "Accuracy" : ""));
    entry.dataset.ready = String(ready);
    const value = game.gameRating == null || error == null ? el("b", "—") : el("b", String(game.gameRating), el("span", " ±" + error));
    estimate.classList.toggle("rv-none", game.gameRating == null || error == null);
    estimate.replaceChildren(value, el("small", "Game rating · est."));
    counts.replaceChildren(String(game.mistakes ?? "—"), el("small", game.mistakes === 1 ? "Mistake" : "Mistakes"));
    counts.classList.toggle("rv-minus", !!game.mistakes);
    counts.title = game.mistakes == null || game.blunders == null ? "" : reviewMistakes(game.mistakes, game.blunders);
  }
  update(g, index);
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
      // A loss has the most to teach, so it is the next thing to do whatever was played since. Only a checked game can
      // teach. But the one just lost opens at once, and says its reason as soon as it is there.
      const checked = games.filter(g => shown(g) && (g.accuracy !== null || beingChecked(g, index)));
      const next = checked.find(g => g.result === "loss") ?? checked[0];
      latest.hidden = !next;
      if (next) latest.href = withList(reviewUrl(next), filters);
      latest.textContent = next?.result === "loss" ? "Review your last loss" : "Review your last game";
    };
    pick();
    list.replaceChildren(...filtered.slice(start, start + pageSize).map(game => {
      const item = row(game, index);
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
    const status = data.reviewed < data.total && data.waiting !== 0 ? `${data.reviewed} of ${data.total} checked` : "";
    if (status !== progress.textContent) progress.textContent = status;
    if (index && next.length === games.length && next.every((g, i) =>
      g.gameId === games[i]!.gameId && g.myRating === games[i]!.myRating && g.timeClass === games[i]!.timeClass)) {
      next.forEach(g => rows.get(g.gameId)?.update(g, data));
      games = next;
      index = data;
      pick();
      chart?.update(series());
      return;
    }
    const state = history.state;
    const params = new URLSearchParams(location.search);
    const arrived = !!index && next[0]?.gameId !== games[0]?.gameId;
    const selected = state?.time ?? params.get("time") ?? title(readTimeControl(player));
    results.value = state?.result ?? params.get("result") ?? "";
    if (results.selectedIndex < 0) results.value = "";
    index = data;
    games = next;
    if (!games.length) {
      // The import above says what is going on.
      body.replaceChildren(block("intro", heading));
      return;
    }
    tabs.replaceChildren();
    const byClass = Map.groupBy(games, g => formatClass(g.timeClass));
    const speeds = ["Rapid", "Blitz", "Bullet", "Daily"], place = (name: string) => (speeds.indexOf(name) + 1 || 5) + (name === "Nemesis" ? 1 : 0);
    const classes = [...byClass.keys()].sort((a, b) => place(a) - place(b));
    const most = classes.reduce((a, b) => byClass.get(b)!.length > byClass.get(a)!.length ? b : a);
    chartable = classes.filter(name => byClass.get(name)!.filter(g => g.myRating !== null).length >= 5);
    tabs.hidden = classes.length < 2;
    for (const name of ["", ...classes]) {
      tabs.append(button(name || "All", () => selectClass(name, true)));
    }
    body.replaceChildren(block("intro", heading, progress, tabs), block("history", ledger, trends,
      ...(games.some(g => g.result === "loss") ? [block("more", link("What your losses have in common", "/analysis?view=streak", "review-link"))] : [])));
    const page = state?.page ?? Math.floor(Number(params.get("offset")) / pageSize);
    // The game of a moment ago must be in sight, also when it was not the usual speed.
    const last = games[0]!, hidden = (!state || arrived) && !params.has("time") && last.playedAt > Date.now() / 1000 - 86_400 && formatClass(last.timeClass) !== selected;
    selectClass(hidden ? "" : classes.includes(selected) ? selected : selected ? most : "", false, Number.isSafeInteger(page) && page > 0 ? page : 0);
  };
}
