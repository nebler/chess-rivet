import { openGames } from "./games/Overview.ts";
import { openGameReport } from "./games/Report.ts";
import { ownerJson, type Credentials, type ImportProgress } from "./games/api.ts";
import { errorText } from "./games/dom.ts";
import { openProgress } from "./progress/App.ts";
import { openAnalysis } from "./analysis/App.ts";
import { rematchApp } from "./rematch/App.ts";
import { openBlitz } from "./puzzles/Blitz.ts";
import { puzzlesApp } from "./puzzles/App.ts";
import { mountThemeSwitch, themeFrame, withTheme } from "./theme.ts";
import { BrowserHost } from "@effect/ui/html";
import { Effect, Layer } from "effect";

const sessionKey = "chess-rivet:owner";

mountThemeSwitch(document.querySelector<HTMLFieldSetElement>("#theme-switch")!);

const login = document.querySelector<HTMLFormElement>("#login")!;
const mount = document.querySelector<HTMLElement>("#app")!;
const routes = {
  "/games": { title: "About your games", action: "Import games" },
  "/drills": { title: "Puzzles from your mistakes", action: "Open puzzles" },
  "/rematch": { title: "Your nemesis", action: "Open nemesis" },
  "/progress": { title: "Training progress", action: "Open progress" },
  "/nemesis": { title: "How your nemesis changed", action: "Open nemesis" },
  "/timeline": { title: "Game review", action: "Open game review" },
  "/analysis": { title: "Your losses, analysed", action: "Open analysis" },
};
const pathname = location.pathname.replace(/\/+$/, "");
const path = (Object.hasOwn(routes, pathname) ? pathname : "/games") as keyof typeof routes;
const blitz = path === "/drills" && new URLSearchParams(location.search).get("mode") === "blitz";
const route = blitz ? { title: "Blitz puzzles", action: "Open Blitz" } : routes[path];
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
  try {
    sessionStorage.removeItem(sessionKey);
    sessionStorage.setItem(signedOutKey, "1");
  } catch { /* Storage blocked: the form below still shows. */ }
  location.reload();
});
window.addEventListener("pageshow", (event) => {
  if (event.persisted) location.reload();
});

async function openNemesis(credentials: Credentials, mount: HTMLElement) {
  mount.replaceChildren();
  const status = document.createElement("p");
  status.setAttribute("role", "status");
  status.textContent = "Loading view…";
  mount.append(status);
  try {
    const response = await fetch(`/api/players/${encodeURIComponent(credentials.player)}/views/nemesis`, {
      headers: { authorization: `Bearer ${credentials.token}` },
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new Error(response.status === 401 ? "Check your owner token." : "Could not load the view.");
    const frame = document.createElement("iframe");
    frame.title = "Nemesis profile";
    frame.className = "owner-frame";
    // Scripts stay disabled. The parent can measure this view so it scrolls
    // with the page when the profile or a disclosure grows.
    frame.setAttribute("sandbox", "allow-same-origin allow-top-navigation-by-user-activation");
    frame.addEventListener("load", () => {
      themeFrame(frame);
      const body = frame.contentDocument?.querySelector("main");
      if (!body) return;
      const fit = () => { frame.style.height = `${Math.ceil(body.getBoundingClientRect().height) + 2}px`; };
      fit();
      new ResizeObserver(fit).observe(body);
    });
    const doc = new DOMParser().parseFromString(await response.text(), "text/html");
    for (const script of doc.querySelectorAll("script")) script.remove();
    frame.srcdoc = withTheme(`<!doctype html>${doc.documentElement.outerHTML}`);
    mount.replaceChildren(frame);
  } catch (error) {
    status.setAttribute("role", "alert");
    status.textContent = error instanceof Error ? error.message : "Could not load the view.";
    const retry = document.createElement("button");
    retry.className = "control";
    retry.textContent = "Try again";
    retry.addEventListener("click", () => { void openNemesis(credentials, mount); });
    mount.append(retry);
  }
}

/** Nemesis: the practice game first, then what the nemesis has learned about you, on one page. */
function openRematch(credentials: Credentials) {
  const game = document.createElement("div");
  const profile = document.createElement("section");
  profile.className = "nemesis-profile";
  profile.id = "profile";
  profile.setAttribute("aria-label", "Nemesis profile");
  mount.replaceChildren(game, profile);
  Layer.launch(BrowserHost.mount(rematchApp(credentials), {}, game)).pipe(Effect.runFork);
  void openNemesis(credentials, profile);
}

function openApp(credentials: Credentials, initial?: ImportProgress) {
  login.hidden = true;
  switchAccount.hidden = false;
  try { sessionStorage.removeItem(signedOutKey); } catch { /* ignore */ }
  if (path === "/games") void openGames(mount, credentials, initial);
  else if (path === "/rematch") openRematch(credentials);
  else if (path === "/progress") void openProgress(mount, credentials);
  else if (path === "/analysis") void openAnalysis(mount, credentials);
  else if (path === "/timeline") void openGameReport(mount, credentials);
  else if (path === "/nemesis") void openNemesis(credentials, mount);
  else {
    const modes = document.createElement("nav");
    modes.className = "puzzle-modes";
    modes.setAttribute("aria-label", "Puzzle mode");
    for (const [name, href, active] of [["Daily", "/drills", !blitz], ["Blitz · 5s", "/drills?mode=blitz", blitz]] as const) {
      const link = document.createElement("a");
      link.textContent = name;
      link.href = href;
      if (active) link.setAttribute("aria-current", "page");
      modes.append(link);
    }
    document.querySelector(".page-heading")!.append(modes);
    if (blitz) void openBlitz(mount, credentials);
    else Layer.launch(BrowserHost.mount(puzzlesApp(credentials), {}, mount)).pipe(Effect.runFork);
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
