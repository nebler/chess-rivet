import type { GameRecord } from "../../domain/types.ts";
import type { PlayerProgress } from "../../progress/query.ts";
import { ownerJson, type Credentials, type GameReview, type ImportProgress } from "./api.ts";
import { formatCount, gameDate, historyOffset, historyUrl, insightLabel, pageSize, reportUrl, resultLabel, reviewReady, takeawayText } from "./copy.ts";
import { isTrainableMoment } from "../../puzzles/eligibility.ts";
import { namesBestMove, practiceLink, practiceNote, practiceQueue, showQueue } from "../practice.ts";
import { vocab, lessonLink, mistakeCount, mistakeTheme, mistakeLabel } from "../vocab.ts";
import { symbolFor, symbolNode } from "../symbols.ts";
import { annotatedMove, annotation, button, el, errorText, link, message, mistakeTag, moveNumberText, swing, winTrace } from "./dom.ts";
import { playedCaption } from "./Report.ts";
import { storyBoard } from "./replay.ts";
import { gameMoves, headline, readStory, revealsReply, swingNote } from "./story.ts";
import { loadingState, stateWords } from "../ui/state.ts";
import "./games.css";
import "./overview.css";

const reviewsPending = (progress: ImportProgress) =>
  progress.gamesReviewed + progress.gamesFailed < progress.gamesFound;
const active = (progress: ImportProgress) => progress.discoveryStatus === "discovering" ||
  progress.discoveryStatus === "index_error" ||
  (progress.discoveryStatus === "complete" && reviewsPending(progress));

function eta(seconds: number) {
  const minutes = Math.ceil(seconds / 60);
  if (seconds < 60) return "Less than a minute left";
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
    complete: reviewing ? "Checking games"
      : data.gamesFailed && !data.gamesReviewed ? "We couldn’t check your games" : "Chess.com history",
  } satisfies Record<ImportProgress["discoveryStatus"], string>;
  // A finished import with every game reviewed needs one number, not two equal ones.
  const done = data.discoveryStatus === "complete" && !reviewing && !data.gamesFailed && data.gamesReviewed === data.gamesFound;
  const stats = done ? [[data.gamesReviewed === 1 ? "game checked" : "games checked", formatCount(data.gamesReviewed)]] : [
    ["Games found", formatCount(data.gamesFound)],
    ["Checked", formatCount(data.gamesReviewed)],
    ...(data.gamesFailed ? [["Couldn’t check", formatCount(data.gamesFailed)]] : []),
  ];
  const counts = el("dl", ...stats.map(([label, value]) => el("div", el("dt", label!), el("dd", value!))));
  counts.className = "import-counts";
  const section = el("section", el("div", el("h2", titles[data.discoveryStatus]), el("p", `@${data.playerId}`)));
  section.className = "import-summary";
  if (done) section.dataset.status = "done";
  if (data.gamesFound) section.append(counts);
  if (!data.gamesReviewed) section.classList.add("first-import", "hero");
  if (data.discoveryStatus === "discovering" || reviewing) {
    const bar = el("progress");
    bar.setAttribute("aria-label", reviewing ? "Games checked" : "Discovering games");
    if (reviewing) {
      bar.max = data.gamesFound;
      bar.value = data.gamesReviewed;
    }
    const detail = reviewing ? "Checking each move for mistakes"
      : data.archivesFound === null ? "Looking up your Chess.com archives" : "Checking your archives for completed games";
    const note = el("p", reviewing && data.etaSeconds !== null && data.etaSeconds >= 0
      ? `${detail} · ${eta(data.etaSeconds)}` : `${detail}…`);
    note.className = "drill-meta";
    section.append(bar, note);
    if (!data.gamesReviewed) section.append(el("p", "Your first game will appear here automatically. You can leave this page while we work."));
  } else if (data.discoveryStatus === "not_started") {
    section.append(el("p", "Bring in your completed Chess.com games to see your mistakes and try a different move."));
  } else if (data.discoveryStatus === "index_error") {
    const retryAt = data.indexFailure?.retryAt;
    section.append(message(data.indexFailure?.message ?? "The archive lookup failed.", "alert"),
      el("p", retryAt && retryAt > Date.now()
        ? `Next retry at ${new Date(retryAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}.`
        : "The server will retry automatically."));
  } else if (data.discoveryStatus === "empty") {
    section.append(el("p", "Finish a game on Chess.com, then check back once it appears in your public history."));
  } else if (data.gamesFailed && !data.gamesReviewed) {
    section.append(el("p", "Your games are still in your history. Check back later for results."));
  }
  return section;
}

