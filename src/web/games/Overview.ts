import { ownerJson, switchPlayer, type Credentials, type ImportProgress } from "./api.ts";
import { formatCount } from "./copy.ts";
import { button, el, errorText, link, message, nameField } from "./dom.ts";
import { suggestTimeControl } from "../time-control.ts";
import { errorState } from "../ui/state.ts";
import "./games.css";

const reviewsPending = (progress: ImportProgress) =>
  progress.gamesReviewed + progress.gamesFailed < progress.gamesFound;
/** One game just played is not worth a banner: its row in the list says that it is being checked. */
const nearlyDone = (progress: ImportProgress) => progress.discoveryStatus === "complete" && progress.gamesReviewed > 0 &&
  progress.gamesFound - progress.gamesReviewed - progress.gamesFailed < 5;
const active = (progress: ImportProgress) => progress.discoveryStatus === "discovering" ||
  progress.discoveryStatus === "index_error" ||
  (progress.discoveryStatus === "complete" && reviewsPending(progress));

function eta(seconds: number) {
  const minutes = Math.ceil(seconds / 60);
  if (seconds < 60) return "Less than a minute left";
  if (minutes < 60) return `About ${minutes} min left`;
  return `About ${Math.ceil(minutes / 60)} hr left`;
}

/** Chess.com answers 404 or 410 for a name it doesn't know. Anything else is trouble on the way there. */
const unknownName = (data: ImportProgress) => data.discoveryStatus === "index_error" && /^(?:404|410)\b/.test(data.indexFailure?.message ?? "");

/** Games that are here already get checked whether Chess.com answers or not. */
const working = (data: ImportProgress): ImportProgress =>
  data.discoveryStatus === "index_error" && reviewsPending(data) ? { ...data, discoveryStatus: "complete" } : data;

/** Many players at once make even the first game slow. Then "a minute or two" would be a broken promise. */
const LATE = 120_000;

function summary(data: ImportProgress, late: boolean) {
  const reviewing = data.discoveryStatus === "complete" && reviewsPending(data);
  const unknown = unknownName(data);
  const titles = {
    not_started: "Bring in your games",
    discovering: "Getting your games from Chess.com",
    index_error: unknown ? "Chess.com doesn’t know this name" : "Chess.com isn’t answering",
    empty: "No games found",
    complete: reviewing ? "Checking your games"
      : data.gamesFailed && !data.gamesReviewed ? "We couldn’t check your games" : "Chess.com history",
  } satisfies Record<ImportProgress["discoveryStatus"], string>;
  const section = el("section", el("div", el("h2", titles[data.discoveryStatus]), el("p", `@${data.playerId}`)));
  section.className = "import-summary";
  if (data.gamesFailed) {
    const failed = el("p", `${formatCount(data.gamesFailed)} couldn’t be checked`);
    failed.className = "import-counts";
    section.append(failed);
  }
  if (!data.gamesReviewed) section.classList.add("first-import", "hero");
  if (data.discoveryStatus === "discovering" || reviewing) {
    const bar = el("progress");
    bar.setAttribute("aria-label", reviewing ? "Games checked" : "Looking for games");
    if (reviewing) {
      bar.max = data.gamesFound;
      bar.value = data.gamesReviewed;
    }
    section.append(bar);
    // How many are done stands above the list. Here: what the player can do now.
    if (!data.gamesReviewed) {
      section.append(el("p", reviewing ? late ? "This takes longer than usual. Your newest game still comes first." : "Your newest game comes first. It’s ready in a minute or two." : "This takes a few seconds."),
        el("p", "You can leave this page. We keep working."));
    } else {
      // The first few games say little about how long the rest takes.
      const note = el("p", "The first results are ready. The rest follows.", data.etaSeconds && data.gamesReviewed >= 5 ? ` · ${eta(data.etaSeconds)}` : "");
      note.className = "drill-meta";
      section.append(note);
    }
  } else if (data.discoveryStatus === "not_started") {
    section.append(el("p", "We look for the moves that cost you games, newest game first."));
  } else if (unknown) {
    section.append(el("p", "Check the spelling. It’s the name in your Chess.com profile, not your email address."));
  } else if (data.discoveryStatus === "index_error") {
    const retryAt = data.indexFailure?.retryAt;
    section.append(el("p", retryAt && retryAt > Date.now()
      ? `We’ll try again by ourselves at ${new Date(retryAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}.`
      : "We’ll keep trying."));
  } else if (data.discoveryStatus === "empty") {
    section.append(el("p", "This account has no finished games of normal chess yet. Play one on Chess.com, or start with a game against Nemesis."));
  } else if (data.gamesFailed && !data.gamesReviewed) {
    section.append(el("p", "Your games are still in your history. Check back later for results."));
  }
  return section;
}

