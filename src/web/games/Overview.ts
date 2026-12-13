import type { GameRecord, MomentRecord } from "../../domain/types.ts";
import { motifLabel } from "../../domain/motifs.ts";
import type { PlayerProgress } from "../../progress/query.ts";
import { ownerJson, type Credentials, type GameReview, type ImportProgress } from "./api.ts";
import { formatCount, gameDate, historyOffset, historyUrl, insightLabel, momentLabel, pageSize, reportUrl, resultLabel, reviewReady } from "./copy.ts";
import { isTrainableMoment } from "../../puzzles/eligibility.ts";
import { symbolFor, symbolLabel, symbolNode } from "../symbols.ts";
import { annotatedMove, annotation, button, el, errorText, link, message, moveNumberText, swing, winTrace } from "./dom.ts";
import { playedCaption } from "./Report.ts";
import { storyBoard } from "./replay.ts";
import { headline, readStory, revealsReply } from "./story.ts";
import "./games.css";

const reviewsPending = (progress: ImportProgress) =>
  progress.gamesReviewed + progress.gamesFailed < progress.gamesFound;
const active = (progress: ImportProgress) => progress.discoveryStatus === "discovering" ||
  progress.discoveryStatus === "index_error" ||
  (progress.discoveryStatus === "complete" && reviewsPending(progress));

function eta(seconds: number) {
  const minutes = Math.ceil(seconds / 60);
  if (minutes < 1) return "Less than a minute left";
  if (minutes < 60) return `About ${minutes} min left`;
  return `About ${Math.ceil(minutes / 60)} hr left`;
}

function summary(data: ImportProgress) {
  const reviewing = data.discoveryStatus === "complete" && reviewsPending(data);
  const titles = {
    not_started: "Ready to import",
    discovering: "Importing from Chess.com",
    index_error: "Couldn’t load Chess.com archives",
    empty: "No games found",
    complete: reviewing ? "Reviewing games" : "Chess.com history",
  } satisfies Record<ImportProgress["discoveryStatus"], string>;
  // A finished import with every game reviewed needs one number, not two equal ones.
  const done = data.discoveryStatus === "complete" && !reviewing && !data.gamesFailed && data.gamesReviewed === data.gamesFound;
  const stats = done ? [[data.gamesReviewed === 1 ? "game reviewed" : "games reviewed", formatCount(data.gamesReviewed)]] : [
    ["Games found", formatCount(data.gamesFound)],
    ["Reviewed", formatCount(data.gamesReviewed)],
    ...(data.gamesFailed ? [["Review failures", formatCount(data.gamesFailed)]] : []),
  ];
  const counts = el("dl", ...stats.map(([label, value]) => el("div", el("dt", label!), el("dd", value!))));
  counts.className = "import-counts";
  const section = el("section", el("div", el("h2", titles[data.discoveryStatus]), el("p", `@${data.playerId}`)));
  section.className = "import-summary";
  if (done) section.dataset.status = "done";
  if (data.gamesFound || data.discoveryStatus === "empty") section.append(counts);
  if (data.discoveryStatus === "discovering" || reviewing) {
    const bar = el("progress");
    bar.setAttribute("aria-label", reviewing ? "Games reviewed" : "Discovering games");
    if (reviewing) {
      bar.max = data.gamesFound;
      bar.value = data.gamesReviewed;
    }
    const detail = reviewing ? "Reviews appear as they finish"
      : data.archivesFound === null ? "Looking up your Chess.com archives" : "Looking for games in your archives";
    const note = el("p", reviewing && data.etaSeconds !== null && data.etaSeconds >= 0
      ? `${detail} · ${eta(data.etaSeconds)}` : `${detail}…`);
    note.className = "drill-meta";
    section.append(bar, note);
  } else if (data.discoveryStatus === "not_started") {
    section.append(el("p", "Import your completed games to start reviewing them."));
  } else if (data.discoveryStatus === "index_error") {
    const retryAt = data.indexFailure?.retryAt;
    section.append(message(data.indexFailure?.message ?? "The archive lookup failed.", "alert"),
      el("p", retryAt && retryAt > Date.now()
        ? `Next retry at ${new Date(retryAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}.`
        : "The server will retry automatically."));
  } else if (data.discoveryStatus === "empty") {
    section.append(el("p", "Play a game on this Chess.com account, then check again."));
  }
  return section;
}

const symbolTitle = (key: string) => symbolLabel[symbolFor(key)];

