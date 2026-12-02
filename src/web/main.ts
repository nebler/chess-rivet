import { openGames } from "./games/Overview.ts";
import { openGameReport } from "./games/Report.ts";
import { ownerJson, type Credentials, type ImportProgress } from "./games/api.ts";
import { errorText } from "./games/dom.ts";
import { openProgress } from "./progress/App.ts";
import { rematchApp } from "./rematch/App.ts";
import { puzzlesApp } from "./puzzles/App.ts";
import { BrowserHost } from "@effect/ui/html";
import { Effect, Layer } from "effect";

const sessionKey = "chess-rivet:owner";

const login = document.querySelector<HTMLFormElement>("#login")!;
const mount = document.querySelector<HTMLElement>("#app")!;
const routes = {
  "/games": { title: "About your games", action: "Import games" },
  "/drills": { title: "Puzzles from your mistakes", action: "Open puzzles" },
  "/rematch": { title: "Play your nemesis", action: "Open rematch" },
  "/progress": { title: "Training progress", action: "Open progress" },
  "/nemesis": { title: "How your nemesis changed", action: "Open nemesis" },
  "/timeline": { title: "Game review", action: "Open game review" },
};
const pathname = location.pathname.replace(/\/+$/, "");
const path = (Object.hasOwn(routes, pathname) ? pathname : "/games") as keyof typeof routes;
const route = routes[path];
const nav = path === "/timeline" ? "/games" : path;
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
switchAccount.addEventListener("click", () => {
  sessionStorage.removeItem(sessionKey);
  location.reload();
});
window.addEventListener("pageshow", (event) => {
  if (event.persisted) location.reload();
});

async function openNemesis(credentials: Credentials) {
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
    frame.title = route.title;
    frame.className = "owner-frame";
    // Scripts stay disabled. The parent can measure this view so it scrolls
    // with the page when the profile or a disclosure grows.
    frame.setAttribute("sandbox", "allow-same-origin");
    frame.addEventListener("load", () => {
      const body = frame.contentDocument?.querySelector("main");
      if (!body) return;
      const fit = () => { frame.style.height = `${Math.ceil(body.getBoundingClientRect().height) + 2}px`; };
      fit();
      new ResizeObserver(fit).observe(body);
    });
    frame.srcdoc = await response.text();
    mount.replaceChildren(frame);
  } catch (error) {
    status.setAttribute("role", "alert");
    status.textContent = error instanceof Error ? error.message : "Could not load the view.";
    const retry = document.createElement("button");
    retry.className = "control";
    retry.textContent = "Try again";
    retry.addEventListener("click", () => { void openNemesis(credentials); });
    mount.append(retry);
  }
}

function openApp(credentials: Credentials, initial?: ImportProgress) {
  login.hidden = true;
  switchAccount.hidden = false;
  if (path === "/games") void openGames(mount, credentials, initial);
  else if (path === "/rematch") Layer.launch(BrowserHost.mount(rematchApp(credentials), {}, mount)).pipe(Effect.runFork);
  else if (path === "/progress") void openProgress(mount, credentials);
  else if (path === "/timeline") void openGameReport(mount, credentials);
  else if (path === "/nemesis") void openNemesis(credentials);
  else Layer.launch(BrowserHost.mount(puzzlesApp(credentials), {}, mount)).pipe(Effect.runFork);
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
}