/** Another try with the same token. The page stays signed in under a wrong name otherwise. */
function otherName(credentials: Credentials) {
  const input = el("input");
  Object.assign(input, { name: "player", required: true, pattern: "[a-zA-Z0-9._\\-]{1,64}", autocapitalize: "none", spellcheck: false });
  input.setAttribute("aria-label", "Chess.com username");
  input.title = "The name in your Chess.com profile, not your email address.";
  input.value = credentials.player;
  nameField(input);
  const go = el("button", "Import games");
  go.className = "button-primary";
  const form = el("form", input, go);
  form.className = "import-name";
  form.onsubmit = async event => {
    event.preventDefault();
    go.disabled = true;
    try { await switchPlayer({ ...credentials, player: input.value.trim().toLowerCase() }); }
    catch (error) { form.append(message(errorText(error), "alert")); go.disabled = false; }
  };
  return form;
}

/** Keep archive discovery and retry separate from the count of finished move grades. */
export function importStatus(banner: HTMLElement, credentials: Credentials, initial: ImportProgress | undefined, refresh: () => void) {
  let timer: number | undefined;
  const since = Date.now();
  async function update(action?: "import" | "poll") {
    clearTimeout(timer);
    try {
      if (action === "poll") await ownerJson(credentials, "poll", "POST");
      const data = working(action === "import" ? await ownerJson<ImportProgress>(credentials, "import", "POST")
        : initial ?? await ownerJson<ImportProgress>(credentials, "import-progress"));
      const first = !banner.childElementCount && !action;
      initial = undefined;
      if (data.mostPlayed) suggestTimeControl(credentials.player, data.mostPlayed);
      if (!banner.isConnected) return;
      const done = nearlyDone(data) && (reviewsPending(data) || !data.gamesFailed);
      if (done) banner.replaceChildren();
      else {
        const section = summary(data, Date.now() - since > LATE);
        const start = data.discoveryStatus === "not_started";
        if (unknownName(data)) {
          // Rebuilding the form would take away what is being typed.
          if (banner.querySelector(".import-name")) { timer = window.setTimeout(() => void update(), 5000); return; }
          section.append(otherName(credentials));
        } else if (start || !active(data) || data.discoveryStatus === "index_error") {
          const check = button(start ? "Import games" : "Check again", () => {
            check.disabled = true;
            void update(start ? "import" : "poll");
          });
          if (start) check.className = "button-primary";
          section.append(check);
        }
        // Without games there is one thing to do here. Asking again helps only after they have played.
        if (data.discoveryStatus === "empty") section.querySelector("button")?.before(link("Play Nemesis", "/rematch", "button-primary"));
        else if (!data.gamesReviewed && !start && !unknownName(data)) section.append(link("Solve a puzzle meanwhile", "/drills", "review-link"));
        if (!section.isEqualNode(banner.firstChild)) banner.replaceChildren(section);
      }
      if (!first) refresh();
      // Somebody new is watching this until the first game is there.
      if (active(data)) timer = window.setTimeout(() => void update(), data.gamesReviewed ? 5000 : 1500);
    } catch (error) {
      if (action) { banner.replaceChildren(errorState(error, () => void update(action))); return; }
      // The list below says that the server is away. Once is enough.
      banner.replaceChildren();
      if (banner.isConnected) timer = window.setTimeout(() => void update(), 10_000);
    }
  }
  void update();
}