/** "What keeps happening": one row per pattern, one square per time it happened, recent ones marked. */
function patterns(data: PlayerProgress) {
  const { totals, lastGames } = data;
  const head = el("div", el("h2", "What keeps happening"));
  head.className = "ledger-head";
  const section = el("section", head);
  section.className = "ledger game-patterns";
  const leading = Object.entries(totals.byMotif).filter(([key, count]) => key !== "untagged" && (count ?? 0) > 0)
    .sort(([a, aCount], [b, bCount]) => (bCount ?? 0) - (aCount ?? 0) || a.localeCompare(b)).slice(0, 5) as Array<[string, number]>;
  if (!leading.length) {
    const empty = el("p", totals.gamesReviewed ? "No patterns recorded yet." : "Patterns appear after your first reviews.");
    empty.className = "lede";
    section.append(empty);
    return section;
  }
  const unit = Math.max(1, Math.ceil(Math.max(...leading.map(([, count]) => count)) / 40));
  const recentGames = lastGames.gamesReviewed === 1 ? "game" : `${formatCount(lastGames.gamesReviewed)} games`;
  const lede = el("p", `${formatCount(totals.moments)} turning ${totals.moments === 1 ? "point" : "points"} in ${formatCount(totals.gamesReviewed)} reviewed ${totals.gamesReviewed === 1 ? "game" : "games"}. Each square represents ${unit === 1 ? "one occurrence" : `up to ${unit} occurrences`}. `);
  const recentWord = el("span", "Coloured");
  recentWord.className = "recent-word";
  lede.append(recentWord, ` squares mark examples from your last ${recentGames}.`);
  lede.className = "lede";
  const rows = el("ol", ...leading.map(([motif, count], index) => {
    const recent = Math.min(count, lastGames.byMotif[motif as keyof typeof lastGames.byMotif] ?? 0);
    const shown = Math.ceil(count / unit);
    const cells = el("span", ...Array.from({ length: shown }, (_, i) => {
      const cell = el("i");
      if (i >= shown - Math.ceil(recent / unit)) cell.className = "recent";
      cell.style.setProperty("--i", String(i));
      return cell;
    }));
    cells.className = "cells";
    cells.setAttribute("aria-hidden", "true");
    const name = el("span", motifLabel(motif).replace(/^./, (letter) => letter.toUpperCase()));
    name.className = "name";
    const total = el("strong", formatCount(count));
    total.className = "count";
    total.setAttribute("aria-label", count === 1 ? "Once" : `${formatCount(count)} times`);
    const recentLine = el("span", ...(recent ? [el("b", formatCount(recent)), ` in your last ${recentGames}`]
      : [`None in your last ${recentGames}`]));
    recentLine.className = "recent-line";
    const row = el("li", symbolNode(symbolFor(motif)), name, total, cells, recentLine);
    row.dataset.motif = motif;
    if (index === 0) row.className = "lead";
    return row;
  }));
  rows.className = "pattern-ranks";
  section.append(lede, rows, link("See training progress", "/progress", "review-link"));
  return section;
}

/** Reuse the reviews behind the game list, including secondary turning points. */
function addExamples(section: HTMLElement, games: GameRecord[], turns: Map<string, MomentRecord[]>, offset: number) {
  for (const row of section.querySelectorAll<HTMLElement>("[data-motif]")) {
    const motif = row.dataset.motif!;
    for (const game of games) {
      const example = turns.get(game.gameId)?.find(moment => moment.motif?.some(tag => tag === motif));
      if (!example) continue;
      const existing = row.querySelector("a");
      const url = `${reportUrl(game.gameId, offset)}#ply-${example.ply}`;
      if (existing?.getAttribute("href") === url || existing === document.activeElement) break;
      const text = `Review move ${example.moveNumber}${game.opponent ? ` vs ${game.opponent}` : ""}`;
      const review = link(text, url, "pattern-example");
      review.setAttribute("aria-label", `${text} · ${motifLabel(motif)}`);
      if (existing) existing.replaceWith(review);
      else row.append(review);
      break;
    }
  }
}

