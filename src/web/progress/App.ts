import { readTimeControl, saveTimeControl } from "../time-control.ts";
import { evidencePanel } from "./evidence.ts";
import { mistakeName, mistakeTheme, themeLabel, vocab } from "../vocab.ts";
import type { PlayerProgress, ThemeRecurrence } from "../../progress/query.ts";
import { practiceQueue, showQueue } from "../practice.ts";
import { PATIENCE_MS } from "../games/api.ts";
import { recentAnalysisPractice } from "../analysisPractice.ts";
import { Stage } from "../analysis/shared/stage.ts";
import { symbolFor, symbolNode } from "../symbols.ts";
import { comparableWindow, compare, defaultPracticeTheme, groupGames, heroComparisonTheme, recentTrend, topTheme, WINDOW_SIZES } from "./summary.ts";
import { errorState, loadingState } from "../ui/state.ts";
import "./progress.css";

type Credentials = { player: string; token: string };
// Progress aggregates all saved lessons, including those on uncounted moves.
type Counts = PlayerProgress["totals"];
type Motif = keyof Counts["byMotif"];

const number = new Intl.NumberFormat();
const rateNumber = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const shortDate = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", timeZone: "UTC" });
const kindLabels = {
  "missed-threat": mistakeName["missed-threat"], "missed-tactic": mistakeName["missed-tactic"],
  "thrown-win": mistakeName["thrown-win"], blunder: mistakeName.blunder,
};

function rate(count: number, games: number) {
  if (!games) return "—";
  const average = count / games;
  return average > 0 && average < 0.01 ? `<${rateNumber.format(0.01)}` : rateNumber.format(average);
}

/** Theme names read as names: "Fork", "Mate in one". */
function label(value: string) {
  if (value === "untagged") return "Uncategorized";
  if (value === "coach") return "Other memory checks";
  return mistakeTheme(value);
}

function sentence(text: string) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function plural(count: number, one: string, many = `${one}s`) {
  return `${number.format(count)} ${count === 1 ? one : many}`;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, ...children: Array<Node | string>) {
  const node = document.createElement(tag);
  node.append(...children);
  return node;
}

