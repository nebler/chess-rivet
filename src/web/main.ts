import { resumeSessionBar } from "./today/session.ts";
import { vocab } from "./vocab.ts";
// Pages share these rules, and their order settles ties (index.html links the first ones).
// Keep the styles together; only the code is split.
import "./welcome.css";
import "./board.css";
import "./motion.css";
import "./rematch/rematch.css";
import "./puzzles/line.css";
import "./rematch/studies.css";
import "./puzzles/blitz.css";
import "./puzzles/puzzles.css";
import { boardTools } from "./boardTools.ts";
import { moveSeconds } from "../puzzles/blitz-clock.ts";
import { canonicalRoute } from "./games/routes.ts";
import { forgetSession, keepSession, ownerJson, savedSession, type Credentials, type ImportProgress } from "./games/api.ts";
import { checkingNote } from "./games/checking.ts";
import { errorText, link, nameField } from "./games/dom.ts";
import { mountThemeSwitch } from "./theme.ts";
import { segmentedLinks } from "./ui/segmented.ts";
import { errorState, loadingState } from "./ui/state.ts";

mountThemeSwitch(document.querySelector<HTMLFieldSetElement>("#theme-switch")!);

const login = document.querySelector<HTMLFormElement>("#login")!;
const mount = document.querySelector<HTMLElement>("#app")!;
const url = canonicalRoute(new URL(location.href));
if (url.href !== location.href) history.replaceState(history.state, "", url);
// A signed-out visitor sees `about`: what the page is for.
const today = { title: vocab.today, action: "Open Today", about: "" };
const routes = {
  "/": today,
  "/today": today,
  "/games": { title: vocab.games, action: "Import games", about: "We look for the moves that cost you games, newest game first. The first one is ready in a minute or two." },
  "/drills": { title: vocab.practice, action: "Open practice", about: "Your own mistakes as puzzles, until you find the better move by yourself." },
  "/rematch": { title: vocab.nemesis, action: "Open Nemesis", about: "An opponent that learns from your games." },
  "/progress": { title: vocab.progress, action: "Open progress", about: "Which mistakes cost you the most games, and whether you make fewer of them." },
  "/analysis": { title: vocab.lessons, action: "Open lessons", about: "What your losses have in common." },
  "/wall": { title: vocab.wall, action: "Open every game", about: "" },
};
const pathname = location.pathname.replace(/\/+$/, "") || "/";
const path = (Object.hasOwn(routes, pathname) ? pathname : "/games") as keyof typeof routes;
const mode = path === "/drills" ? new URLSearchParams(location.search).get("mode") : null;
const blitz = mode === "blitz";
const lab = mode === "lab";
const openings = path === "/progress" && new URLSearchParams(location.search).get("view") === "openings";
/** Practice that belongs to one opening: its puzzles, or its moves. */
const drilled = path === "/drills" && !mode ? new URLSearchParams(location.search) : null;
const learning = !!drilled?.has("learn"), drilledOpening = !learning && drilled?.get("opening") || null;
const route = learning ? { title: "Learn the moves", action: "Open practice" } : drilledOpening ? { title: "Puzzles", action: "Open practice" } : mode === "coach" ? { title: vocab.coach, action: "Open guides", about: "Short lessons on the board, picked by the mistakes in your games." } : blitz ? { title: `${vocab.practice} · Timed`, action: "Open the timed round" }
  : lab ? { title: "Lab", action: "Open Lab" } : openings ? { title: "Openings", action: "Open openings", about: "How your openings go, and what to play instead." } : routes[path];
// The menu marks the page that "← Openings" leads back to.
const nav = learning || drilledOpening ? "/progress" : mode === "coach" || lab ? "/drills?mode=coach" : path === "/analysis" || path === "/wall" ? "/games" : path === "/today" ? "/" : path;
document.querySelector(`.app-nav a[href="${nav}"]`)?.setAttribute("aria-current", "page");
document.title = `${route.title} · Chess Sense`;
document.querySelector("h1")!.textContent = path === "/games" ? "Bring in your games" : route.title;
const submit = login.querySelector("button")!;
const loginError = document.querySelector<HTMLElement>("#login-error")!;
const playerInput = login.querySelector<HTMLInputElement>("[name=player]")!;
const tokenInput = login.querySelector<HTMLInputElement>("[name=token]")!;
submit.textContent = route.action;
document.querySelector("#login-intro")!.textContent = "about" in route ? route.about : routes[path].about;
nameField(playerInput);
const switchAccount = document.querySelector<HTMLButtonElement>("#switch-account")!;
/** Set by "Change account" so the local machine's automatic sign-in doesn't log straight back in. */
const signedOutKey = "chess-rivet:signed-out";
switchAccount.addEventListener("click", async () => {
  await import("./analysisPractice.ts").then(({ forgetAnalysisPractice }) => forgetAnalysisPractice(), () => {});
  forgetSession();
  try {
    for (const key of Object.keys(sessionStorage)) if (key.startsWith("chess-rivet:daily-reviews:")) sessionStorage.removeItem(key);
    sessionStorage.setItem(signedOutKey, "1");
  } catch { /* Storage blocked: the form below still shows. */ }
  location.reload();
});
window.addEventListener("pageshow", (event) => {
  if (event.persisted) location.reload();
});