/** The turning point of the latest reviewed game, set on the hero panel. */
function takeaway(review: GameReview) {
  const { game } = review;
  const insight = review.insights?.[0];
  const example = (insight?.ply !== undefined ? review.moments.find((moment) => moment.ply === insight.ply) : undefined)
    ?? [...review.moments].sort((a, b) => b.drop - a.drop)[0];
  const detail = insight?.explanation ?? example?.evidence.explanation?.[0];
  let lead: HTMLElement | undefined;
  // A practice position's explanation that names the reply waits for "Show threat".
  let withheld = false;
  const section = el("article");
  section.className = "latest-review hero";
  let board: HTMLElement | undefined;
  const copy = el("div");
  copy.className = "latest-copy";
  const opponent = `${game.opponent || "unknown opponent"}${game.opponentRating > 0 ? ` ${game.opponentRating}` : ""}`;
  const rival = el("span", `vs ${opponent}`);
  rival.className = "latest-rival";
  rival.title = opponent;
  // On a phone the opponent stays on the same line, so it needs its own separator.
  const separator = el("span", " · ");
  separator.className = "latest-sep";
  const context = el("p", ["Latest review", gameDate(game),
    game.color === "black" ? "Black" : "White", resultLabel[game.result].toLowerCase()].join(" · "), separator, rival);
  context.className = "context latest-context";
  copy.append(context);
  if (example) {
    copy.append(annotatedMove(example.moveNumber, game.color, example.playedSan, annotation(example.kind)));
    const story = readStory(example, game.color, game.pgn);
    const statement = el("h2", story ? headline(story) : playedCaption(example) ?? `You played ${example.playedSan}.`);
    statement.className = "statement";
    statement.setAttribute("aria-live", "polite");
    board = storyBoard(story, game.color, { onReveal: (shown) => {
      statement.textContent = headline(shown);
      if (lead) lead.hidden = false;
    } });
    if (story && detail && revealsReply(story, detail)) withheld = true;
    copy.append(statement);
    const key = symbolFor(example.motif?.[0] ?? example.kind);
    const kindKey = symbolFor(example.kind);
    const tag = el("p", symbolNode(kindKey), el("b", momentLabel(example.kind)),
      ...(key !== kindKey ? [` · ${symbolTitle(example.motif![0]!).toLowerCase()}`] : []));
    tag.className = "tag";
    copy.append(tag);
    const points = review.moments.map((moment) => ({ ply: moment.ply, before: moment.beforeWin, after: moment.afterWin }));
    copy.append(swing(example.beforeWin, example.afterWin, points.length > 1 ? winTrace(points, example.ply) : undefined));
  } else if (insight) {
    const statement = el("h2", insightLabel[insight.kind] ?? "Takeaway");
    statement.className = "statement";
    copy.append(statement);
  }
  if (detail) {
    lead = el("p", detail);
    lead.className = "why latest-lead";
    lead.hidden = withheld;
    copy.append(lead);
  }
  const actions = el("div");
  actions.className = "actions";
  if (example && isTrainableMoment(example)) {
    actions.append(link("Practice this position", `/drills?${new URLSearchParams({ moment: example.momentId })}`, "button-primary"),
      link("Read the game review", reportUrl(game.gameId), "review-link"));
  } else {
    actions.append(link("Read the game review", reportUrl(game.gameId), "button-primary review-link"));
  }
  copy.append(actions);
  if (board) {
    board.classList.add("latest-board");
    section.append(board);
  } else {
    section.classList.add("no-board");
  }
  section.append(copy);
  return section;
}

/** "Where it turned" for one game: its biggest drop, or a clean game. */
function turnCell(game: GameRecord, url: string, moments: MomentRecord[] | undefined) {
  const cell = el("span");
  cell.className = "game-row-turn";
  const fill = (moment: MomentRecord | null | undefined) => {
    if (!reviewReady(game.reviewPhase)) {
      cell.replaceChildren(game.reviewPhase === "failed" ? "Review failed" : "Review pending");
      cell.classList.add("clean");
    } else if (game.momentCount === 0 || moment === null) {
      cell.replaceChildren("Clean game");
      cell.classList.add("clean");
    } else if (moment) {
      const no = el("span", moveNumberText(moment.moveNumber, game.color));
      no.className = "no";
      const ann = el("span", annotation(moment.kind));
      ann.className = "ann bad";
      const jump = link("", `${url}#ply-${moment.ply}`, "review-link");
      jump.append(no, moment.playedSan, ann);
      jump.setAttribute("aria-label", `Review move ${moment.moveNumber}, ${moment.playedSan} vs ${game.opponent || "unknown opponent"}`);
      cell.replaceChildren(jump);
      cell.classList.remove("clean");
    } else {
      cell.replaceChildren(`${formatCount(game.momentCount)} ${game.momentCount === 1 ? "moment" : "moments"}`);
    }
  };
  fill(moments ? moments[0] ?? null : undefined);
  return { cell, fill };
}

