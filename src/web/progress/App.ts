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
function meter(table: HTMLTableElement, column: number, shares: Array<number | undefined>, tone: "accent" | "win" = "accent") {
  table.querySelectorAll("tbody tr").forEach((row, index) => {
    const cell = row.children[column] as HTMLElement | undefined;
    const share = shares[index];
    if (!cell || share === undefined) return;
    cell.classList.add("meter", `meter-${tone}`);
    cell.style.setProperty("--share", String(Math.max(0, Math.min(1, share))));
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
  link.className = "review-link";
  link.href = moment ? `/drills?moment=${encodeURIComponent(moment)}` : "/drills";
  return link;
}

function trend(data: PlayerProgress, previous?: HTMLElement) {
  const section = card(el("h2", "Flagged moments over time"));
  section.classList.add("trend-card");
  if (!data.weekly.some(week => week.gamesReviewed)) {
    section.hidden = !data.totals.gamesReviewed;
    section.append(el("p", "No games reviewed from the last 12 weeks."));
    return section;
  }
  const motifs = new Set(data.weekly.flatMap((week) => Object.keys(week.byMotif) as Motif[]));
  const select = el("select", ...[["", "All flagged moments"], ...[...motifs].sort().map((motif) => [motif, label(motif)])]
    .map(([value, name]) => {
      const option = el("option", name!);
      option.value = value!;
      return option;
    }));
  select.setAttribute("aria-label", "Theme for weekly averages");
  const selected = previous?.querySelector("select")?.value;
  const wasOpen = previous?.querySelector("details")?.open ?? false;
  if (selected && motifs.has(selected as Motif)) select.value = selected;
  const caption = el("p", "Weekly average per reviewed game, up to two flagged moments. Solid marks mean zero flagged. Dashes mean no reviews.");
  caption.className = "drill-meta";
  // Keep the scale fixed when filtering to a subset of the same moments.
  const peak = Math.max(...data.weekly.map(week => week.moments / Math.max(1, week.gamesReviewed)));
  const axisMax = peak === 0 ? 1 : [0.04, 0.1, 0.2, 0.4, 1, 2].find(limit => limit >= peak) ?? Math.ceil(peak);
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
    const axis = el("div", ...[4, 3, 2, 1, 0].map((tick) => el("span", number.format(axisMax * tick / 4))));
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
    const dates = el("div", ...weeks.map(({ date }) => el("span", date)));
    dates.className = "trend-dates";
    const samples = el("div", ...weeks.map(({ games }) => el("span", games ? number.format(games) : "–")));
    samples.className = "trend-samples";
    const plot = el("div", axis, columns, el("span", "Games"), samples, dates);
    plot.className = "trend-plot";
    if (weeks.some(({ games }) => games >= 100)) plot.classList.add("trend-large-samples");
    plot.setAttribute("aria-hidden", "true");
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
    chart.replaceChildren(plot, currentSummary, details);
  }
  select.addEventListener("change", draw);
  draw();
  const selectLabel = el("label", el("span", "Theme"), select);
  selectLabel.className = "progress-filter";
  section.append(caption);
  if (motifs.size) section.append(selectLabel);
  section.append(chart);
  return section;
}

function afterPractice(data: PlayerProgress, previous?: string) {
  const rows = data.recurrence;
  if (!rows) return;
  const heading = el("h2", "After practice");
  const section = card(heading);
  section.classList.add("practice-effect");
  if (!rows.length) {
    section.append(el("p", "Practice a theme from a game review to track it in later rated games. ", puzzleLink()));
    return section;
  }
  const themes = el("select", ...rows.map(row => new Option(label(row.theme), row.theme)));
  themes.setAttribute("aria-label", "Theme for before and after practice");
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
    function bar(name: string, count: number) {
      const meter = el("meter");
      meter.max = n;
      meter.value = count;
      meter.setAttribute("aria-label", name);
      meter.setAttribute("aria-valuetext", `${count} of ${n} games`);
      return el("div", el("span", name), meter, el("strong", `${count} of ${n}`));
    }
    if (!n) {
      body.append(el("p", `Waiting for reviews · ${number.format(row.availableBefore)} before, ${number.format(row.availableAfter)} after.`),
        el("p", "Each group needs at least 5 reviewed games to compare."));
    } else if (n < 5) {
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
      const bars = el("div", bar("Before", row.beforeAffected), bar("After", row.afterAffected));
      bars.className = "practice-bars";
      body.append(bars,
        el("p", el("strong", direction), delta),
        el("small", n < 10 ? el("strong", "This is a small sample. ") : "", "Opponents and game conditions can also affect these counts."),
        el("small", `Each game counts once. We use the nearest reviewed games, up to ${data.lastGames.limit} on each side.`));
    }
    const target = data.practiceTargets?.[row.theme];
    if (target) body.append(puzzleLink(`Practice ${label(row.theme)}`, target));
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
  selection.className = "control";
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
  const summary = el("p");
  summary.className = "progress-summary";
  summary.setAttribute("role", "status");
  const feedback = el("div");
  recent.append(feedback, summary, recentBody);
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
      currentPractice = undefined;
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
      recent.hidden = !stats.gamesReviewed;
      const previous = data.previous?.gamesReviewed === games ? data.previous : undefined;
      const kinds = Object.entries(kindLabels);
      if (stats.byKind.mistake !== undefined || previous?.byKind.mistake !== undefined) kinds.push(["mistake", "Mistakes (legacy)"]);
      const counts = kinds.map(([kind, name]) => {
        const count = stats.byKind[kind as keyof Counts["byKind"]] ?? 0;
        return [name, number.format(count), rate(count, stats.gamesReviewed),
          ...(previous ? [rate(previous.byKind[kind as keyof Counts["byKind"]] ?? 0, previous.gamesReviewed)] : [])];
      });
      summary.textContent = `${number.format(stats.gamesReviewed)} reviewed · ${number.format(stats.moments)} flagged · ${rate(stats.moments, stats.gamesReviewed)} per game`;
      const totals = data.totals;
      const breakdown = meter(table(["Mistake type", "Count", "Per game", ...(previous ? ["Prior rate"] : [])], counts), 1,
        kinds.map(([kind]) => (stats.byKind[kind as keyof Counts["byKind"]] ?? 0) / Math.max(1, stats.moments)));
      const needed = games * 2 - totals.gamesReviewed;
      const priorNote = previous
        ? `Prior rate covers the previous ${games} games.`
        : needed > 0 ? `${number.format(needed)} more ${needed === 1 ? "review" : "reviews"} needed for two groups of ${games}.` : "";
      const note = el("p", priorNote);
      note.className = "drill-meta";
      if (totals.gamesReviewed > stats.gamesReviewed) {
        note.append(` All ${number.format(totals.gamesReviewed)} reviewed games averaged ${rate(totals.moments, totals.gamesReviewed)} flagged moments per game.`);
      }
      recentBody.replaceChildren(breakdown, note);

      const practice = data.practiceByTheme;
      const sortedPractice = [...practice].sort((a, b) => b.attempts - a.attempts || a.theme.localeCompare(b.theme));
      const practiceCard = card(el("h2", "Daily practice by theme"));
      if (practice.length) {
        const description = el("p", "All-time results from your games and the puzzle catalog. A puzzle can have several themes.");
        description.className = "drill-meta";
        const shares = sortedPractice.map(({ attempts, clean }) => attempts >= 5 ? clean / attempts : undefined);
        const rows = sortedPractice.map(({ theme, attempts, clean }, index) => {
          const share = shares[index];
          return [label(theme), `${number.format(clean)} of ${number.format(attempts)}`, share === undefined ? "—" : `${rateNumber.format(100 * share)}%`];
        });
        practiceCard.append(description, meter(table(["Theme", "Unaided", "Rate"], rows), 2, shares, "win"));
        if (shares.includes(undefined)) {
          const threshold = el("p", "Rates appear after 5 attempts per theme.");
          threshold.className = "drill-meta";
          practiceCard.append(threshold);
        }
      } else {
        practiceCard.append(el("p", "Finish a puzzle to see how often you solve each theme without help."), puzzleLink());
      }
      practiceCard.classList.add("table-card");
      if (practiceTable) practiceTable.replaceWith(practiceCard);
      else grid.append(practiceCard);
      practiceTable = practiceCard;
      const figure = el("div");
      figure.className = "progress-figure";
      if (stats.gamesReviewed) {
        const value = el("strong", rate(stats.moments, stats.gamesReviewed));
        value.className = "progress-number";
        const sample = stats.gamesReviewed === 1 ? "1 reviewed game" : `${number.format(stats.gamesReviewed)} reviewed games`;
        const context = el("p", `${number.format(stats.moments)} flagged in ${stats.gamesReviewed < totals.gamesReviewed ? "the latest " : ""}${sample}`);
        context.className = "progress-intro";
        figure.append(el("p", "Flagged moments per game"), value, context);
        if (previous) figure.append(el("p", `Previous ${games} games · ${rate(previous.moments, games)} per game`));
        else if (stats.gamesReviewed < 5) figure.append(el("p", "Too few games to compare."));
      } else {
        const intro = el("p", "Once Chess Rivet reviews a finished game in this group, its mistakes will appear here. You can also choose another group above.");
        intro.className = "progress-intro";
        figure.append(intro);
      }
      const hero = el("section", figure);
      hero.className = "progress-hero hero";
      hero.setAttribute("aria-label", "Summary");
      const ranked = Object.entries(totals.byMotif).filter(([theme, count]) => theme !== "untagged" && count > 0)
        .sort(([a, aCount], [b, bCount]) => bCount - aCount || a.localeCompare(b));
      const leading = ranked[0];
      if (leading) {
        const [theme, count] = leading;
        const target = data.practiceTargets?.[theme];
        const name = target ? puzzleLink(label(theme), target) : el("span", label(theme));
        if (target) {
          name.className = "";
          name.setAttribute("aria-label", `Practice ${label(theme)}`);
        }
        const title = count === 1 ? "Recorded theme" : ranked[1]?.[1] === count ? "Tied for most frequent" : "Most frequent theme";
        const focus = el("p", el("span", `${title} · all reviewed games`), el("span", symbolNode(symbolFor(theme)), name),
          el("span", `${number.format(count)} of ${number.format(totals.moments)} flagged ${totals.moments === 1 ? "moment" : "moments"}`));
        focus.className = "progress-intro progress-focus";
        hero.append(focus);
      }
      const chart = trend(data, currentTrend);
      if (first || !currentHero || !currentTrend) content.replaceChildren(hero, chart, grid);
      else {
        currentHero.replaceWith(hero);
        currentTrend.replaceWith(chart);
      }
      const comparison = totals.gamesReviewed ? afterPractice(data, currentPractice?.querySelector("select")?.value) : undefined;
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
        (first ? selection : windowSize).focus({ preventScroll: true });
        void load(first);
      });
      target.append(retry);
    }
  }
  await load(true);
}