function meta(...children: Array<Node | string>) {
  const p = el("p", ...children);
  p.className = "drill-meta";
  return p;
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

function puzzleLink(text = "Open practice", moment?: string) {
  const link = el("a", text);
  link.className = "review-link";
  link.href = moment ? `/drills?moment=${encodeURIComponent(moment)}` : "/drills";
  return link;
}

/** A collapsed section whose open state survives reloads of the page data. */
type OpenState = Map<string, boolean>;
function disclosure(key: string, open: OpenState, title: string, hint: string, ...body: Node[]) {
  const summary = el("summary", el("span", title), el("small", hint));
  const details = el("details", summary, ...body);
  details.className = "progress-disclosure";
  details.dataset.section = key;
  details.open = open.get(key) ?? false;
  details.addEventListener("toggle", () => open.set(key, details.open));
  return details;
}

/** A collapsed note under a comparison that says exactly what was counted. */
function method(key: string, open: OpenState, hint: string, ...items: string[]) {
  const details = el("details", el("summary", el("span", "What counts"), el("small", hint)), el("ul", ...items.map(item => el("li", item))));
  details.className = "progress-method";
  details.dataset.section = key;
  details.open = open.get(key) ?? false;
  details.addEventListener("toggle", () => open.set(key, details.open));
  return details;
}

/** The counts carry no cause. Always visible, one line. */
function caveat(small: boolean) {
  const note = meta(`${small ? "Small sample. " : ""}Counts don’t show what caused a change.`);
  note.classList.add("practice-caveat");
  return note;
}

/** Before/after counts for one theme, in plain words. Shared by the summary and the all-themes view. */
function comparisonNodes(row: ThemeRecurrence, limit: number, group: string, open: OpenState, key: string): Node[] {
  const result = compare(row);
  const theme = themeLabel(row.theme);
  const date = new Date(row.startedAt).toLocaleDateString(undefined, { dateStyle: "medium" });
  const start = `graded ${theme} practice on ${date}`;
  if (result.kind === "waiting") {
    return [
      el("p", `${sentence(group)} checked so far: ${number.format(result.availableBefore)} before and ${number.format(result.availableAfter)} after ${start}.`),
      meta("A comparison needs at least 5 games on each side."),
    ];
  }
  const n = result.n;
  const sides = plural(n, "game");
  const notes = method(key, open, `${sides} each side`,
    `${sentence(group)} Chess Sense checked, split at ${start}.`,
    `Uses the practice date with the most games on both sides. Each game with this mistake counts once.`,
    `Uses the ${sides} nearest that date on each side, at most ${number.format(limit)} (your Latest games setting).`,
    "This shows a difference in counts, not its cause. Opponents and game conditions change too.");
  if (result.kind === "few") {
    return [
      el("p", `Before ${result.before} of ${n} · After ${result.after} of ${n}`),
      meta(`Too few games to compare: ${plural(n, "game")} on each side so far. A comparison needs 5.`),
      notes,
    ];
  }
  function bar(name: string, count: number) {
    const gauge = el("meter");
    gauge.max = n;
    gauge.value = count;
    gauge.setAttribute("aria-label", name);
    gauge.setAttribute("aria-valuetext", `${count} of ${n} games`);
    return el("div", el("span", name), gauge, el("strong", `${count} of ${n}`));
  }
  const bars = el("div", bar("Before", result.before), bar("After", result.after));
  bars.className = "practice-bars";
  const gap = Math.abs(result.after - result.before);
  // A game or two either way is luck. Only a gap that chance rarely makes gets a direction.
  const direction = result.clear ? `This mistake showed up in ${result.direction} games after practice.` : "About the same so far.";
  const delta = result.clear ? ` ${gap} ${result.direction} out of ${n}.`
    : result.direction === "same" ? " It showed up in the same number of games before and after practice."
    : ` ${plural(gap, `${result.direction} game`)} after practice is too close to tell.`;
  const verdict = el("p", el("strong", direction), delta);
  verdict.className = "practice-verdict";
  return [
    bars,
    verdict,
    caveat(result.small),
    notes,
  ];
}

/** Lead panel: what you miss most, the one thing to do about it, then whether it shows up less after practice. */
function summaryPanel(data: PlayerProgress, selection: string, open: OpenState) {
  const hero = el("section");
  hero.className = "progress-hero hero";
  hero.setAttribute("aria-labelledby", "progress-hero-title");
  const totals = data.totals;
  const group = groupGames(selection);
  if (!totals.gamesReviewed) {
    const title = el("h2", "No games checked yet");
    title.id = "progress-hero-title";
    const intro = el("p", `Once Chess Sense checks a finished game, its mistakes will appear here. Try another group above.`);
    intro.className = "progress-intro";
    const action = puzzleLink();
    action.className = "button-primary progress-action";
    hero.append(title, intro, action);
    return hero;
  }
  const top = topTheme(totals);
  const games = `${number.format(totals.gamesReviewed)} ${totals.gamesReviewed === 1 ? group.replace(/games$/, "game") : group}`;
  const focus = el("div");
  focus.className = "progress-focus";
  const kicker = el("p", top?.tied ? "Tied for most common mistake" : top?.count === 1 ? "Seen once" : "Your most common mistake");
  kicker.className = "progress-kicker";
  if (top) {
    const name = el("h2", el("span", label(top.theme)));
    name.id = "progress-hero-title";
    const mark = symbolNode(symbolFor(top.theme));
    const tile = el("span", mark);
    tile.className = "progress-mark";
    tile.setAttribute("aria-hidden", "true");
    const counts = el("p", `${number.format(top.count)} of ${plural(top.moments, vocab.lesson.toLowerCase())} in ${games}`);
    counts.className = "progress-intro";
    focus.append(tile, kicker, name, counts);
  } else {
    const name = el("h2", "No theme recorded yet");
    name.id = "progress-hero-title";
    const counts = el("p", `${plural(totals.moments, vocab.lesson.toLowerCase())} in ${games}, none with a named theme.`);
    counts.className = "progress-intro";
    focus.append(kicker, name, counts);
  }
  const target = top && data.practiceTargets?.[top.theme];
  const action = target ? puzzleLink(vocab.practiceThis + " theme", target) : puzzleLink("Open practice");
  action.className = "button-primary progress-action";
  focus.append(action);
  hero.append(focus);

  if (top && data.recurrence) {
    const effect = el("div");
    effect.className = "progress-effect";
    const row = data.recurrence.find(r => r.theme === top.theme);
    effect.append(el("h3", "In real games after practice"));
    if (row) effect.append(...comparisonNodes(row, data.lastGames.limit, group, open, "method-top"));
    else effect.append(el("p", `No graded ${themeLabel(top.theme)} puzzles yet. After your first one, later ${group} are compared with earlier ones.`));
    hero.append(effect);
  } else if (top && selection === "rematch") {
    const note = el("p", "Puzzle practice is compared with rated games only, so Nemesis practice games have no before and after view.");
    note.className = "progress-effect progress-effect-note";
    hero.append(note);
  }
  return hero;
}

function trend(data: PlayerProgress, previous?: HTMLElement) {
  const section = el("div");
  section.className = "trend-card";
  if (!data.weekly.some(week => week.gamesReviewed)) {
    section.append(el("p", "No games checked from the last 12 weeks."));
    return section;
  }
  const motifs = new Set(data.weekly.flatMap((week) => Object.keys(week.byMotif) as Motif[]));
  const select = el("select", ...[["", "All lessons"], ...[...motifs].sort().map((motif) => [motif, label(motif)])]
    .map(([value, name]) => {
      const option = el("option", name!);
      option.value = value!;
      return option;
    }));
  select.setAttribute("aria-label", "Theme for weekly averages");
  const selected = previous?.querySelector("select")?.value;
  const wasOpen = previous?.querySelector("details")?.open ?? false;
  if (selected && motifs.has(selected as Motif)) select.value = selected;
  const caption = meta("Average lessons per game. Solid marks mean none. Dashes mean no games checked.");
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
        ? `${date} · ${plural(count, vocab.lesson.toLowerCase())} · ${plural(games, "game")} · ${rate(count, games)} per game`
        : `${date} · No games checked`;
      if (!games) bar.className = "trend-no-games";
      else if (!count) bar.className = "trend-zero";
      else bar.style.setProperty("--bar", `${100 * Math.min(1, count / games / axisMax)}%`);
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
    const currentSummary = el("p", el("strong", "Week to date"), el("span",
      current.games
        ? `${plural(current.games, "game")} · ${plural(current.count, vocab.lesson.toLowerCase())} · ${rate(current.count, current.games)} per game`
        : "No games checked"));
    currentSummary.className = "trend-current-summary";
    const target = key && data.practiceTargets?.[key];
    if (target) {
      const practice = puzzleLink(vocab.practiceThis + " theme", target);
      practice.setAttribute("aria-label", `${vocab.practiceThis} theme · ${label(key)}`);
      currentSummary.append(practice);
    }
    const details = el("details", el("summary", "Weekly counts and rates"), table(
      ["Week of", "Games checked", "Lessons", "Per game"],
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

/**
 * Every practiced theme, one at a time. The summary already shows the leading theme, so this opens on
 * another one; the leading theme stays in the list, marked as shown above.
 */
function afterPractice(rows: ThemeRecurrence[], limit: number, data: PlayerProgress, group: string, open: OpenState, shown?: string, previous?: string) {
  const section = el("div");
  section.className = "practice-effect";
  const themes = el("select", ...rows.map(row => new Option(row.theme === shown ? `${label(row.theme)} (shown above)` : label(row.theme), row.theme)));
  themes.setAttribute("aria-label", "Theme for before and after practice");
  themes.value = previous && rows.some(r => r.theme === previous) ? previous : defaultPracticeTheme(rows, shown)!;
  const body = el("div");
  body.setAttribute("aria-live", "polite");
  body.setAttribute("aria-atomic", "true");
  const picker = el("label", el("span", "Theme"), themes);
  picker.className = "progress-filter";
  section.append(picker, body);
  function draw() {
    const row = rows[themes.selectedIndex]!;
    body.replaceChildren(...comparisonNodes(row, limit, group, open, "method-all"));
    const target = data.practiceTargets?.[row.theme];
    if (target) body.append(puzzleLink(vocab.practiceThis + " theme", target));
  }
  themes.onchange = draw;
  draw();
  return section;
}

function puzzleResults(data: PlayerProgress) {
  const sorted = [...data.practiceByTheme].sort((a, b) => b.attempts - a.attempts || a.theme.localeCompare(b.theme));
  const shares = sorted.map(({ attempts, clean }) => attempts >= 5 ? clean / attempts : undefined);
  const rows = sorted.map(({ theme, attempts, clean }, index) => {
    const share = shares[index];
    return [themeLabel(theme), `${number.format(clean)} of ${number.format(attempts)}`, share === undefined ? "—" : `${rateNumber.format(100 * share)}%`];
  });
  const body = el("div", meta("All-time results from your games, memory checks and the puzzle catalog. A puzzle can have several themes."),
    meter(table(["Theme", "Without help", "Rate"], rows), 2, shares, "win"));
  body.className = "table-card";
  if (shares.includes(undefined)) body.append(meta("Rates appear after 5 attempts per theme."));
  return body;
}

export async function openProgress(mount: HTMLElement, credentials: Credentials) {
  let games = 30;
  // Session-only pointer to a recent Analysis defense; it does not depend on the filters below.
  const analysis = recentAnalysisPractice(credentials.player, fen => {
    const board = new Stage(fen.split(" ")[1] === "b" ? "black" : "white");
    board.set(fen);
    board.el.setAttribute("aria-hidden", "true");
    board.el.inert = true;
    return board.el;
  });
  const selection = el("select");
  for (const type of ["rapid", "blitz", "bullet", "daily", "rematch"]) {
    selection.add(new Option(type === "rematch" ? "Nemesis practice" : `Rated ${type}`, type));
  }
  selection.className = "control";
  const filter = el("label", "Games ", selection);
  filter.className = "progress-selection";
  selection.value = readTimeControl(credentials.player);
  selection.onchange = () => {
    saveTimeControl(credentials.player, selection.value);
    void load(true);
  };
  let pending: AbortController | undefined;
  const windowSize = el("select", ...WINDOW_SIZES.map((size) => {
    const option = el("option", String(size));
    option.value = String(size);
    return option;
  }));
  windowSize.value = String(games);
  windowSize.setAttribute("aria-label", "Recent games to count");
  const windowLabel = el("label", el("span", "Latest"), windowSize, el("span", "games"));
  windowLabel.className = "progress-filter";
  const recentHead = el("div", el("h2", "Recent games"), windowLabel);
  recentHead.className = "progress-recent-head";
  const summary = el("p");
  summary.className = "progress-summary";
  summary.setAttribute("role", "status");
  const verdict = el("p");
  verdict.className = "progress-verdict";
  const feedback = el("div");
  const recentBody = el("div");
  // The recent section stays mounted across window changes so the select keeps focus.
  const recent = el("section", recentHead, feedback, summary, verdict, recentBody);
  recent.className = "progress-recent";
  recent.setAttribute("aria-label", "Recent games");
  const content = el("div");
  content.className = "progress-page";
  const queue = practiceQueue();
  mount.replaceChildren(...analysis ? [analysis] : [], queue, filter, content);
  const open: OpenState = new Map();
  let currentHero: HTMLElement | undefined;
  let currentMore: HTMLElement | undefined;
  let displayedGames = games;
  windowSize.addEventListener("change", () => { games = Number(windowSize.value); void load(false); });

  function renderRecent(data: PlayerProgress) {
    const stats = data.lastGames;
    const totals = data.totals;
    recent.hidden = !stats.gamesReviewed;
    summary.textContent = `${plural(stats.gamesReviewed, "game")} · ${plural(stats.moments, vocab.lesson.toLowerCase())} · ${rate(stats.moments, stats.gamesReviewed)} per game`;
    const change = recentTrend(data, games);
    verdict.replaceChildren();
    if (change.kind === "compare") {
      const words = change.clear ? `${change.direction === "fewer" ? "Fewer" : "More"} lessons per game than` : "About the same as";
      verdict.append(el("strong", `${words} the previous ${number.format(change.games)} games`),
        ` · ${rate(change.previous * change.games, change.games)} per game then.`);
    } else if (change.kind === "needs-more") {
      const smaller = comparableWindow(totals.gamesReviewed, games);
      const smallest = WINDOW_SIZES[0];
      if (smaller) {
        const switcher = el("button", `Compare the latest ${number.format(smaller)}`);
        switcher.type = "button";
        switcher.className = "progress-window-switch";
        switcher.addEventListener("click", () => {
          games = smaller;
          windowSize.value = String(smaller);
          windowSize.focus({ preventScroll: true });
          void load(false);
        });
        verdict.append(`${plural(totals.gamesReviewed, "game")}: not enough for two windows of ${number.format(games)}. `, switcher);
      } else if (games > smallest && totals.gamesReviewed < smallest * 2) {
        verdict.append(`Comparisons start at ${number.format(smallest * 2)} games: the latest ${number.format(smallest)} against the ${number.format(smallest)} before them. ${number.format(totals.gamesReviewed)} so far.`);
      } else {
        verdict.append(`${plural(change.needed, "more game")} needed to compare with the previous ${number.format(change.games)} games.`);
      }
    }
    const previous = change.kind === "compare" ? data.previous : undefined;
    const kinds: Array<[string, string]> = Object.entries(kindLabels);
    // Older reviews stored a single undifferentiated "mistake" kind.
    if (stats.byKind.mistake !== undefined || previous?.byKind.mistake !== undefined) kinds.push(["mistake", "Other (older games)"]);
    const count = (counts: Counts, kind: string) => counts.byKind[kind as keyof Counts["byKind"]] ?? 0;
    const rows = kinds.map(([kind, name]) => [name, number.format(count(stats, kind)), rate(count(stats, kind), stats.gamesReviewed),
      ...(previous ? [rate(count(previous, kind), previous.gamesReviewed)] : [])]);
    const breakdown = meter(table(["Type", "Count", "Per game", ...(previous ? ["Before"] : [])], rows), 1,
      kinds.map(([kind]) => count(stats, kind) / Math.max(1, stats.moments)));
    const notes: Node[] = [];
    if (previous) notes.push(meta(`“Before” is the rate in the previous ${number.format(games)} games.`));
    if (totals.gamesReviewed > stats.gamesReviewed) {
      notes.push(meta(`All ${number.format(totals.gamesReviewed)} games averaged ${rate(totals.moments, totals.gamesReviewed)} lessons per game.`));
    }
    const types = el("div", breakdown, ...notes);
    types.className = "table-card";
    recentBody.replaceChildren(...(data.evidence ? [evidencePanel(data.evidence, selection.value)] : []), disclosure("types", open, "Types of lesson", `${plural(stats.moments, vocab.lesson.toLowerCase())}`, types));
  }

  function renderMore(data: PlayerProgress, previous?: HTMLElement) {
    const more = el("div");
    more.className = "progress-more";
    if (data.totals.gamesReviewed) {
      const weeks = data.weekly.filter(week => week.gamesReviewed);
      const group = groupGames(selection.value);
      const chart = trend(data, previous?.querySelector<HTMLElement>(".trend-card") ?? undefined);
      more.append(disclosure("weekly", open, "Lessons by week", weeks.length ? "Last 12 weeks" : "No games checked in 12 weeks", chart));
      const rows = data.recurrence ?? [];
      // The hero shows the leading theme's comparison; a list holding only that theme would repeat it.
      const shown = heroComparisonTheme(data);
      if (rows.some(row => row.theme !== shown)) {
        const prior = previous?.querySelector<HTMLSelectElement>(".practice-effect select")?.value;
        const others = rows.filter(row => row.theme !== shown).length;
        more.append(disclosure("practice", open, "Before and after practice",
          shown ? `${plural(others, "more theme")}` : plural(rows.length, "practiced theme"),
          afterPractice(rows, data.lastGames.limit, data, group, open, shown, prior)));
      }
    }
    if (data.practiceByTheme.length) {
      more.append(disclosure("puzzles", open, "Puzzle results by theme", plural(data.practiceByTheme.length, "theme"), puzzleResults(data)));
    }
    return more;
  }

  async function load(first: boolean) {
    pending?.abort();
    const controller = new AbortController();
    pending = controller;
    if (first) {
      currentHero = undefined;
      currentMore = undefined;
      content.replaceChildren(loadingState());
    } else {
      feedback.replaceChildren(loadingState());
    }
    try {
      const response = await fetch(`/api/players/${encodeURIComponent(credentials.player)}/progress?games=${games}&weeks=12&selection=${selection.value}`, {
        headers: { authorization: `Bearer ${credentials.token}` },
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(PATIENCE_MS)]),
      });
      if (!response.ok) throw new Error(response.status === 401 ? "Check your owner token." : "Could not load progress.");
      const data: PlayerProgress = await response.json();
      if (controller.signal.aborted) return;
      feedback.replaceChildren();
      void showQueue(queue, credentials, data).then(result => {
        if (result && data.practicePending && !controller.signal.aborted) void load(false);
      });
      renderRecent(data);
      const hero = summaryPanel(data, selection.value, open);
      const more = renderMore(data, currentMore);
      if (first || !currentHero || !currentMore) content.replaceChildren(hero, recent, more);
      else {
        currentHero.replaceWith(hero);
        currentMore.replaceWith(more);
      }
      displayedGames = games;
      currentHero = hero;
      currentMore = more;
    } catch (error) {
      if (controller.signal.aborted) return;
      const requestedGames = games;
      if (!first) {
        games = displayedGames;
        windowSize.value = String(games);
      }
      const target = first ? content : feedback;
      target.replaceChildren(errorState(error, () => {
        games = requestedGames;
        windowSize.value = String(games);
        (first ? selection : windowSize).focus({ preventScroll: true });
        void load(first);
      }, first ? undefined : `Retry ${requestedGames} games`));
    }
  }
  await load(true);
}
