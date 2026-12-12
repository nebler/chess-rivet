import { motifLabel } from "../../domain/motifs.ts";
import type { PlayerProgress } from "../../progress/query.ts";
import { symbolFor, symbolNode } from "../symbols.ts";
import "./progress.css";

type Credentials = { player: string; token: string };
type Counts = PlayerProgress["totals"];
type Motif = keyof Counts["byMotif"];

const number = new Intl.NumberFormat();
const rateNumber = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const shortDate = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", timeZone: "UTC" });
const kindLabels = { "missed-threat": "Missed threats", "missed-tactic": "Missed tactics", "thrown-win": "Lost winning positions", blunder: "Blunders" };

function rate(count: number, games: number) {
  if (!games) return "—";
  const average = count / games;
  return average > 0 && average < 0.01 ? `<${rateNumber.format(0.01)}` : rateNumber.format(average);
}

function label(value: string) {
  return value === "untagged" ? "Uncategorized" : motifLabel(value);
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, ...children: Array<Node | string>) {
  const node = document.createElement(tag);
  node.append(...children);
  return node;
}

function table(headers: string[], rows: string[][]) {
  return el("table",
    el("thead", el("tr", ...headers.map((header) => {
      const col = el("th", header);
      col.scope = "col";
      return col;
    }))),
    el("tbody", ...rows.map(([name, ...values]) => {
      const row = el("th", name!);
      row.scope = "row";
      return el("tr", row, ...values.map((value) => el("td", value)));
    })),
  );
}

/** Draw a bar behind one numeric column: `share` is 0..1 per row. */
function meter(table: HTMLTableElement, column: number, shares: number[], tone: "accent" | "win" = "accent") {
  table.querySelectorAll("tbody tr").forEach((row, index) => {
    const cell = row.children[column] as HTMLElement | undefined;
    if (!cell) return;
    cell.classList.add("meter", `meter-${tone}`);
    cell.style.setProperty("--share", String(Math.round(100 * Math.max(0, Math.min(1, shares[index] ?? 0))) / 100));
  });
  return table;
}

function card(...children: Array<Node | string>) {
  const section = el("section", ...children);
  section.className = "drill-card";
  return section;
}

function puzzleLink(text = "Open puzzles", moment?: string) {
  const link = el("a", text);
  link.href = moment ? `/drills?moment=${encodeURIComponent(moment)}` : "/drills";
  return link;
}

