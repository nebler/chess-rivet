import { vocab } from "./vocab.ts";
import "./welcome.css";
import { forgetAnalysisPractice } from "./analysisPractice.ts";
import { boardTools } from "./boardTools.ts";
import { moveSeconds } from "../puzzles/blitz-clock.ts";
import { openGames } from "./games/Overview.ts";
import { openGameReport } from "./games/Report.ts";
import { ownerJson, type Credentials, type ImportProgress } from "./games/api.ts";
import { errorText } from "./games/dom.ts";
import { rematchApp } from "./rematch/App.ts";
import { openBlitz } from "./puzzles/Blitz.ts";
import { practiceHeader } from "./practice.ts";
import { puzzlesApp, reviewKey } from "./puzzles/App.ts";
import { openStudy, recentStudies } from "./rematch/studies.ts";
import { openNemesis, type ProfilePreview } from "./nemesis.ts";
import { mountThemeSwitch } from "./theme.ts";
import { segmentedLinks } from "./ui/segmented.ts";
import { errorState, loadingState } from "./ui/state.ts";
import { BrowserHost } from "@effect/ui/html";
import { Effect, Layer, SubscriptionRef } from "effect";

const sessionKey = "chess-rivet:owner";

mountThemeSwitch(document.querySelector<HTMLFieldSetElement>("#theme-switch")!);

const login = document.querySelector<HTMLFormElement>("#login")!;
const mount = document.querySelector<HTMLElement>("#app")!;
const routes = {
  "/games": { title: vocab.games, action: "Import games" },
  "/drills": { title: vocab.practice, action: "Open practice" },
  "/rematch": { title: vocab.nemesis, action: "Open nemesis" },
  "/progress": { title: vocab.progress, action: "Open progress" },
  "/nemesis": { title: "Nemesis profile", action: "Open nemesis" },
  "/timeline": { title: vocab.mistakes, action: "See mistakes" },
  "/review": { title: vocab.review, action: "Open review" },
  "/analysis": { title: vocab.lessons, action: "Open lessons" },
};
const pathname = location.pathname.replace(/\/+$/, "");
const path = (Object.hasOwn(routes, pathname) ? pathname : "/games") as keyof typeof routes;
const mode = path === "/drills" ? new URLSearchParams(location.search).get("mode") : null;
const blitz = mode === "blitz";
const lab = mode === "lab";
const route = mode === "coach" ? { title: vocab.coach, action: "Open coach" } : blitz ? { title: `${vocab.practice} · Blitz`, action: "Open Blitz" }
  : lab ? { title: "Lab", action: "Open Lab" } : routes[path];
const nav = mode === "coach" ? "/drills?mode=coach" : path === "/timeline" ? "/games" : path === "/nemesis" ? "/rematch" : path;
document.querySelector(`.app-nav a[href="${nav}"]`)?.setAttribute("aria-current", "page");
document.title = `${route.title} · Chess Sense`;
document.querySelector("h1")!.textContent = path === "/games" ? "Bring your games" : route.title;
const submit = login.querySelector("button")!;
const loginError = document.querySelector<HTMLElement>("#login-error")!;
const playerInput = login.querySelector<HTMLInputElement>("[name=player]")!;
const tokenInput = login.querySelector<HTMLInputElement>("[name=token]")!;
submit.textContent = route.action;
document.querySelector<HTMLElement>("#login-intro")!.hidden = path !== "/games";
const switchAccount = document.querySelector<HTMLButtonElement>("#switch-account")!;
/** Set by "Change account" so the local machine's automatic sign-in doesn't log straight back in. */
const signedOutKey = "chess-rivet:signed-out";
switchAccount.addEventListener("click", () => {
  forgetAnalysisPractice();
  try {
    sessionStorage.removeItem(sessionKey);
    sessionStorage.removeItem(reviewKey);
    sessionStorage.setItem(signedOutKey, "1");
  } catch { /* Storage blocked: the form below still shows. */ }
  location.reload();
});
window.addEventListener("pageshow", (event) => {
  if (event.persisted) location.reload();
});