/** Back returns to the same place in a list. The browser gives up on that before a page has drawn its content. */
function keepPlace() {
  const key = "chess-rivet:place:";
  window.addEventListener("pagehide", () => {
    try { sessionStorage.setItem(key + location.href, String(Math.round(scrollY))); } catch { /* Storage blocked: start at the top. */ }
  });
  const [visit] = performance.getEntriesByType("navigation") as PerformanceNavigationTiming[];
  let top = 0;
  try { if (visit?.type === "back_forward" || visit?.type === "reload") top = Number(sessionStorage.getItem(key + location.href)); } catch { /* As above. */ }
  if (!top || location.hash) return;
  const grown = new ResizeObserver(() => {
    if (document.documentElement.scrollHeight - innerHeight < top) return;
    stop();
    scrollTo(0, top);
  });
  const stop = () => {
    grown.disconnect();
    clearTimeout(late);
    for (const type of taken) removeEventListener(type, stop, true);
  };
  // The reader has started to do something else.
  const taken = ["wheel", "touchstart", "pointerdown", "keydown"] as const;
  for (const type of taken) addEventListener(type, stop, { capture: true, passive: true });
  const late = setTimeout(stop, 6000);
  grown.observe(document.body);
}
keepPlace();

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
  // The links are behind this button on a phone, so it says where you are.
  const here = nav.querySelector("[aria-current]")?.textContent;
  toggle.innerHTML = '<svg aria-hidden="true" viewBox="0 0 18 14"><path d="M1 1h16M1 7h16M1 13h16"/></svg>';
  toggle.append(here ?? "Menu");
  toggle.setAttribute("aria-label", here ? "Menu. You are on " + here : "Menu");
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

type OpenPage = (credentials: Credentials, initial?: ImportProgress) => unknown;

/** Each page brings its own code. The shell, sign-in and session bar don't wait for it, nor it for them. */
async function loadPage(): Promise<OpenPage> {
  if (path === "/" || path === "/today") {
    const { mountToday } = await import("./today/index.ts");
    return credentials => mountToday(mount, credentials);
  }
  if (lab) {
    const { openLab } = await import("./lab/index.ts");
    return credentials => openLab(mount, credentials, url.searchParams.get("lesson"));
  }
  if (mode === "coach") {
    const { openCoach } = await import("./coach/App.ts");
    return credentials => openCoach(mount, credentials);
  }
  if (path === "/wall") {
    const { openWall } = await import("./wall/App.ts");
    return credentials => openWall(mount, credentials);
  }
  if (path === "/rematch") {
    const { openRematch } = await import("./rematch/open.ts");
    return credentials => openRematch(mount, credentials);
  }
  if (openings) {
    const { openOpenings } = await import("./openings/App.ts");
    return credentials => openOpenings(mount, credentials);
  }
  if (path === "/progress") {
    const { openProgress } = await import("./progress/App.ts");
    return credentials => openProgress(mount, credentials);
  }
  if (path === "/games") {
    const { openReview } = await import("./review/index.ts");
    return (credentials, initial) => openReview(mount, credentials, initial);
  }
  if (path === "/analysis") {
    const { openAnalysis } = await import("./analysis/App.ts");
    return credentials => openAnalysis(mount, credentials);
  }
  if (learning) {
    const { openLearn } = await import("./puzzles/Learn.ts");
    return credentials => openLearn(mount, credentials);
  }
  if (blitz) {
    const { openBlitz } = await import("./puzzles/Blitz.ts");
    return credentials => openBlitz(mount, credentials);
  }
  const { openPuzzles } = await import("./puzzles/open.ts");
  return credentials => openPuzzles(mount, credentials);
}
let page: Promise<OpenPage> | undefined;
function startPage() {
  if (!page) {
    page = loadPage();
    page.catch(() => {}); // openApp shows the error.
  }
  return page;
}