function trend(data: PlayerProgress, previous?: HTMLElement) {
  const motifs = new Set(data.weekly.flatMap((week) => Object.keys(week.byMotif) as Motif[]));
  const select = el("select", ...[["", "All flagged moments"], ...[...motifs].sort().map((motif) => [motif, label(motif)])]
    .map(([value, name]) => {
      const option = el("option", name!);
      option.value = value!;
      return option;
    }));
  const selected = previous?.querySelector("select")?.value;
  const wasOpen = previous?.querySelector("details")?.open ?? false;
  if (selected && motifs.has(selected as Motif)) select.value = selected;
  const caption = el("p", "Weekly average per reviewed game, up to two flagged moments per game. A solid line means zero. A dashed line means no games were reviewed.");
  caption.className = "drill-meta";
  const chart = el("div");
  function draw() {
    const key = select.value as Motif | "";
    const byWeek = new Map(data.weekly.map((week) => [week.weekStart, week]));
    const monday = new Date();
    monday.setUTCHours(0, 0, 0, 0);
    monday.setUTCDate(monday.getUTCDate() - (monday.getUTCDay() + 6) % 7 - 77);
    const weeks = Array.from({ length: 12 }, () => {
      const stats = byWeek.get(monday.toISOString().slice(0, 10));
      const date = shortDate.format(monday);
      monday.setUTCDate(monday.getUTCDate() + 7);
      return { date, games: stats?.gamesReviewed ?? 0, count: key ? stats?.byMotif[key] ?? 0 : stats?.moments ?? 0 };
    });
    const maximum = Math.max(0.3, ...weeks.map(({ count, games }) => count / Math.max(1, games)));
    const axisMax = Math.ceil(maximum / 0.3) * 0.3;
    const axis = el("div", ...[axisMax, axisMax * 2 / 3, axisMax / 3, 0].map((n) => el("span", number.format(n))));
    axis.className = "trend-axis";
    const columns = el("div", ...weeks.map(({ date, games, count }) => {
      const bar = el("span");
      bar.title = games
        ? `${date} · ${number.format(count)} flagged · ${number.format(games)} reviewed · ${rate(count, games)} per game`
        : `${date} · No reviewed games`;
      if (!games) bar.className = "trend-no-games";
      else if (!count) bar.className = "trend-zero";
      else bar.style.setProperty("--bar", `${100 * count / games / axisMax}%`);
      return bar;
    }));
    columns.className = "trend-bars";
    const plot = el("div", axis, columns);
    plot.className = "trend-plot";
    plot.setAttribute("aria-hidden", "true");
    const dates = el("div", el("span", weeks[0]!.date), el("span", weeks.at(-1)!.date));
    dates.className = "trend-dates";
    dates.setAttribute("aria-hidden", "true");
    const current = weeks.at(-1)!;
    columns.lastElementChild?.classList.add("trend-current");
    const mistakes = `${number.format(current.count)} ${current.count === 1 ? "flagged moment" : "flagged moments"}`;
    const currentSummary = el("p", el("strong", "Week to date"), el("span",
      current.games
        ? `${number.format(current.games)} reviewed · ${mistakes} · ${rate(current.count, current.games)} per game`
        : "No reviewed games"));
    currentSummary.className = "trend-current-summary";
    const target = key && data.practiceTargets?.[key];
    if (target) {
      const practice = puzzleLink("Practice this theme", target);
      practice.setAttribute("aria-label", `Practice this theme · ${label(key)}`);
      currentSummary.append(practice);
    }
    const details = el("details", el("summary", "Weekly counts and rates"), table(
      ["Week of", "Games reviewed", "Flagged", "Per game"],
      weeks.map(({ date, games, count }, index) => [index === weeks.length - 1 ? `${date} (Week to date)` : date,
        games ? number.format(games) : "No games",
        games ? number.format(count) : "—", rate(count, games)]),
    ));
    details.open = chart.querySelector("details")?.open ?? wasOpen;
    chart.replaceChildren(plot, dates, currentSummary, details);
  }
  select.addEventListener("change", draw);
  draw();
  const selectLabel = el("label", el("span", "Theme"), select);
  selectLabel.className = "progress-filter";
  const section = card(el("h2", "Flagged moments over time"), caption, selectLabel, chart);
  section.classList.add("trend-card");
  return section;
}

function afterPractice(data: PlayerProgress, previous?: string) {
  const rows = data.recurrence;
  if (!rows) return;
  const heading = el("h2", "After practice");
  const section = card(heading);
  section.classList.add("practice-effect");
  if (!rows.length) {
    section.append(el("p", "Practise a theme from a game review to track it in later rated games. ", puzzleLink()));
    return section;
  }
  const themes = el("select", ...rows.map(row => new Option(label(row.theme), row.theme)));
  if (previous && rows.some(r => r.theme === previous)) themes.value = previous;
  const body = el("div");
  body.setAttribute("aria-live", "polite");
  body.setAttribute("aria-atomic", "true");
  section.append(el("label", "Theme ", themes), body);
  function draw() {
    const row = rows![themes.selectedIndex]!;
    const n = row.gamesPerSide;
    const date = new Date(row.startedAt).toLocaleDateString(undefined, { dateStyle: "medium" });
    const caption = el("p", `Games flagged for this theme before and after your first puzzle on ${date}.`);
    caption.className = "drill-meta";
    body.replaceChildren(caption);
    if (!n) {
      body.append(el("p", `Waiting for reviews · ${row.availableBefore} before, ${row.availableAfter} after. Both groups need at least one game.`));
      return;
    }
    function bar(name: string, count: number) {
      const meter = el("meter");
      meter.max = n;
      meter.value = count;
      meter.setAttribute("aria-label", name);
      return el("div", el("span", name), meter, el("strong", `${count} of ${n}`));
    }
    if (n < 5) {
      body.append(
        el("p", `Before ${row.beforeAffected} of ${n} · After ${row.afterAffected} of ${n}`),
        el("p", "Too few games to compare. Each group needs at least 5 reviewed games."),
      );
    } else {
      const change = 100 * (row.afterAffected - row.beforeAffected) / n;
      const direction = change === 0 ? "Flagged in the same number of games before and after practice."
        : `Flagged in ${change < 0 ? "fewer" : "more"} games after practice.`;
      const points = Math.abs(change);
      const delta = change === 0 ? "" : ` The share ${change < 0 ? "fell" : "rose"} by ${rateNumber.format(points)} percentage ${points === 1 ? "point" : "points"}.`;
      body.append(bar("Before", row.beforeAffected), bar("After", row.afterAffected),
        el("p", el("strong", direction), delta),
        el("small", n < 10 ? "This is a small sample. " : "", "Opponents and game conditions can also affect these counts."));
    }
    const note = el("small", `Each game counts once. We compare the nearest reviewed games on each side, up to ${data.lastGames.limit} per group. `);
    const target = data.practiceTargets?.[row.theme];
    if (target) note.append(puzzleLink("Practise this theme", target));
    body.append(note);
  }
  themes.onchange = draw;
  draw();
  return section;
}

