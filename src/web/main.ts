import { openProgress } from "./progress/App.ts";
import { rematchApp } from "./rematch/App.ts";
import { puzzlesApp } from "./puzzles/App.ts";
import { BrowserHost } from "@effect/ui/html";
import { Effect, Layer } from "effect";

type Credentials = { player: string; token: string };
const sessionKey = "chess-rivet:owner";

const login = document.querySelector<HTMLFormElement>("#login")!;
const mount = document.querySelector<HTMLElement>("#app")!;
const routes = {
  "/drills": { title: "Puzzles from your mistakes", action: "Open puzzles" },
  "/rematch": { title: "Play your nemesis", action: "Open rematch" },
  "/progress": { title: "Training progress", action: "Open progress" },
  "/nemesis": { title: "How your nemesis changed", action: "Open nemesis" },
  "/timeline": { title: "Game review", action: "Open game review" },
};
const path = location.pathname as keyof typeof routes;
const route = routes[path] ?? routes["/drills"];
document.querySelector(`.app-nav a[href="${routes[path] ? path : "/drills"}"]`)?.setAttribute("aria-current", "page");
document.title = `${route.title} · Chess Rivet`;
document.querySelector("h1")!.textContent = route.title;
login.querySelector("button")!.textContent = route.action;
const switchAccount = document.querySelector<HTMLButtonElement>("#switch-account")!;
switchAccount.addEventListener("click", () => {
  sessionStorage.removeItem(sessionKey);
  location.reload();
});
window.addEventListener("pageshow", (event) => {
  if (event.persisted) location.reload();
});

async function openOwnerView(path: "/nemesis" | "/timeline", credentials: Credentials) {
  mount.replaceChildren();
  const status = document.createElement("p");
  status.setAttribute("role", "status");
  status.textContent = "Loading view…";
  mount.append(status);
  try {
    const response = await fetch(`/api/players/${encodeURIComponent(credentials.player)}/views${path}${path === "/timeline" ? location.search : ""}`, {
      headers: { authorization: `Bearer ${credentials.token}` },
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new Error(response.status === 401 ? "Check your owner token." : "Could not load the view.");
    const frame = document.createElement("iframe");
    frame.title = route.title;
    frame.className = "owner-frame";
    frame.setAttribute("sandbox", "");
    frame.srcdoc = await response.text();
    mount.replaceChildren(frame);
  } catch (error) {
    status.setAttribute("role", "alert");
    status.textContent = error instanceof Error ? error.message : "Could not load the view.";
    const retry = document.createElement("button");
    retry.className = "control";
    retry.textContent = "Try again";
    retry.addEventListener("click", () => { void openOwnerView(path, credentials); });
    mount.append(retry);
  }
}

function openApp(credentials: Credentials) {
  login.hidden = true;
  switchAccount.hidden = false;
  if (path === "/rematch") Layer.launch(BrowserHost.mount(rematchApp(credentials), {}, mount)).pipe(Effect.runFork);
  else if (path === "/progress") void openProgress(mount, credentials);
  else if (path === "/nemesis" || path === "/timeline") void openOwnerView(path, credentials);
  else Layer.launch(BrowserHost.mount(puzzlesApp(credentials), {}, mount)).pipe(Effect.runFork);
}

login.addEventListener("submit", (event) => {
  event.preventDefault();
  const values = new FormData(login);
  const credentials = { player: String(values.get("player")).trim().toLowerCase(), token: String(values.get("token")).trim() };
  if (!credentials.token) {
    const token = login.querySelector<HTMLInputElement>("[name=token]")!;
    token.value = "";
    token.reportValidity();
    return;
  }
  login.querySelector<HTMLInputElement>("[name=token]")!.value = "";
  sessionStorage.setItem(sessionKey, JSON.stringify(credentials));
  openApp(credentials);
  mount.focus({ preventScroll: true });
});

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