async function openApp(credentials: Credentials, initial?: ImportProgress) {
  login.hidden = true;
  document.querySelector("h1")!.textContent = route.title;
  switchAccount.hidden = false;
  try { sessionStorage.removeItem(signedOutKey); } catch { /* ignore */ }
  const opening = startPage();
  if (path !== "/" && path !== "/today") {
    // Listen before mounting a restored match, which may answer immediately.
    await resumeSessionBar(credentials);
  }
  // The Lab and /wall still open from a saved address; nothing links to them.
  if (lab) document.querySelector(".page-heading")!.append(link("← Guides", "/drills?mode=coach", "review-link"));
  else if (learning || drilledOpening) {
    const back = "/progress?" + new URLSearchParams({ view: "openings", ...(drilledOpening && { family: drilledOpening }),
      // Back to the very position they came from.
      ...(learning && { moves: drilled!.get("learn")!, color: drilled!.get("color") ?? "white" }) });
    document.querySelector(".page-heading")!.append(link("← Openings", back, "review-link"));
  } else if (path === "/drills" && mode !== "coach") {
    const icons = {
      daily: '<svg aria-hidden="true" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><rect x="2" y="4" width="16" height="14" rx="2"/><path d="M6 2v4m8-4v4M2 9h16M6 13l2 2 4-4"/></svg>',
      blitz: '<svg aria-hidden="true" viewBox="0 0 20 20" fill="currentColor"><path d="M12 0 3 11h6L8 20l9-12h-6z"/></svg>',
    };
    const modes = segmentedLinks("Practice mode", [
      { label: "Puzzles", href: "/drills", current: !blitz && !lab, icon: icons.daily },
      { label: `Timed · ${moveSeconds(credentials.player)}s`, href: "/drills?mode=blitz", current: blitz, icon: icons.blitz },
    ]);
    modes.classList.add("puzzle-modes");
    document.querySelector(".page-heading")!.append(modes);
  } else if (path === "/progress") {
    document.querySelector(".page-heading")!.append(segmentedLinks("Progress", [
      { label: "Overview", href: "/progress", current: !openings },
      { label: "Openings", href: "/progress?view=openings", current: openings },
    ]));
  }
  // Games has the whole story and Today tells its own.
  // Three games fill a day's practice, and above that board every line counts.
  if (path === "/drills" && !learning && !drilledOpening || path === "/progress" && !openings) checkingNote(mount, credentials, path === "/drills" && mode !== "coach" ? 3 : 30);
  // A game lost two minutes ago should be here on the next page. Games asks by itself; nobody's first import starts here.
  if (!initial && ["/", "/today", "/drills", "/progress"].includes(path)) void ownerJson<ImportProgress>(credentials, "import-progress").then(async data => {
    if (data.gamesFound) (await import("./review/fresh.ts")).askForNewGames(credentials);
  }).catch(() => {});
  mount.replaceChildren(loadingState({ board: !["/", "/today", "/wall", "/progress"].includes(path) }));
  void opening.then(open => open(credentials, initial)).catch(error => { mount.replaceChildren(errorState(error)); });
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
    submit.textContent = "Signing in…";
    // From whatever page somebody signs in, their games come in. A wrong key is said here too.
    progress = await ownerJson<ImportProgress>(credentials, "import", "POST").catch(error => {
      if (path === "/games" || /key/.test(errorText(error))) throw error;
      return undefined; // The page itself may still open.
    });
    tokenInput.value = "";
    keepSession(credentials);
    await openApp(credentials, progress);
    mount.focus({ preventScroll: true });
  } catch (error) {
    loginError.textContent = errorText(error);
    loginError.hidden = false;
    // The dots don't show what was wrong, so a new try starts with an empty field.
    if (/key/.test(loginError.textContent)) { tokenInput.value = ""; tokenInput.focus(); }
  } finally {
    submit.disabled = false;
    submit.textContent = route.action;
  }
}
playerInput.addEventListener("input", () => playerInput.setCustomValidity(""));

const saved = savedSession();
function welcomePage() {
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
  const menu = document.querySelector(".site-menu-toggle");
  menu?.setAttribute("aria-label", "Menu");
  menu?.lastChild?.replaceWith("Menu");
  void import("./welcome.ts").then(({ mountExample }) => mountExample(welcome)).catch(() => {
    welcome.querySelector(".welcome-demo")!.textContent = "The sample couldn’t load. Refresh to try again.";
  });
}
function signedOutPage() {
  if (path === "/" || path === "/today") welcomePage();
  else login.hidden = false;
}
if (path === "/" && url.searchParams.has("sample")) welcomePage();
else if (saved) void openApp(saved);
else if (!signedOut()) {
  // The sign-in form starts hidden in index.html and appears only when it is needed, so the
  // page does not show the form (and its narrow column) for a moment before every first screen.
  void startPage();
  void localSignIn().finally(() => {
    if (switchAccount.hidden) signedOutPage(); // not signed in: openApp never ran
  });
} else signedOutPage();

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
    // Visiting Games is a read. Only the import controls start an import.
    const credentials = { player: session.player, token: session.token };
    keepSession(credentials);
    await openApp(credentials);
  } catch {
    // Keep the login form.
  }
}