/** "What keeps happening": one row per pattern, exact counts for all reviews and the recent window. */
function patterns(data: PlayerProgress) {
  const { totals, lastGames } = data;
  const head = el("div", el("h2", "What keeps happening"));
  head.className = "ledger-head";
  const section = el("section", head);
  section.className = "ledger game-patterns";
  const leading = Object.entries(totals.byMotif).filter(([key, count]) => key !== "untagged" && (count ?? 0) > 0)
    .sort(([a, aCount], [b, bCount]) => (bCount ?? 0) - (aCount ?? 0) || a.localeCompare(b)).slice(0, 5) as Array<[string, number]>;
  if (!leading.length) {
    const empty = el("p", totals.gamesReviewed ? "No patterns recorded yet." : "Patterns appear once we’ve checked your games.");
    empty.className = "lede";
    section.append(empty);
    return section;
  }
  const recentGames = lastGames.gamesReviewed === 1 ? "game" : `${formatCount(lastGames.gamesReviewed)} games`;
  const lede = el("p", `Across ${formatCount(totals.gamesReviewed)} ${totals.gamesReviewed === 1 ? "game" : "games"}.`);
  lede.className = "lede";
  const rows = el("ol", ...leading.map(([motif, count], index) => {
    const recent = Math.min(count, lastGames.byMotif[motif as keyof typeof lastGames.byMotif] ?? 0);
    const name = el("span", mistakeTheme(motif));
    name.className = "name";
    const total = el("strong", formatCount(count), el("small", " total"));
    total.className = "count";
    total.setAttribute("aria-label", count === 1 ? "Once" : `${formatCount(count)} times`);
    const recentLine = el("span", ...(recent ? [el("b", formatCount(recent)), ` in your last ${recentGames}`]
      : [`None in your last ${recentGames}`]));
    recentLine.className = "recent-line";
    const row = el("li", symbolNode(symbolFor(motif)), name, total, recentLine);
    row.dataset.motif = motif;
    if (index === 0) row.className = "lead";
    return row;
  }));
  rows.className = "pattern-ranks";
  section.append(lede, rows, link("See progress", "/progress", "review-link"));
  return section;
}

function rankedTurns(review: GameReview) {
  // The sheet ranks a game's lessons once; the list, the hero and Analysis lead with the same one.
  const order = review.summary?.lessons ?? [];
  const rank = (ply: number) => { const at = order.indexOf(ply); return at < 0 ? order.length : at; };
  const points = review.moments.filter(moment => !review.summary || review.summary.turningPoints.includes(moment.ply));
  const moments = points.toSorted((a, b) => rank(a.ply) - rank(b.ply) || b.drop - a.drop).map(moment => ({
    ...moment, mark: annotation(moment, review.summary), label: mistakeLabel(moment.kind, moment.ply, review.summary),
  }));
  return { moments, mistakes: review.summary?.mistakes ?? moments.length };
}

type Turns = ReturnType<typeof rankedTurns>;

/** Reuse the reviews behind the game list, including secondary turning points. */
function addExamples(section: HTMLElement, games: GameRecord[], turns: Map<string, Turns>, offset: number) {
  for (const row of section.querySelectorAll<HTMLElement>("[data-motif]")) {
    const motif = row.dataset.motif!;
    for (const game of games) {
      const example = turns.get(game.gameId)?.moments.find(moment => moment.motif?.some(tag => tag === motif));
      if (!example) continue;
      const existing = row.querySelector("a");
      const url = `${reportUrl(game.gameId, offset)}#ply-${example.ply}`;
      if (existing?.getAttribute("href") === url || existing === document.activeElement) break;
      const text = `See mistake · Move ${example.moveNumber}${game.opponent ? ` vs ${game.opponent}` : ""}`;
      const review = link(text, url, "pattern-example");
      review.setAttribute("aria-label", `${text} · ${mistakeTheme(motif)}`);
      if (existing) existing.replaceWith(review);
      else row.append(review);
      break;
    }
  }
}

