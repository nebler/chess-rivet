import { chosenTimeControl, readTimeControl, saveTimeControl } from "../time-control.ts";
import { evidencePanel } from "./evidence.ts";
import { mistakeTheme, themeLabel, vocab } from "../vocab.ts";
import type { PlayerProgress, ThemeRecurrence } from "../../progress/query.ts";
import { showQueue } from "../practice.ts";
import { PATIENCE_MS } from "../games/api.ts";
import { recentAnalysisPractice } from "../analysisPractice.ts";
import { Stage } from "../analysis/shared/stage.ts";
import { symbolFor, symbolNode } from "../symbols.ts";
import { compare, defaultPracticeTheme, groupGames, heroComparisonTheme, MIN_GAMES_PER_SIDE, topTheme } from "./summary.ts";
import { emptyState, errorState, loadingState, stateWords } from "../ui/state.ts";
import "./progress.css";

type Credentials = { player: string; token: string };
/** The most games on one side of a comparison. */
const GAMES = 30;
const number = new Intl.NumberFormat();
const rateNumber = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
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
  const start = `your first ${theme} practice on ${date}`;
  if (result.kind === "waiting") {
    return [
      el("p", result.availableAfter < MIN_GAMES_PER_SIDE
        ? `Play ${plural(MIN_GAMES_PER_SIDE - result.availableAfter, `more ${group.replace(/games$/, "game")}`)} and this shows if it happens less since you practiced.`
        : `Only ${plural(result.availableBefore, "game")} from before you practiced ${theme}. A comparison needs ${MIN_GAMES_PER_SIDE}.`),
    ];
  }
  const n = result.n;
  const sides = plural(n, "game");
  const notes = method(key, open, `${sides} each side`,
    `${sentence(group)} Chess Sense checked, split at ${start}.`,
    `Uses the practice date with the most games on both sides. Each game with this mistake counts once.`,
    `Uses the ${sides} nearest that date on each side, at most ${number.format(limit)}.`,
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

/** Are you getting better: the rating as it was, and the pieces you leave hanging, each against your own earlier games. */
function answerPanel(data: PlayerProgress, selection: string) {
  const ratings = data.ratings ?? [];
  // Nemesis practice has neither.
  if (!data.evidence && !(data.practicePending && data.ratings) || !data.totals.gamesReviewed && !ratings.length) return null;
  const section = el("section", el("h2", "Are you getting better?"));
  section.className = "progress-answer";
  const rating = el("section", el("h3", `${sentence(selection)} rating`));
  rating.className = "progress-rating";
  if (ratings.length) {
    const now = ratings.at(-1)!, change = now - ratings[0]!, games = ratings.length - 1;
    const line = el("p", el("strong", number.format(now)));
    if (games) line.append(` ${change > 0 ? "up " + number.format(change) : change < 0 ? "down " + number.format(-change) : "the same"} over ${games === 1 ? "one game" : `${number.format(games)} games`}`);
    rating.append(line);
    if (ratings.length > 2) rating.append(ratingLine(ratings));
  } else rating.append(el("p", `No rated ${selection} games yet.`));
  section.append(rating, data.evidence ? evidencePanel(data.evidence, selection, ratings.length) : loadingState({ label: "Counting the pieces you left hanging" }));
  return section;
}

/** The shape of the rating, without axes: the figures stand beside it. */
function ratingLine(ratings: readonly number[]) {
  const ns = "http://www.w3.org/2000/svg", svg = document.createElementNS(ns, "svg"), line = document.createElementNS(ns, "polyline");
  const low = Math.min(...ratings), span = Math.max(40, Math.max(...ratings) - low);
  svg.setAttribute("viewBox", "0 0 100 40");
  svg.setAttribute("preserveAspectRatio", "none");
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", `Rating from ${ratings[0]} to ${ratings.at(-1)}, between ${low} and ${Math.max(...ratings)}`);
  line.setAttribute("points", ratings.map((r, i) => `${(100 * i / (ratings.length - 1)).toFixed(1)},${(38 - 36 * (r - low) / span).toFixed(1)}`).join(" "));
  svg.append(line);
  return svg;
}

/** Do they stick? Every saved mistake is in one of three places, the last one being where it should end up. */
function mistakesPanel(data: PlayerProgress["ownPractice"]) {
  const all = data ? data.fixed + data.learning + data.waiting : 0;
  if (!data || !all) return [];
  const parts = [["fixed", data.fixed, vocab.fixed], ["learning", data.learning, vocab.learning], ["waiting", data.waiting, vocab.waiting]] as const;
  const bar = el("div", ...parts.filter(([, count]) => count).map(([kind, count]) => {
    const part = el("i");
    part.dataset.kind = kind;
    part.style.flexGrow = String(count);
    return part;
  }));
  bar.className = "progress-stack";
  bar.setAttribute("aria-hidden", "true");
  const list = el("ul", ...parts.map(([kind, count, name]) => {
    const item = el("li", el("strong", number.format(count)), " " + name);
    item.dataset.kind = kind;
    return item;
  }));
  list.className = "progress-counts";
  return [el("h3", "All your mistakes"), bar, list,
    el("p", data.fixed ? "Fixed means you still knew it days later." : "Solve one again after 3 and 7 days and it is fixed.")];
}

/** What you miss most, the one thing to do about it, then whether your mistakes stick and show up less. */
function summaryPanel(data: PlayerProgress, selection: string, open: OpenState, mistakes: HTMLElement) {
  const hero = el("section");
  hero.className = "progress-hero hero";
  hero.setAttribute("aria-labelledby", "progress-hero-title");
  const totals = data.totals;
  const group = groupGames(selection);
  if (!totals.gamesReviewed) return emptyState(selection === "rematch"
    ? { title: "No Nemesis games yet", text: "Finish one and its mistakes appear here.", action: { label: "Play Nemesis", href: "/rematch" } }
    // The rating above comes from the same games, so they are here and only wait for their check.
    : data.ratings?.length ? { text: "Your most common mistake appears here once your games are checked.", action: { label: "See your games", href: "/games" } }
    : { title: `No ${group} yet`, text: "Only rated games count here. You can choose another kind above.", action: { label: "See your games", href: "/games" } });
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
    const counts = el("p", `${number.format(top.count)} of ${plural(top.moments, vocab.mistake.toLowerCase())} saved from ${games}`);
    counts.className = "progress-intro";
    focus.append(tile, kicker, name, counts);
  } else {
    const name = el("h2", "No theme recorded yet");
    name.id = "progress-hero-title";
    const counts = el("p", `${plural(totals.moments, vocab.mistake.toLowerCase())} saved from ${games}, none with a named theme.`);
    counts.className = "progress-intro";
    focus.append(kicker, name, counts);
  }
  const target = top && data.practiceTargets?.[top.theme];
  const action = target ? puzzleLink(vocab.practiceThis + " mistake", target) : puzzleLink("Open practice");
  action.className = "button-primary progress-action";
  focus.append(action);
  hero.append(focus);

  const effect = el("div", mistakes);
  effect.className = "progress-effect";
  // Before and after practice only once there are games on both sides. Until then there is nothing to see.
  const row = data.recurrence?.find(r => r.theme === heroComparisonTheme(data));
  if (row) effect.append(el("h3", `${label(row.theme)}, before and after you practiced it`), ...comparisonNodes(row, data.lastGames.limit, group, open, "method-top"));
  hero.append(effect);
  return hero;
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
    if (target) body.append(puzzleLink(vocab.practiceThis + " mistake", target));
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
    selection.add(new Option(type === "rematch" ? vocab.nemesis : sentence(type), type));
  }
  selection.className = "control";
  const filter = el("label", el("span", "Games"), selection);
  filter.className = "progress-selection";
  selection.value = readTimeControl(credentials.player);
  selection.onchange = () => {
    saveTimeControl(credentials.player, selection.value);
    void load(true);
  };
  let pending: AbortController | undefined;
  const content = el("div");
  content.className = "progress-page";
  const queue = el("section");
  queue.className = "progress-mistakes practice-queue";
  queue.hidden = true;
  // Beside the two tabs, so the answer starts right under the header.
  document.querySelector(".page-heading")!.append(filter);
  mount.replaceChildren(...analysis ? [analysis] : [], content);
  const open: OpenState = new Map();
  function renderMore(data: PlayerProgress, previous?: string) {
    const more = el("div");
    more.className = "progress-more";
    // A mistake with no games after practice yet has nothing to compare.
    const rows = (data.recurrence ?? []).filter(row => compare(row).kind !== "waiting");
    // The hero shows the leading theme's comparison; a list holding only that theme would repeat it.
    const shown = heroComparisonTheme(data);
    if (data.totals.gamesReviewed && rows.some(row => row.theme !== shown)) {
      const others = rows.filter(row => row.theme !== shown).length;
      more.append(disclosure("practice", open, "Before and after practice",
        shown ? `${plural(others, "more theme")}` : plural(rows.length, "practiced theme"),
        afterPractice(rows, data.lastGames.limit, data, groupGames(selection.value), open, shown, previous)));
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
    if (first) content.replaceChildren(loadingState());
    try {
      const response = await fetch(`/api/players/${encodeURIComponent(credentials.player)}/progress?games=${GAMES}&weeks=1&selection=${selection.value}`, {
        headers: { authorization: `Bearer ${credentials.token}` },
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(PATIENCE_MS)]),
      });
      if (!response.ok) throw new Error(response.status === 401 ? "Check your owner token." : stateWords.failed);
      const data: PlayerProgress = await response.json();
      if (controller.signal.aborted) return;
      if (!data.totals.gamesReviewed && !data.ratings?.length && !chosenTimeControl(credentials.player)) {
        // Nobody's games yet: choosing a kind of game would only lead to the next empty page.
        filter.hidden = true;
        content.replaceChildren(emptyState({ title: "Are you getting better?", text: "Your games will show it. Bring them in first.", action: { label: "Bring in your games", href: "/games" } }));
        return;
      }
      filter.hidden = false;
      const theme = content.querySelector<HTMLSelectElement>(".practice-effect select")?.value;
      const answer = answerPanel(data, selection.value);
      content.replaceChildren(...answer ? [answer] : [], summaryPanel(data, selection.value, open, queue), renderMore(data, theme));
      // The panel is on the page now, which is what the counting below waits for.
      void showQueue(queue, credentials, data, mistakesPanel).then(result => {
        if (result && data.practicePending && !controller.signal.aborted) void load(false);
      });
    } catch (error) {
      // A page that already shows an answer keeps it; only the first load has nothing to show.
      if (controller.signal.aborted || !first) return;
      content.replaceChildren(errorState(error, () => {
        selection.focus({ preventScroll: true });
        void load(true);
      }));
    }
  }
  await load(true);
}