function gameRow(game: GameRecord, offset: number, selected: boolean, moments: MomentRecord[] | undefined) {
  const date = el("time", gameDate(game).replace(/,? \d{4}$/, ""));
  date.dateTime = new Date(game.playedAt * 1000).toISOString();
  date.title = gameDate(game);
  date.className = "game-row-date";
  const side = el("i");
  side.className = `side ${game.color === "black" ? "b" : "w"}`;
  side.setAttribute("aria-label", game.color === "black" ? "You had Black" : "You had White");
  const name = el("strong", game.opponent || "unknown opponent");
  const rating = el("span", game.opponentRating > 0 ? ` ${formatCount(game.opponentRating)}` : "");
  rating.className = "rating";
  const match = el("span", side, el("span", el("span", "vs "), name, rating));
  match.className = "game-row-opponent";
  match.title = name.textContent! + rating.textContent!;
  const opening = el("span", game.opening && !/^unknown(?: opening)?$/i.test(game.opening) ? game.opening : "—");
  opening.className = "game-row-opening";
  opening.title = opening.textContent!;
  const description = el("span", el("strong", resultLabel[game.result]));
  description.className = "game-row-result";
  const url = reportUrl(game.gameId, offset);
  const { cell, fill } = turnCell(game, url, moments);
  const row = link("", url, "game-row");
  row.id = `game-${game.gameId}`;
  row.dataset.result = game.result;
  if (reviewReady(game.reviewPhase) && game.momentCount > 0) row.dataset.moments = String(game.momentCount);
  row.append(date, match, opening, description);
  const item = el("li", row, cell);
  item.addEventListener("click", event => {
    if (event.target instanceof Element && event.target.closest("a") && !event.metaKey && !event.ctrlKey && !event.shiftKey) {
      history.replaceState(history.state, "", historyUrl(offset, game.gameId));
    }
  });
  if (selected) item.className = "selected";
  return { item, fill };
}