/** Nemesis: the practice game first, then what the nemesis has learned about you, on one page. */
function openRematch(credentials: Credentials) {
  const preview = Effect.runSync(SubscriptionRef.make<ProfilePreview>({ weakness: "", symbol: "mistake" }));
  const query = new URLSearchParams(location.search);
  const study = query.get("study");
  if (study) {
    document.querySelector("h1")!.textContent = "Take my turn";
    void openStudy(credentials, mount, study, Number(query.get("line")), (game, matchId, update) => {
      Layer.launch(BrowserHost.mount(rematchApp(credentials, preview, { matchId, update }), {}, game)).pipe(Effect.runFork);
    }).catch(error => {
      mount.replaceChildren(errorState(error), recentStudies(credentials));
    });
    return;
  }
  const game = document.createElement("div");
  const profile = document.createElement("section");
  profile.className = "nemesis-profile";
  profile.id = "profile";
  profile.setAttribute("aria-label", "Nemesis profile");
  // A plan that fails to load says so here, above the game it belongs to; the game still works.
  const notice = document.createElement("div");
  mount.replaceChildren(notice, game, recentStudies(credentials), profile);
  Layer.launch(BrowserHost.mount(rematchApp(credentials, preview), {}, game)).pipe(Effect.runFork);
  openNemesis(credentials, profile, value => Effect.runFork(SubscriptionRef.set(preview, { ...value, ready: true })), notice);
}

// Keep navigation in the same place across boards, reports and sign-in.
function mountSiteMenu() {
  if (!("popover" in HTMLElement.prototype)) return;
  const header = document.querySelector<HTMLElement>(".band-inner")!;
  const nav = header.querySelector<HTMLElement>(".app-nav")!;
  const settings = header.querySelector<HTMLElement>(".band-end")!;
  const menu = document.createElement("div");
  menu.id = "site-menu";
  menu.popover = "auto";
  const toggle = document.createElement("button");
  toggle.className = "site-menu-toggle";
  toggle.type = "button";
  toggle.textContent = "Menu";
  toggle.popoverTargetElement = menu;
  const phone = matchMedia("(max-width: 760px)");
  const layout = () => {
    const hadFocus = nav.contains(document.activeElement) || settings.contains(document.activeElement);
    if (phone.matches) {
      menu.append(nav, settings);
      header.append(toggle, menu);
      if (hadFocus) toggle.focus({ preventScroll: true });
    } else {
      const restore = hadFocus || document.activeElement === toggle;
      header.append(nav, settings);
      toggle.remove();
      menu.remove();
      if (restore) nav.querySelector<HTMLElement>("[aria-current]")?.focus({ preventScroll: true });
    }
  };
  layout();
  phone.addEventListener("change", layout);
}

mountSiteMenu();

function openApp(credentials: Credentials, initial?: ImportProgress) {
  login.hidden = true;
  document.querySelector("h1")!.textContent = route.title;
  switchAccount.hidden = false;
  try { sessionStorage.removeItem(signedOutKey); } catch { /* ignore */ }
  if (mode === "coach") {
    mount.replaceChildren(loadingState({ board: true }));
    void import("./coach/App.ts").then(({openCoach}) => openCoach(mount,credentials))
      .catch(error => { mount.replaceChildren(errorState(error)); });
  }
  else if (path === "/games") void openGames(mount, credentials, initial);
  else if (path === "/rematch") openRematch(credentials);
  else if (path === "/progress" || path === "/analysis" || path === "/review") {
    const section = route.title.toLowerCase();
    mount.replaceChildren(loadingState({ board: path !== "/progress" }));
    const load = path === "/progress"
      ? import("./progress/App.ts").then(({ openProgress }) => openProgress(mount, credentials))
      : path === "/review"
      ? import("./review/index.ts").then(({ openReview }) => openReview(mount, credentials))
      : import("./analysis/App.ts").then(({ openAnalysis }) => openAnalysis(mount, credentials));
    void load.catch(error => { mount.replaceChildren(errorState(error)); });
  }
  else if (path === "/timeline") void openGameReport(mount, credentials);
  else if (path === "/nemesis") void openNemesis(credentials, mount);
  else {
    const icons = {
      daily: '<svg aria-hidden="true" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><rect x="2" y="4" width="16" height="14" rx="2"/><path d="M6 2v4m8-4v4M2 9h16M6 13l2 2 4-4"/></svg>',
      blitz: '<svg aria-hidden="true" viewBox="0 0 20 20" fill="currentColor"><path d="M12 0 3 11h6L8 20l9-12h-6z"/></svg>',
      lab: '<svg aria-hidden="true" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><path d="M6 2h8M8 2v6L3 16q-1 2 2 2h10q3 0 2-2l-5-8V2M6 12h8"/></svg>',
    };
    const modes = segmentedLinks("Practice mode", [
      { label: "Daily", href: "/drills", current: !blitz && !lab, icon: icons.daily },
      { label: `Blitz · ${moveSeconds(credentials.player)}s`, href: "/drills?mode=blitz", current: blitz, icon: icons.blitz },
      { label: "Lab", href: "/drills?mode=lab", current: lab, icon: icons.lab },
    ]);
    modes.classList.add("puzzle-modes");
    document.querySelector(".page-heading")!.append(modes);
    if (lab) {
      mount.replaceChildren(loadingState({ board: true }));
      void import("./lab/index.ts").then(({ openLab }) =>
        openLab(mount, credentials, new URLSearchParams(location.search).get("lesson"))
      ).catch(error => { mount.replaceChildren(errorState(error)); });
      return;
    }
    if (blitz) void openBlitz(mount, credentials);
    else Layer.launch(BrowserHost.mount(puzzlesApp(credentials, practiceHeader(credentials)), {}, mount)).pipe(Effect.runFork);
  }
  // Coach draws its own lessons and hides these tools, so they are never added there (no empty row to collapse).
  if ((path === "/drills" && mode !== "coach") || path === "/rematch" || path === "/analysis") {
    const heading = document.querySelector(".page-heading")!;
    heading.append(boardTools());
    // Lessons places these tools in its own bar once it has loaded. Until then the row takes no
    // room, so the page does not jump up when they move.
    if (path === "/analysis") heading.classList.add("sr");
  }
}

