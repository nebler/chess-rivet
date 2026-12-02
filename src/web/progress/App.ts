import type { PlayerProgress } from "../../progress/query.ts";
import "./progress.css";

type Credentials = { player: string; token: string };
type Counts = PlayerProgress["totals"];
type Motif = keyof Counts["byMotif"];

const number = new Intl.NumberFormat();
const shortDate = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", timeZone: "UTC" });
const kindLabels = { "missed-threat": "Missed threats", "thrown-win": "Lost winning positions", blunder: "Blunders" };

function label(value: string) {
  return value === "untagged" ? "Uncategorized" :
    value.replace(/([a-z])([A-Z0-9])/g, "$1 $2").replace(/[-_]/g, " ").replace(/^./, (c) => c.toUpperCase());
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

function card(...children: Array<Node | string>) {
  const section = el("section", ...children);
  section.className = "drill-card";
  return section;
}

function puzzleLink() {
  const link = el("a", "Open puzzles");
  link.href = "/drills";
  return link;
}

function trend(data: PlayerProgress, activeMotif: Motif | "") {
  const motifs = new Set(data.weekly.flatMap((week) => Object.keys(week.byMotif) as Motif[]));
  const select = el("select", ...[["", "All mistakes"], ...[...motifs].sort().map((motif) => [motif, label(motif)])]
    .map(([value, name]) => {
      const option = el("option", name!);
      option.value = value!;
      return option;
    }));
  select.value = activeMotif;
  const caption = el("p", "Each bar counts mistakes recorded in games played that week.");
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
    const maximum = Math.max(3, ...weeks.map(({ count }) => count));
    const axisMax = Math.ceil(maximum / 3) * 3;
    const axis = el("div", ...[axisMax, axisMax * 2 / 3, axisMax / 3, 0].map((n) => el("span", number.format(n))));
    axis.className = "trend-axis";
    const columns = el("div", ...weeks.map(({ count }) => {
      const bar = el("span");
      bar.style.setProperty("--bar", `${100 * count / axisMax}%`);
      return bar;
    }));
    columns.className = "trend-bars";
    const plot = el("div", axis, columns);
    plot.className = "trend-plot";
    plot.setAttribute("aria-hidden", "true");
    const dates = el("div", el("span", weeks[0]!.date), el("span", weeks.at(-1)!.date));
    dates.className = "trend-dates";
    dates.setAttribute("aria-hidden", "true");
    const details = el("details", el("summary", "Weekly counts"), table(
      ["Week of", "Games", "Mistakes"],
      weeks.map(({ date, games, count }) => [date, number.format(games), number.format(count)]),
    ));
    chart.replaceChildren(plot, dates, details);
  }
  select.addEventListener("change", draw);
  draw();
  const selectLabel = el("label", el("span", "Motif"), select);
  selectLabel.className = "progress-filter";
  return { section: card(el("h2", "Mistakes over time"), caption, selectLabel, chart), select };
}

export async function openProgress(mount: HTMLElement, credentials: Credentials) {
  let games = 30;
  let activeMotif: Motif | "" = "";
  let pending: AbortController | undefined;
  const windowSize = el("select", ...[10, 30, 50, 100, 500].map((size) => {
    const option = el("option", String(size));
    option.value = String(size);
    return option;
  }));
  windowSize.value = String(games);
  const recent = card(el("h2", "Recent games"), el("label", "Games to count", windowSize));
  recent.querySelector("label")!.className = "progress-filter";
  const recentBody = el("div");
  recent.append(recentBody);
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
    setStatus(first ? mount : recentBody, "status", first ? "Loading training progress…" : "Loading recent games…");
    try {
      const response = await fetch(`/api/players/${encodeURIComponent(credentials.player)}/progress?games=${games}&weeks=12`, {
        headers: { authorization: `Bearer ${credentials.token}` },
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
      });
      if (!response.ok) throw new Error(response.status === 401 ? "Check your owner token." : "Could not load training progress.");
      const data: PlayerProgress = await response.json();
      if (controller.signal.aborted) return;
      const stats = data.lastGames;
      const counts = Object.entries(kindLabels).map(([kind, name]) =>
        [name, number.format(stats.byKind[kind as keyof Counts["byKind"]] ?? 0)]);
      const summary = el("p", `${number.format(stats.gamesReviewed)} reviewed · ${number.format(stats.moments)} mistakes`);
      summary.className = "progress-summary";
      recentBody.replaceChildren(summary, table(["Mistake type", "Count"], counts));
      if (!first) return;
      const practice = data.practiceByTheme;
      const practiceCard = card(el("h2", "Puzzle results by theme"),
        practice.length ? table(["Theme", "Attempts", "Clean"], [...practice]
          .sort((a, b) => b.attempts - a.attempts || a.theme.localeCompare(b.theme))
          .map(({ theme, attempts, clean }) =>
            [label(theme), number.format(attempts), attempts ? `${Math.round(100 * clean / attempts)}%` : "—"]),
        ) : el("p", "Finish a puzzle to see how often you solve each theme without help."),
        ...(practice.length ? [] : [puzzleLink()]),
      );
      const grid = el("div", recent, practiceCard);
      grid.className = "progress-grid";
      const graph = trend(data, activeMotif);
      graph.select.addEventListener("change", () => { activeMotif = graph.select.value as Motif | ""; });
      const intro = data.totals.gamesReviewed === 0
        ? "Once Chess Rivet reviews a finished game, its mistakes will appear here."
        : `${number.format(data.totals.gamesReviewed)} games reviewed · ${number.format(data.totals.moments)} mistakes recorded`;
      const summaryLine = el("p", intro);
      summaryLine.className = "progress-intro";
      mount.replaceChildren(summaryLine, graph.section, grid);
    } catch (error) {
      if (controller.signal.aborted) return;
      const target = first ? mount : recentBody;
      setStatus(target, "alert", error instanceof TypeError || error instanceof DOMException
        ? "Could not reach the server." : error instanceof Error ? error.message : "Could not load training progress.");
      const retry = el("button", "Try again");
      retry.className = "control";
      retry.addEventListener("click", () => { void load(first); });
      target.append(retry);
    }
  }
  await load(true);
}
