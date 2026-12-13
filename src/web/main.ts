import { forgetAnalysisPractice } from "./analysisPractice.ts";
import { boardTools } from "./boardTools.ts";
import { moveSeconds } from "../puzzles/blitz-clock.ts";
import { openGames } from "./games/Overview.ts";
import { openGameReport } from "./games/Report.ts";
import { ownerJson, type Credentials, type ImportProgress } from "./games/api.ts";
import { errorText } from "./games/dom.ts";
import { openProgress } from "./progress/App.ts";
import { rematchApp } from "./rematch/App.ts";
import { openBlitz } from "./puzzles/Blitz.ts";
import { puzzlesApp, reviewKey } from "./puzzles/App.ts";
import { openStudy, recentStudies } from "./rematch/studies.ts";
import { openNemesis } from "./nemesis.ts";
import { mountThemeSwitch } from "./theme.ts";
import { BrowserHost } from "@effect/ui/html";
import { Effect, Layer, SubscriptionRef } from "effect";

const sessionKey = "chess-rivet:owner";

mountThemeSwitch(document.querySelector<HTMLFieldSetElement>("#theme-switch")!);

const login = document.querySelector<HTMLFormElement>("#login")!;
const mount = document.querySelector<HTMLElement>("#app")!;
const routes = {
  "/games": { title: "About your games", action: "Import games" },
  "/drills": { title: "Puzzle training", action: "Open puzzles" },
  "/rematch": { title: "Your nemesis", action: "Open nemesis" },
  "/progress": { title: "Training progress", action: "Open progress" },
  "/nemesis": { title: "How your nemesis changed", action: "Open nemesis" },
  "/timeline": { title: "Game review", action: "Open game review" },
  "/analysis": { title: "Your losses, analysed", action: "Open analysis" },
};
const pathname = location.pathname.replace(/\/+$/, "");
const path = (Object.hasOwn(routes, pathname) ? pathname : "/games") as keyof typeof routes;
const mode = path === "/drills" ? new URLSearchParams(location.search).get("mode") : null;
const blitz = mode === "blitz";
const lab = mode === "lab";
const route = blitz ? { title: "Blitz puzzles", action: "Open Blitz" }
  : lab ? { title: "Puzzle lab", action: "Open lab" } : routes[path];
const nav = path === "/timeline" ? "/games" : path === "/nemesis" ? "/rematch" : path;
document.querySelector(`.app-nav a[href="${nav}"]`)?.setAttribute("aria-current", "page");
document.title = `${route.title} · Chess Rivet`;
document.querySelector("h1")!.textContent = route.title;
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
  const preview = Effect.runSync(SubscriptionRef.make({ weakness: "", symbol: "mistake" }));
  const query = new URLSearchParams(location.search);
  const study = query.get("study");
  if (study) {
    document.querySelector("h1")!.textContent = "Take my turn";
    void openStudy(credentials, mount, study, Number(query.get("line")), (game, matchId, update) => {
      Layer.launch(BrowserHost.mount(rematchApp(credentials, preview, { matchId, update }), {}, game)).pipe(Effect.runFork);
    }).catch(error => {
      const note = document.createElement("p");
      note.setAttribute("role", "alert");
      note.textContent = errorText(error);
      mount.replaceChildren(note, recentStudies(credentials));
    });
    return;
  }
  const game = document.createElement("div");
  const profile = document.createElement("section");
  profile.className = "nemesis-profile";
  profile.id = "profile";
  profile.setAttribute("aria-label", "Nemesis profile");
  mount.replaceChildren(game, recentStudies(credentials), profile);
  Layer.launch(BrowserHost.mount(rematchApp(credentials, preview), {}, game)).pipe(Effect.runFork);
  openNemesis(credentials, profile, value => Effect.runFork(SubscriptionRef.set(preview, value)));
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
  switchAccount.hidden = false;
  try { sessionStorage.removeItem(signedOutKey); } catch { /* ignore */ }
  if (path === "/games") void openGames(mount, credentials, initial);
  else if (path === "/rematch") openRematch(credentials);
  else if (path === "/progress") void openProgress(mount, credentials);
  else if (path === "/analysis") {
    // Keep the replay and loss explorer out of the timed puzzle startup path.
    mount.textContent = "Loading analysis…";
    void import("./analysis/App.ts").then(({ openAnalysis }) => openAnalysis(mount, credentials)).catch(error => {
      const retry = document.createElement("button");
      retry.className = "control";
      retry.textContent = "Reload analysis";
      retry.onclick = () => location.reload();
      mount.replaceChildren(errorText(error), " ", retry);
    });
  }
  else if (path === "/timeline") void openGameReport(mount, credentials);
  else if (path === "/nemesis") void openNemesis(credentials, mount);
  else {
    const modes = document.createElement("nav");
    modes.className = "puzzle-modes";
    modes.setAttribute("aria-label", "Puzzle mode");
    for (const [name, href, active] of [
      ["Daily", "/drills", !blitz && !lab],
      [`Blitz · ${moveSeconds(credentials.player)}s`, "/drills?mode=blitz", blitz],
      ["Lab", "/drills?mode=lab", lab],
    ] as const) {
      const link = document.createElement("a");
      link.innerHTML = href === "/drills"
        ? '<svg aria-hidden="true" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><rect x="2" y="4" width="16" height="14" rx="2"/><path d="M6 2v4m8-4v4M2 9h16M6 13l2 2 4-4"/></svg>'
        : name === "Lab"
        ? '<svg aria-hidden="true" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><path d="M6 2h8M8 2v6L3 16q-1 2 2 2h10q3 0 2-2l-5-8V2M6 12h8"/></svg>'
        : '<svg aria-hidden="true" viewBox="0 0 20 20" fill="currentColor"><path d="M12 0 3 11h6L8 20l9-12h-6z"/></svg>';
      const label = document.createElement("span");
      label.textContent = name;
      link.append(label);
      link.href = href;
      if (active) link.setAttribute("aria-current", "page");
      modes.append(link);
    }
    document.querySelector(".page-heading")!.append(modes);
    if (lab) {
      mount.textContent = "Loading exercises…";
      void import("./lab/index.ts").then(({ openLab }) =>
        openLab(mount, credentials, new URLSearchParams(location.search).get("lesson"))
      ).catch(error => {
        const retry = document.createElement("a");
        retry.href = "/drills?mode=lab";
        retry.textContent = "Return to exercises";
        mount.replaceChildren(errorText(error), " ", retry);
      });
      return;
    }
    if (blitz) void openBlitz(mount, credentials);
    else Layer.launch(BrowserHost.mount(puzzlesApp(credentials), {}, mount)).pipe(Effect.runFork);
  }
  if (path === "/drills" || path === "/rematch" || path === "/analysis") {
    document.querySelector(".page-heading")!.append(boardTools());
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

const saved = sessionStorage.getItem(sessionKey);
if (saved) {
  let credentials: Credentials | undefined;
  try { credentials = JSON.parse(saved) ?? undefined; }
  catch { sessionStorage.removeItem(sessionKey); }
  if (typeof credentials?.player === "string" && credentials.player &&
      typeof credentials?.token === "string" && credentials.token) {
    openApp(credentials);
  }
} else if (!signedOut()) {
  void localSignIn();
}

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