login.addEventListener("submit", (event) => {
  event.preventDefault();
  void connect();
});

async function connect() {
  const credentials = { player: playerInput.value.trim().toLowerCase(), token: tokenInput.value.trim() };
  if (!credentials.token) {
    tokenInput.value = "";
    tokenInput.reportValidity();
    return;
  }
  if (credentials.player.includes("..")) {
    playerInput.setCustomValidity("Enter your Chess.com username.");
    playerInput.reportValidity();
    return;
  }
  loginError.hidden = true;
  submit.disabled = true;
  try {
    let progress: ImportProgress | undefined;
    if (path === "/games") {
      submit.textContent = "Starting import…";
      progress = await ownerJson<ImportProgress>(credentials, "import", "POST");
    }
    tokenInput.value = "";
    sessionStorage.setItem(sessionKey, JSON.stringify(credentials));
    openApp(credentials, progress);
    mount.focus({ preventScroll: true });
  } catch (error) {
    loginError.textContent = errorText(error);
    loginError.hidden = false;
  } finally {
    submit.disabled = false;
    submit.textContent = route.action;
  }
}
playerInput.addEventListener("input", () => playerInput.setCustomValidity(""));

let saved: string | null = null;
try { saved = sessionStorage.getItem(sessionKey); } catch { /* The example works without storage. */ }
if (!pathname) {
  login.hidden = true;
  document.querySelector<HTMLElement>(".page-heading")!.hidden = true;
  const welcome = document.querySelector<HTMLElement>("#welcome")!;
  welcome.hidden = false;
  if (saved) {
    welcome.querySelector(".welcome-link")!.firstChild!.textContent = "Continue to my games ";
    welcome.querySelector(".welcome-help")!.textContent = "Your games and practice are ready to open.";
    switchAccount.hidden = false;
  }
  document.title = "Chess Sense · Learn from your games";
  document.querySelector(".app-nav [aria-current]")?.removeAttribute("aria-current");
  void import("./welcome.ts").then(({ mountExample }) => mountExample(welcome)).catch(() => {
    welcome.querySelector(".welcome-demo")!.textContent = "The sample couldn’t load. Refresh to try again.";
  });
} else if (saved) {
  let credentials: Credentials | undefined;
  try { credentials = JSON.parse(saved) ?? undefined; }
  catch { sessionStorage.removeItem(sessionKey); }
  if (typeof credentials?.player === "string" && credentials.player &&
      typeof credentials?.token === "string" && credentials.token) {
    openApp(credentials);
  } else login.hidden = false;
} else if (!signedOut()) {
  // The sign-in form starts hidden in index.html and appears only when it is needed, so the
  // page does not show the form (and its narrow column) for a moment before every first screen.
  void localSignIn().finally(() => {
    if (switchAccount.hidden) login.hidden = false; // not signed in: openApp never ran
  });
} else login.hidden = false;

function signedOut() {
  try { return sessionStorage.getItem(signedOutKey) === "1"; } catch { return false; }
}

/** On the owner's own machine the server hands over the session, so there is nothing to type. */
async function localSignIn() {
  try {
    const response = await fetch("/api/local-session", { signal: AbortSignal.timeout(5000) });
    if (!response.ok) return;
    const session = await response.json() as Partial<Credentials>;
    if (typeof session.player !== "string" || typeof session.token !== "string") return;
    playerInput.value = session.player;
    tokenInput.value = session.token;
    await connect();
  } catch {
    // Keep the login form.
  }
}