export async function openProgress(mount: HTMLElement, credentials: Credentials) {
  let games = 30;
  const selection = el("select");
  for (const type of ["rapid", "blitz", "bullet", "daily", "rematch"]) {
    selection.add(new Option(type === "rematch" ? "Nemesis practice" : `Rated ${type}`, type));
  }
  const filter = el("label", "Games ", selection);
  filter.className = "progress-selection";
  selection.onchange = () => void load(true);
  let pending: AbortController | undefined;
  const windowSize = el("select", ...[10, 30, 50, 100, 500].map((size) => {
    const option = el("option", String(size));
    option.value = String(size);
    return option;
  }));
  windowSize.value = String(games);
  const recent = card(el("h2", "Recent games"), el("label", "Games to count", windowSize));
  recent.classList.add("table-card");
  recent.querySelector("label")!.className = "progress-filter";
  const recentBody = el("div");
  const feedback = el("div");
  recent.append(feedback, recentBody);
  const grid = el("div", recent);
  grid.className = "progress-grid";
  const content = el("div");
  mount.replaceChildren(filter, content);
  let currentTrend: HTMLElement | undefined;
  let currentPractice: HTMLElement | undefined;
  let currentHero: HTMLElement | undefined;
  let practiceTable: HTMLElement | undefined;
  let displayedGames = games;
  const setStatus = (body: HTMLElement, role: string, message: string) => {
    const status = el("p", message);
    status.setAttribute("role", role);
    body.replaceChildren(status);
  };
  windowSize.addEventListener("change", () => { games = Number(windowSize.value); void load(false); });

  async function load(first: boolean) {
    pending?.abort();
    const controller = new AbortController();
    pending = controller;
    if (first) {
      currentTrend = undefined;
      setStatus(content, "status", "Loading training progress…");
    } else {
      setStatus(feedback, "status", `Loading ${games} games…`);
    }
    try {
      const response = await fetch(`/api/players/${encodeURIComponent(credentials.player)}/progress?games=${games}&weeks=12&selection=${selection.value}`, {
        headers: { authorization: `Bearer ${credentials.token}` },
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
      });
      if (!response.ok) throw new Error(response.status === 401 ? "Check your owner token." : "Could not load training progress.");
      const data: PlayerProgress = await response.json();
      if (controller.signal.aborted) return;
      feedback.replaceChildren();
      const stats = data.lastGames;
      const previous = data.previous?.gamesReviewed === games ? data.previous : undefined;
      const kinds = Object.entries(kindLabels);
      if (stats.byKind.mistake !== undefined) kinds.push(["mistake", "Mistakes (legacy)"]);
      const counts = kinds.map(([kind, name]) => {
        const count = stats.byKind[kind as keyof Counts["byKind"]] ?? 0;
        return [name, number.format(count), rate(count, stats.gamesReviewed),
          ...(previous ? [rate(previous.byKind[kind as keyof Counts["byKind"]] ?? 0, previous.gamesReviewed)] : [])];
      });
      const summary = el("p", stats.gamesReviewed
        ? `${number.format(stats.gamesReviewed)} reviewed · ${number.format(stats.moments)} flagged · ${rate(stats.moments, stats.gamesReviewed)} per game`
        : "No reviewed games yet.");
      summary.className = "progress-summary";
      if (previous) summary.append(` · previous ${games} games averaged ${rate(previous.moments, games)}`);
      else if (stats.gamesReviewed) summary.append(` · ${games * 2} reviews needed for two equal groups`);
      const peak = Math.max(1, ...Object.values(stats.byKind));
      recentBody.replaceChildren(summary, ...(stats.gamesReviewed ? [meter(table(["Mistake type", "Count", "Per game", ...(previous ? ["Prior rate"] : [])], counts), 1,
        kinds.map(([kind]) => (stats.byKind[kind as keyof Counts["byKind"]] ?? 0) / peak))] : []));

      const practice = data.practiceByTheme;
      const sortedPractice = [...practice].sort((a, b) => b.attempts - a.attempts || a.theme.localeCompare(b.theme));
      const practiceCard = card(el("h2", "Daily practice by theme"),
        practice.length ? meter(table(["Theme", "Attempts", "Clean"], sortedPractice
          .map(({ theme, attempts, clean }) =>
            [label(theme), number.format(attempts), attempts ? `${Math.round(100 * clean / attempts)}%` : "—"]),
        ), 2, sortedPractice.map(({ attempts, clean }) => attempts ? clean / attempts : 0), "win")
          : el("p", "Finish a puzzle to see how often you solve each theme without help."),
        ...(practice.length ? [] : [puzzleLink()]),
      );
      practiceCard.classList.add("table-card");
      if (practiceTable) practiceTable.replaceWith(practiceCard);
      else grid.append(practiceCard);
      practiceTable = practiceCard;
      const totals = data.totals;
      const intro = totals.gamesReviewed === 0
        ? "Once Chess Rivet reviews a finished game in this group, its mistakes will appear here. You can also choose another group above."
        : `All ${number.format(totals.gamesReviewed)} reviewed games · ${number.format(totals.moments)} flagged · ${rate(totals.moments, totals.gamesReviewed)} per game`;
      const summaryLine = el("p", intro);
      summaryLine.className = "progress-intro";
      const figure = el("div");
      figure.className = "progress-figure";
      if (totals.gamesReviewed) {
        const value = el("strong", rate(stats.moments, stats.gamesReviewed));
        value.className = "progress-number";
        figure.append(el("p", `Flagged moments per game · latest ${stats.gamesReviewed}`), value);
        if (previous) figure.append(el("p", `Previous ${games} · ${rate(previous.moments, games)} per game`));
      }
      figure.append(summaryLine);
      const hero = el("section", figure);
      hero.className = "progress-hero hero";
      hero.setAttribute("aria-label", "Summary");
      const leading = Object.entries(totals.byMotif).filter(([theme, count]) => theme !== "untagged" && count > 0)
        .sort(([a, aCount], [b, bCount]) => bCount - aCount || a.localeCompare(b))[0];
      if (leading) {
        const [theme, count] = leading;
        const target = data.practiceTargets?.[theme];
        const focus = el("p", el("span", "Most frequent theme · all games"), el("span", symbolNode(symbolFor(theme)), target ? puzzleLink(label(theme), target) : label(theme)),
          el("span", `${number.format(count)} recorded`));
        focus.className = "progress-intro progress-focus";
        hero.append(focus);
      }
      const chart = trend(data, currentTrend);
      if (first || !currentHero || !currentTrend) content.replaceChildren(hero, chart, grid);
      else {
        currentHero.replaceWith(hero);
        currentTrend.replaceWith(chart);
      }
      const comparison = afterPractice(data, currentPractice?.querySelector("select")?.value);
      currentPractice?.remove();
      if (comparison) hero.after(comparison);
      currentPractice = comparison;
      displayedGames = games;
      currentHero = hero;
      currentTrend = chart;
    } catch (error) {
      if (controller.signal.aborted) return;
      const requestedGames = games;
      if (!first) {
        games = displayedGames;
        windowSize.value = String(games);
      }
      const target = first ? content : feedback;
      setStatus(target, "alert", error instanceof TypeError || error instanceof DOMException
        ? "Could not reach the server." : error instanceof Error ? error.message : "Could not load training progress.");
      const retry = el("button", first ? "Try again" : `Retry ${requestedGames} games`);
      retry.className = "control";
      retry.addEventListener("click", () => {
        games = requestedGames;
        windowSize.value = String(games);
        void load(first);
      });
      target.append(retry);
    }
  }
  await load(true);
}