/** The turning point of the latest reviewed game, set on the hero panel. */
function takeaway(review: GameReview, earlier: boolean) {
  const { game } = review;
  const positions = (review.practiceMoments ?? review.moments).filter(moment =>
    !review.summary || review.summary.moves.some(move => move.ply === moment.ply));
  // The same move as /timeline, /review and /analysis: the primary lesson, else the biggest mistake.
  const leadPly = review.summary?.primary ?? review.summary?.biggest;
  const first = review.insights?.[0];
  const example = (leadPly != null ? positions.find(moment => moment.ply === leadPly) : undefined)
    ?? (first?.ply !== undefined ? positions.find((moment) => moment.ply === first.ply) : undefined)
    ?? [...positions].sort((a, b) => b.drop - a.drop)[0];
  // The sentence has to be about the move on the board, not about another move of the game.
  const insight = example ? review.insights?.find(item => item.ply === example.ply) : first;
  const explanation = insight ? takeawayText(insight.explanation) : example?.evidence.explanation?.[0];
  const detail = explanation && !positions.some(m => isTrainableMoment(m) && namesBestMove(explanation, m.bestSan))
    ? explanation : undefined;
  let lead: HTMLElement | undefined;
  // A practice position's explanation that names the reply waits for "Show threat".
  let withheld = false;
  const section = el("article");
  section.className = "latest-review hero";
  let readable = false;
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
  const context = el("p", [earlier ? "Recent mistake" : "Latest game", gameDate(game),
    game.color === "black" ? "Black" : "White", resultLabel[game.result].toLowerCase()].join(" · "), separator, rival);
  context.className = "context latest-context";
  copy.append(context);
  if (example) {
    copy.append(annotatedMove(example.moveNumber, game.color, example.playedSan, annotation(example, review.summary)));
    const moves = gameMoves(game.pgn);
    const story = readStory(example, game.color, moves);
    readable = !!story;
    // A line naming another practice position's reply stays hidden: this reveal doesn't answer that one.
    const leaksOther = !!detail && review.moments.some((moment) => {
      const other = moment === example ? null : readStory(moment, game.color, moves);
      return other !== null && revealsReply(other, detail);
    });
    const statement = el("h2", story ? headline(story) : playedCaption(example) ?? `You played ${example.playedSan}.`);
    statement.className = "statement";
    statement.setAttribute("aria-live", "polite");
    board = storyBoard(story, game.color, { onReveal: (shown) => {
      statement.textContent = headline(shown);
      if (lead && !leaksOther) lead.hidden = false;
    } });
    // Free text about a practice position waits for the reveal.
    if (detail && (story?.guarded || leaksOther)) withheld = true;
    copy.append(statement);
    copy.append(mistakeTag(example, review.summary));
    const points = review.moments.map((moment) => ({ ply: moment.ply, before: moment.beforeWin, after: moment.afterWin }));
    copy.append(swing(example.beforeWin, example.afterWin, points.length > 1 ? winTrace(points, example.ply) : undefined, swingNote(story)));
  } else {
    const statement = el("h2", review.summary?.mistakes === 0 || !insight ? mistakeCount(0) : insightLabel[insight.kind] ?? "Takeaway");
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
  const reviewUrl = reportUrl(game.gameId);
  const practice = example && readable && isTrainableMoment(example);
  if (practice) actions.append(practiceLink(example.momentId));
  const analyze = example && game.result === "loss" ? link(lessonLink(example.moveNumber), `/analysis?${new URLSearchParams({
    view: "moment", game: game.gameId, ply: String(example.ply), hash: game.pgnHash })}`, "review-link latest-analyze") : undefined;
  if (analyze && !practice) analyze.classList.add("button-primary");
  if (analyze) actions.append(analyze);
  actions.append(link("See mistakes", reviewUrl, analyze || practice ? "review-link" : "button-primary review-link"));
  // Coach is always in the menu; here it only fills in when the game offers nothing more specific.
  if (actions.childElementCount < 2) actions.append(link("Open Coach", "/drills?mode=coach", "review-link"));
  copy.append(actions);
  if (example && !practice) copy.append(practiceNote(readable ? example : null));
  if (board) {
    board.classList.add("latest-board");
    section.append(board);
  } else {
    section.classList.add("no-board");
  }
  section.append(copy);
  return section;
}

/** Show the lead turning point from the game sheet. */
function turnCell(game: GameRecord, url: string, moments: Turns | undefined) {
  const cell = el("span");
  cell.className = "game-row-turn";
  const fill = (result?: Turns) => {
    const moment = result?.moments[0];
    if (!reviewReady(game.reviewPhase)) {
      cell.replaceChildren(game.reviewPhase === "failed" ? "Couldn’t check" : "Waiting to check");
      cell.classList.add("clean");
    } else if (result && !moment) {
      cell.replaceChildren(mistakeCount(result.mistakes));
      cell.classList.add("clean");
    } else if (moment) {
      const no = el("span", moveNumberText(moment.moveNumber, game.color));
      no.className = "no";
      const ann = el("span", moment.mark);
      ann.className = "ann bad";
      const jump = link("", `${url}#ply-${moment.ply}`, "review-link");
      jump.append(no, moment.playedSan, ann);
      jump.setAttribute("aria-label", `${moment.label} · Move ${moment.moveNumber}, ${moment.playedSan} vs ${game.opponent || "unknown opponent"}`);
      cell.replaceChildren(jump);
      cell.classList.remove("clean");
    } else {
      cell.replaceChildren("…");
    }
  };
  fill(moments);
  return { cell, fill };
}

function gameRow(game: GameRecord, offset: number, selected: boolean, moments: Turns | undefined) {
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
  const review = link("Open game review", `/review?${new URLSearchParams({ game: game.gameId })}`, "review-link text-sm");
  review.setAttribute("aria-label", `Open game review vs ${game.opponent || "unknown opponent"}`);
  const actions = el("span", cell, review);
  actions.className = "flex flex-col items-end [&_a]:min-h-8";
  const item = el("li", row, actions);
  item.addEventListener("click", event => {
    if (event.target instanceof Element && event.target.closest("a") && !event.metaKey && !event.ctrlKey && !event.shiftKey) {
      history.replaceState(history.state, "", historyUrl(offset, game.gameId));
    }
  });
  if (selected) item.className = "selected";
  return { item, fill };
}

export async function openGames(mount: HTMLElement, credentials: Credentials, initial?: ImportProgress) {
  const banner = el("div", loadingState());
  banner.className = "games-banner";
  const status = el("div");
  status.className = "sr";
  status.setAttribute("role", "status");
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
  const entries = el("div", loadingState());
  list.append(entries);
  const lower = el("div", patternSlot, list);
  lower.className = "games-lower";
  lower.hidden = true;
  const queue = practiceQueue();
  mount.replaceChildren(status, banner, queue, learning, lower);
  const lede = document.createElement("p");
  lede.className = "page-lede";
  document.querySelector(".page-heading")?.append(lede);

  let offset = historyOffset();
  const turns = new Map<string, Turns>();
  let latest: string | undefined;
  // A new review arriving mid-replay must not replace the board under the player.
  let replayStarted = false;
  learning.addEventListener("click", event => {
    if (event.target instanceof Element && event.target.closest(".story button")) replayStarted = true;
  });
  const preserveBoard = () => replayStarted || (!!latest && learning.contains(document.activeElement));
  let current = initial;
  let version = 0;
  let shouldPoll = false;
  const refresh = (checkArchives = false, label = "Check again") => {
    const check = button(label, () => {
      check.disabled = true;
      check.textContent = "Checking…";
      void update(false, checkArchives ? "poll" : undefined);
    });
    return check;
  };
  const startImport = button("Import games", () => {
    startImport.disabled = true;
    void update(false, "import");
  });

  startImport.className = "button-primary";

  /** Fill the turning points a few games at a time; each review is fetched once. */
  async function fillTurns(rows: Array<{ game: GameRecord; fill: (result: Turns) => void }>, attempt: number) {
    const queue = rows.filter(({ game }) => reviewReady(game.reviewPhase) && !turns.has(game.gameId));
    const worker = async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        try {
          const review = await ownerJson<GameReview>(credentials, `review?${new URLSearchParams({ gameId: next.game.gameId })}`);
          const moments = rankedTurns(review);
          turns.set(next.game.gameId, moments);
          if (attempt === version) next.fill(moments);
        } catch { /* No verified move or count to show. */ }
      }
    };
    await Promise.all([worker(), worker(), worker()]);
  }

  async function update(jump = false, action?: "import" | "poll") {
    const attempt = ++version;
    let progressLoaded = false;
    try {
      // Reading the stored snapshot alone won't discover a newly finished game.
      if (action === "poll") await ownerJson(credentials, "poll", "POST");
      const progress = action === "import" ? await ownerJson<ImportProgress>(credentials, "import", "POST")
        : current ?? await ownerJson<ImportProgress>(credentials, "import-progress");
      current = undefined;
      if (attempt !== version) return;
      progressLoaded = true;
      shouldPoll = active(progress);
      const section = summary(progress);
      if (progress.discoveryStatus === "not_started") section.append(startImport);
      if (!progress.gamesReviewed && progress.discoveryStatus !== "not_started") {
        section.append(link("Try a practice puzzle", "/drills?mode=lab&lesson=pin", "button-primary"));
      }
      if (progress.discoveryStatus === "index_error" || progress.discoveryStatus === "empty" ||
          (progress.gamesFailed && !shouldPoll)) section.append(refresh(progress.discoveryStatus === "empty"));
      const focusedControl = banner.contains(document.activeElement) ? document.activeElement : null;
      // Leave focused controls and live alerts alone between identical polling snapshots.
      if (!section.isEqualNode(banner.firstElementChild)) {
        banner.replaceChildren(section);
        if (focusedControl) {
          const replacement = focusedControl instanceof HTMLAnchorElement ? section.querySelector("a") : section.querySelector("button");
          (replacement ?? mount).focus({ preventScroll: true });
        }
      }
      const announcement = section.querySelector("h2")!.textContent + (progress.gamesReviewed ? `. ${formatCount(progress.gamesReviewed)} checked.` : "");
      if (announcement !== status.textContent) status.textContent = announcement;
      if (offset && offset >= progress.gamesFound) {
        offset = 0;
        history.replaceState(history.state, "", historyUrl(offset));
      }
      const [overview, page] = await Promise.all([
        ownerJson<PlayerProgress>(credentials, "progress?games=10&weeks=1").catch(() => null),
        ownerJson<{ games: GameRecord[] }>(credentials, `games?limit=${pageSize + 1}&offset=${offset}`),
      ]);
      if (attempt !== version) return;
      const games = page.games.slice(0, pageSize);
      if (progress.gamesReviewed) void showQueue(queue, credentials, overview);
      lower.hidden = !games.length;
      if (games.length && !lede.childElementCount) {
        lede.append(link("Recent games ↓", "#recent-games", "review-link"));
      }
      const ready = games.filter((game) => reviewReady(game.reviewPhase));
      const reviewed = offset === 0 ? ready.find(game => game.momentCount > 0) ?? ready[0] : undefined;
      if (reviewed && reviewed.gameId !== latest && !preserveBoard()) {
        try {
          const review = await ownerJson<GameReview>(credentials, `review?${new URLSearchParams({ gameId: reviewed.gameId })}`);
          if (attempt !== version) return;
          if (!preserveBoard()) {
            turns.set(reviewed.gameId, rankedTurns(review));
            learning.replaceChildren(takeaway(review, reviewed !== ready[0]));
            latest = reviewed.gameId;
          }
        } catch (error) {
          if (attempt !== version) return;
          if (!latest) learning.replaceChildren(message(`Couldn’t load the latest game. ${errorText(error)}`, "alert"), refresh(false, stateWords.tryAgain));
        }
      }
      // Import polling refreshes both lists while the owner may be navigating them.
      const focused = lower.contains(document.activeElement) ? document.activeElement : null;
      const ranks = overview ? patterns(overview) : el("section", message("Couldn’t load patterns.", "alert"), refresh(false, stateWords.tryAgain));
      patternSlot.hidden = !!overview && !overview.totals.gamesReviewed;
      lower.classList.toggle("history-only", patternSlot.hidden);
      addExamples(ranks, games, turns, offset);
      patternSlot.replaceChildren(ranks);
      const tally = { win: 0, loss: 0, draw: 0 };
      for (const game of games) tally[game.result] = (tally[game.result] ?? 0) + 1;
      form.replaceChildren(...(games.length ? [
        el("b", formatCount(tally.win)), " won · ", el("b", formatCount(tally.loss)), " lost",
        ...(tally.draw ? [" · ", el("b", formatCount(tally.draw)), " drawn"] : []), ` in ${formatCount(games.length)} ${games.length === 1 ? "game" : "games"}`,
      ] : []));
      form.setAttribute("aria-label", `Results on this page, newest first: ${tally.win} won, ${tally.loss} lost, ${tally.draw} drawn`);
      const header = el("li", ...["Date", "Opponent", "Opening", "Result", vocab.turningPoint].map((label) => el("span", label)));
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
      const block = el("div", message(errorText(error), "alert"), action === "import" && !progressLoaded ? startImport : refresh(action === "poll" && !progressLoaded, stateWords.tryAgain));
      block.className = "game-error ui-state";
      block.dataset.state = "error";
      if (progressLoaded) lower.hidden = false;
      (progressLoaded ? entries : banner).replaceChildren(block);
    } finally {
      if (action === "import") startImport.disabled = false;
      if (attempt === version && shouldPoll) {
        window.setTimeout(() => {
          if (attempt === version) void update();
        }, 2_500);
      }
    }
  }

  window.addEventListener("pageshow", event => {
    if (event.persisted) void update();
  });
  await update(location.hash === "#recent-games" || location.hash.startsWith("#game-"));
}