export async function openGames(mount: HTMLElement, credentials: Credentials, initial?: ImportProgress) {
  const banner = el("div", message("Checking import progress…"));
  banner.className = "games-banner";
  const learning = el("div");
  learning.className = "games-learning";
  const patternSlot = el("div");
  patternSlot.className = "games-patterns-slot";
  const form = el("p");
  form.className = "form-strip";
  const historyHead = el("div", el("h2", "Recent games"), form);
  historyHead.className = "history-head ledger-head";
  const list = el("section", historyHead);
  list.className = "game-history ledger";
  list.id = "recent-games";
  list.tabIndex = -1;
  list.setAttribute("aria-label", "Recent games");
  const entries = el("div", message("Loading games…"));
  list.append(entries);
  const lower = el("div", patternSlot, list);
  lower.className = "games-lower";
  mount.replaceChildren(banner, learning, lower);
  const lede = document.createElement("p");
  lede.className = "page-lede";
  document.querySelector(".page-heading")?.append(lede);

  let offset = historyOffset();
  const turns = new Map<string, MomentRecord[]>();
  let latest: string | undefined;
  let current = initial;
  let version = 0;
  let shouldPoll = false;
  const refresh = () => button("Check again", () => { void update(); });
  const startImport = button("Import games", () => {
    startImport.disabled = true;
    void update(false, true);
  });

  /** Fill "Where it turned" a few games at a time; each review is fetched once. */
  async function fillTurns(rows: Array<{ game: GameRecord; fill: (moment: MomentRecord | null | undefined) => void }>, attempt: number) {
    const queue = rows.filter(({ game }) => reviewReady(game.reviewPhase) && game.momentCount > 0 && !turns.has(game.gameId));
    const worker = async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        try {
          const review = await ownerJson<GameReview>(credentials, `review?${new URLSearchParams({ gameId: next.game.gameId })}`);
          const moments = review.moments.toSorted((a, b) => b.drop - a.drop);
          turns.set(next.game.gameId, moments);
          if (attempt === version) next.fill(moments[0] ?? null);
        } catch { /* The count stays in place of the move. */ }
      }
    };
    await Promise.all([worker(), worker(), worker()]);
  }

  async function update(jump = false, start = false) {
    const attempt = ++version;
    let progressLoaded = false;
    try {
      const progress = start ? await ownerJson<ImportProgress>(credentials, "import", "POST")
        : current ?? await ownerJson<ImportProgress>(credentials, "import-progress");
      current = undefined;
      if (attempt !== version) return;
      progressLoaded = true;
      shouldPoll = active(progress);
      const section = summary(progress);
      if (progress.discoveryStatus === "not_started") section.append(startImport);
      if (progress.discoveryStatus === "index_error" || progress.discoveryStatus === "empty") section.append(refresh());
      banner.replaceChildren(section);
      if (offset && offset >= progress.gamesFound) {
        offset = 0;
        history.replaceState(history.state, "", historyUrl(offset));
      }
      const [overview, page] = await Promise.all([
        ownerJson<PlayerProgress>(credentials, "progress?games=10&weeks=1"),
        ownerJson<{ games: GameRecord[] }>(credentials, `games?limit=${pageSize + 1}&offset=${offset}`),
      ]);
      if (attempt !== version) return;
      const games = page.games.slice(0, pageSize);
      if (games.length && !lede.childElementCount) {
        lede.append(link("Browse recent games ↓", "#recent-games", "review-link"));
      }
      const reviewed = offset === 0 ? games.find((game) => reviewReady(game.reviewPhase)) : undefined;
      if (reviewed && reviewed.gameId !== latest) {
        const review = await ownerJson<GameReview>(credentials, `review?${new URLSearchParams({ gameId: reviewed.gameId })}`);
        if (attempt !== version) return;
        turns.set(reviewed.gameId, review.moments.toSorted((a, b) => b.drop - a.drop));
        learning.replaceChildren(takeaway(review));
        latest = reviewed.gameId;
      }
      // Import polling refreshes both lists while the owner may be navigating them.
      const focused = lower.contains(document.activeElement) ? document.activeElement : null;
      const ranks = patterns(overview);
      addExamples(ranks, games, turns, offset);
      patternSlot.replaceChildren(ranks);
      const tally = { win: 0, loss: 0, draw: 0 };
      for (const game of games) tally[game.result] = (tally[game.result] ?? 0) + 1;
      form.replaceChildren(...(games.length ? [
        el("b", formatCount(tally.win)), " won · ", el("b", formatCount(tally.loss)), " lost",
        ...(tally.draw ? [" · ", el("b", formatCount(tally.draw)), " drawn"] : []), ` in ${formatCount(games.length)} ${games.length === 1 ? "game" : "games"}`,
      ] : []));
      form.setAttribute("aria-label", `Results on this page, newest first: ${tally.win} won, ${tally.loss} lost, ${tally.draw} drawn`);
      const header = el("li", ...["Date", "Opponent", "Opening", "Result", "Where it turned"].map((label) => el("span", label)));
      header.className = "game-rows-head";
      header.setAttribute("aria-hidden", "true");
      const built = games.map((game) => ({ game, ...gameRow(game, offset, game.gameId === latest, turns.get(game.gameId)) }));
      const rows = el("ul", header, ...built.map(({ item }) => item));
      rows.className = "game-rows";
      const movePage = (position: number) => {
        previous.disabled = next.disabled = true;
        offset = position;
        history.replaceState(history.state, "", historyUrl(offset));
        void update(true);
      };
      const previous = button("Previous", () => movePage(offset - pageSize));
      previous.disabled = offset === 0;
      const next = button("Next", () => movePage(offset + pageSize));
      next.disabled = page.games.length <= pageSize;
      const range = message(`${formatCount(offset + 1)}–${formatCount(offset + games.length)}`);
      const pagination = el("div", range, el("div", previous, next));
      pagination.className = "game-pagination";
      if (games.length) {
        entries.replaceChildren(rows);
        if (!previous.disabled || !next.disabled) entries.append(pagination);
      } else {
        entries.replaceChildren(message(progress.discoveryStatus === "empty"
          ? "No completed Chess.com games to show." : "Games will appear here as they’re imported."));
      }
      void fillTurns(built, attempt).then(() => {
        if (attempt === version) addExamples(ranks, games, turns, offset);
      });
      if (jump) {
        const target = built.find(({ game }) => location.hash === `#game-${encodeURIComponent(game.gameId)}`);
        const destination = target?.item.querySelector("a") ?? list;
        destination.focus({ preventScroll: true });
        destination.scrollIntoView({ block: target ? "center" : "start" });
      } else if (focused && !focused.isConnected) {
        const replacement = focused instanceof HTMLAnchorElement
          ? Array.from(lower.querySelectorAll("a")).find(a => a.href === focused.href && a.className === focused.className)
          : [previous, next].find(button => !button.disabled && button.textContent === focused.textContent);
        (replacement ?? list).focus({ preventScroll: true });
      }
    } catch (error) {
      if (attempt !== version) return;
      const block = el("div", message(errorText(error), "alert"), start && !progressLoaded ? startImport : refresh());
      block.className = "game-error";
      (progressLoaded ? entries : banner).replaceChildren(block);
    } finally {
      if (start) startImport.disabled = false;
      if (attempt === version && shouldPoll) {
        window.setTimeout(() => {
          if (attempt === version) void update();
        }, 2_500);
      }
    }
  }

  await update(location.hash === "#recent-games" || location.hash.startsWith("#game-"));
}
