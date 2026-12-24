import { ownerJson, type Credentials, type ImportProgress } from "./api.ts";
import { formatCount } from "./copy.ts";
import { button, el, link, message } from "./dom.ts";
import { errorState } from "../ui/state.ts";
import "./games.css";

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
  const stats = [
    ["Games found", formatCount(data.gamesFound)],
    ...(data.gamesFailed ? [["Couldn’t check", formatCount(data.gamesFailed)]] : []),
  ];
  const counts = el("dl", ...stats.map(([label, value]) => el("div", el("dt", label!), el("dd", value!))));
  counts.className = "import-counts";
  const section = el("section", el("div", el("h2", titles[data.discoveryStatus]), el("p", `@${data.playerId}`)));
  section.className = "import-summary";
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

/** Keep archive discovery and retry separate from the count of finished move grades. */
export function importStatus(banner: HTMLElement, credentials: Credentials, initial: ImportProgress | undefined, refresh: () => void) {
  let timer: number | undefined;
  async function update(action?: "import" | "poll") {
    clearTimeout(timer);
    try {
      if (action === "poll") await ownerJson(credentials, "poll", "POST");
      const data = action === "import" ? await ownerJson<ImportProgress>(credentials, "import", "POST")
        : initial ?? await ownerJson<ImportProgress>(credentials, "import-progress");
      const first = !banner.childElementCount && !action;
      initial = undefined;
      if (!banner.isConnected) return;
      const done = data.discoveryStatus === "complete" && !reviewsPending(data) && !data.gamesFailed;
      if (done) banner.replaceChildren();
      else {
        const section = summary(data);
        const start = data.discoveryStatus === "not_started";
        if (start || !active(data) || data.discoveryStatus === "index_error") {
          const check = button(start ? "Import games" : "Check again", () => {
            check.disabled = true;
            void update(start ? "import" : "poll");
          });
          section.append(check);
        }
        if (!data.gamesReviewed && !start) section.append(link("Try a practice puzzle", "/drills?mode=lab&lesson=pin", "review-link"));
        if (!section.isEqualNode(banner.firstChild)) banner.replaceChildren(section);
      }
      if (!first) refresh();
      if (active(data)) timer = window.setTimeout(() => void update(), 5000);
    } catch (error) {
      banner.replaceChildren(errorState(error, () => void update(action)));
    }
  }
  void update();
}
