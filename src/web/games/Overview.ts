import type { GameRecord } from "../../domain/types.ts";
import { motifLabel } from "../../domain/motifs.ts";
import type { PlayerProgress } from "../../progress/query.ts";
import { ownerJson, type Credentials, type GameReview, type ImportProgress } from "./api.ts";
import { formatCount, gameDate, insightLabel, reportUrl, resultLabel, reviewReady } from "./copy.ts";
import { button, el, errorText, link, message } from "./dom.ts";
import "./games.css";

const pageSize = 12;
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
  const stats = [
    ["Games found", formatCount(data.gamesFound)],
    ["Reviewed", formatCount(data.gamesReviewed)],
    ...(data.gamesFailed ? [["Review failures", formatCount(data.gamesFailed)]] : []),
  ];
  const counts = el("dl", ...stats.map(([label, value]) => el("div", el("dt", label!), el("dd", value!))));
  counts.className = "import-counts";
  const section = el("section", el("div", el("h2", titles[data.discoveryStatus]), el("p", `@${data.playerId}`)));
  section.className = "import-summary";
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

function themes(data: PlayerProgress) {
  const { lastGames } = data;
  const section = el("section", el("h2", "Common patterns"));
  section.className = "drill-card game-patterns";
  if (lastGames.gamesReviewed) {
    const sample = el("p", `Last ${formatCount(lastGames.gamesReviewed)} reviewed ${lastGames.gamesReviewed === 1 ? "game" : "games"}`);
    sample.className = "drill-meta";
    section.append(sample);
  }
  const leading = Object.entries(lastGames.byMotif).filter(([key, count]) => key !== "untagged" && count > 0)
    .sort(([a, aCount], [b, bCount]) => bCount - aCount || a.localeCompare(b)).slice(0, 5);
  if (!leading.length) {
    section.append(el("p", lastGames.gamesReviewed ? "No recurring motifs recorded in this window." : "Patterns appear after your first reviews."));
  } else {
    const rows = el("ol", ...leading.map(([motif, count]) => {
      const row = el("li", el("span", motifLabel(motif).replace(/^./, (letter) => letter.toUpperCase())), el("strong", formatCount(count)));
      row.style.setProperty("--frequency", `${100 * count / leading[0]![1]}%`);
      return row;
    }));
    rows.className = "pattern-ranks";
    section.append(rows, link("See training progress", "/progress", "review-link"));
  }
  return section;
}

function takeaway(review: GameReview) {
  const insight = review.insights?.[0];
  const example = review.moments[0];
  const detail = insight?.explanation ?? example?.evidence.explanation?.[0];
  const section = el("section", el("h2", "Latest reviewed game"));
  section.className = "drill-card latest-review";
  const date = el("p", `vs ${review.game.opponent || "unknown opponent"} · ${gameDate(review.game)}`);
  date.className = "drill-meta";
  section.append(date);
  if (detail) section.append(el("p", ...(insight ? [el("strong", insightLabel[insight.kind] ?? "Takeaway"), " · "] : []), detail));
  section.append(link("Read the game review", reportUrl(review.game.gameId), "review-link"));
  return section;
}

function gameRow(game: GameRecord) {
  const meta = el("span", [gameDate(game), game.color ? `Played ${game.color}` : "",
    game.myRating > 0 ? `${formatCount(game.myRating)} rating` : ""].filter(Boolean).join(" · "));
  meta.className = "drill-meta";
  const match = el("span", el("strong", `vs ${game.opponent || "unknown opponent"}`), meta);
  const state = reviewReady(game.reviewPhase) ? `${formatCount(game.momentCount)} ${game.momentCount === 1 ? "moment" : "moments"}`
    : game.reviewPhase === "failed" ? "Review failed" : "Review pending";
  const description = el("span", el("strong", resultLabel[game.result]), el("span", state));
  description.className = "game-row-result";
  const row = link("", reportUrl(game.gameId), "game-row");
  const opening = el("span", game.opening && !/^unknown(?: opening)?$/i.test(game.opening) ? game.opening : "—");
  opening.className = "game-row-opening";
  row.append(match, opening, description);
  return el("li", row);
}

export async function openGames(mount: HTMLElement, credentials: Credentials, initial?: ImportProgress) {
  const banner = el("div", message("Checking import progress…"));
  const learning = el("div");
  learning.className = "games-learning";
  const list = el("section", el("h2", "Game history"));
  list.className = "game-history";
  const entries = el("div", message("Loading games…"));
  list.append(entries);
  mount.replaceChildren(banner, learning, list);

  let offset = 0;
  let latest: string | undefined;
  let current = initial;
  let version = 0;
  let shouldPoll = false;
  const refresh = () => button("Check again", () => { void update(); });
  const startImport = button("Import games", () => {
    startImport.disabled = true;
    void update(false, true);
  });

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
      const [overview, history] = await Promise.all([
        ownerJson<PlayerProgress>(credentials, "progress?games=30&weeks=1"),
        ownerJson<{ games: GameRecord[] }>(credentials, `games?limit=${pageSize + 1}&offset=${offset}`),
      ]);
      if (attempt !== version) return;
      const games = history.games.slice(0, pageSize);
      const reviewed = offset === 0 ? games.find((game) => reviewReady(game.reviewPhase)) : undefined;
      if (reviewed && reviewed.gameId !== latest) {
        const review = await ownerJson<GameReview>(credentials, `review?${new URLSearchParams({ gameId: reviewed.gameId })}`);
        if (attempt !== version) return;
        learning.replaceChildren(takeaway(review), themes(overview));
        latest = reviewed.gameId;
      } else if (!latest) {
        learning.replaceChildren(themes(overview));
      } else {
        learning.lastElementChild?.replaceWith(themes(overview));
      }
      const rows = el("ul", ...games.map(gameRow));
      rows.className = "game-rows";
      const movePage = (position: number) => {
        offset = position;
        void update(true);
      };
      const previous = button("Previous", () => movePage(offset - pageSize));
      previous.disabled = offset === 0;
      const next = button("Next", () => movePage(offset + pageSize));
      next.disabled = history.games.length <= pageSize;
      const range = message(`${formatCount(offset + 1)}–${formatCount(offset + games.length)}`);
      const pagination = el("div", range, el("div", previous, next));
      pagination.className = "game-pagination";
      entries.replaceChildren(...(games.length ? [rows, pagination] : [message(progress.discoveryStatus === "empty"
        ? "No completed Chess.com games to show." : "Games will appear here as they’re imported.")]));
      if (jump) {
        list.tabIndex = -1;
        list.focus({ preventScroll: true });
        list.scrollIntoView({ block: "start" });
      }
    } catch (error) {
      if (attempt !== version) return;
      const block = el("div", message(errorText(error), "alert"), start && !progressLoaded ? startImport : refresh());
      block.className = "drill-card game-error";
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

  await update();
}
