import { gameUrl, readPly } from "../games/routes.ts";
import { vocab } from "../vocab.ts";
import type { GameRecord } from "../../domain/types.ts";
import { ownerJson, type Credentials, type GameReview } from "../games/api.ts";
import { view as decided } from "./decided/index.ts";
import { view as moment } from "./moment/index.ts";
import { view as streak } from "./streak/index.ts";
import type { AnalysisContext, AnalysisView } from "./types.ts";
import { emptyState, errorState, loadingState } from "../ui/state.ts";
import { guard, versionOf } from "./shared/revision.ts";
import "./analysis.css";

const views: readonly AnalysisView[] = [moment, decided, streak];

/** /analysis?game=<id>&view=<streak|decided|moment>: pick a recent loss, then one of three ways to look at it. */
export async function openAnalysis(mount: HTMLElement, credentials: Credentials) {
  mount.replaceChildren(loadingState({ board: true }));
  let losses: GameRecord[];
  try {
    const { games } = await ownerJson<{ games: GameRecord[] }>(credentials, "games?limit=300");
    losses = games.filter((g) => g.result === "loss");
    const requested = new URLSearchParams(location.search).get("game");
    if (requested && !losses.length) {
      const review = await ownerJson<GameReview>(credentials, `review?${new URLSearchParams({ gameId: requested })}`);
      if (review.game.result === "loss") losses.push(review.game);
      else {
        location.replace(gameUrl(requested, readPly(new URLSearchParams(location.search).get("ply"))));
        return;
      }
    }
  } catch (error) {
    mount.replaceChildren(errorState(error, () => void openAnalysis(mount, credentials)));
    return;
  }
  if (!losses.length) {
    mount.replaceChildren(emptyState({ text: "Import a loss to see lessons from your game.", action: { label: "Open my games", href: "/games" } }));
    return;
  }

  const shell = document.createElement("div");
  shell.className = "an-shell";
  const picker = document.createElement("select");
  picker.className = "an-losses";
  picker.setAttribute("aria-label", "Recent losses");
  const tabs = document.createElement("div");
  tabs.className = "an-tabs";
  tabs.setAttribute("role", "tablist");
  const body = document.createElement("section");
  body.className = "an-view";
  const chrome = document.createElement("div");
  chrome.className = "an-chrome";
  const heading = mount.parentElement?.querySelector(":scope > .page-heading");
  heading?.classList.add("sr");
  const tools = heading?.querySelector(".board-tools");
  const toggle = document.createElement("button");
  toggle.className = "control an-options";
  toggle.type = "button";
  toggle.textContent = "Options";
  toggle.setAttribute("aria-expanded", "false");
  const extra = document.createElement("div");
  extra.id = "analysis-options";
  extra.append(tabs, ...(tools ? [tools] : []));
  toggle.setAttribute("aria-controls", extra.id);
  const closeOptions = () => toggle.setAttribute("aria-expanded", "false");
  toggle.onclick = () => {
    shell.querySelector(".an-jump")?.removeAttribute("open");
    toggle.setAttribute("aria-expanded", String(toggle.getAttribute("aria-expanded") !== "true"));
  };
  shell.addEventListener("pointerdown", event => {
    if (!(event.target instanceof Node)) return;
    if (!extra.contains(event.target) && !toggle.contains(event.target)) closeOptions();
    const jump = shell.querySelector(".an-jump");
    if (jump && !jump.contains(event.target)) jump.removeAttribute("open");
  });
  chrome.onkeydown = event => {
    if (event.key === "Escape" && toggle.getAttribute("aria-expanded") === "true") {
      toggle.setAttribute("aria-expanded", "false");
      toggle.focus();
    }
  };
  chrome.append(...(heading ? [heading] : []), picker, toggle, extra);
  shell.append(chrome, body);
  mount.replaceChildren(shell);

  const defaultGame = losses.find(g => g.reviewPhase === "completed") ?? losses[0]!;
  let gameId = defaultGame.gameId;
  let viewId = views[0]!.id;
  let cleanup: void | (() => void);
  let token = 0;
  /** Reloads in a row because the game changed under the page. Three means the bank keeps moving. */
  let reloads = 0;

  const api: AnalysisContext["api"] = async (path, init) => {
    const response = await fetch(`/api/players/${encodeURIComponent(credentials.player)}/analysis/${path}`, {
      method: init?.method ?? "GET",
      headers: { authorization: `Bearer ${credentials.token}`, ...(init?.body !== undefined ? { "content-type": "application/json" } : {}) },
      ...(init?.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      cache: "no-store", signal: AbortSignal.timeout(45_000),
    });
    if (!response.ok) throw new Error(response.status === 401 ? "Check your owner token." : "The server couldn't complete this request.");
    return response.json();
  };

  const day = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", timeZone: "UTC" });
  const time = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit", timeZone: "UTC", timeZoneName: "short" });
  const narrow = matchMedia("(max-width: 600px)");
  function addLoss(g: GameRecord) {
    const when = g.playedAt * 1000;
    const short = `vs ${g.opponent || "unknown opponent"} · ${day.format(when)}`;
    const detail = `${short} · ${g.timeClass ?? "Practice"} · ${time.format(when)}`;
    const option = new Option(detail, g.gameId);
    option.title = detail;
    option.dataset.short = short;
    picker.add(option);
  }
  losses.forEach(addLoss);
  function labelLosses() {
    // When the same opponent appears twice on one day, keep the time to tell the games apart.
    const options = Array.from(picker.options);
    const count = new Map<string, number>();
    for (const { dataset: { short } } of options) if (short) count.set(short, (count.get(short) ?? 0) + 1);
    for (const option of options) {
      const short = option.dataset.short;
      option.text = narrow.matches && short && count.get(short) === 1 ? short : option.title;
    }
  }
  labelLosses();
  narrow.addEventListener("change", labelLosses);
  body.id = "analysis-panel";
  body.setAttribute("role", "tabpanel");
  tabs.setAttribute("aria-label", vocab.lessons);
  const controls = views.map((view, i) => {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = view.label;
    button.id = "analysis-" + view.id;
    button.setAttribute("role", "tab");
    button.setAttribute("aria-controls", body.id);
    button.onclick = () => {
      if (view.id === viewId) return;
      if (toggle.offsetWidth) {
        closeOptions();
        toggle.focus({ preventScroll: true });
      }
      openIn(gameId, view.id);
    };
    button.onkeydown = event => {
      const next = { ArrowLeft: (i + views.length - 1) % views.length, ArrowRight: (i + 1) % views.length,
        Home: 0, End: views.length - 1 }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      controls[next]!.focus();
      controls[next]!.click();
    };
    tabs.append(button);
    return button;
  });
  const select = (id: string) => openIn(id, viewId);
  picker.onchange = () => select(picker.value);
  const openIn: AnalysisContext["open"] = (id, view, at) => {
    const url = new URL(location.href);
    url.searchParams.set("game", id);
    url.searchParams.set("view", view);
    url.searchParams.delete("ply");
    url.searchParams.delete("hash");
    if (at) {
      url.searchParams.set("ply", String(at.ply));
      url.searchParams.set("hash", at.hash);
    }
    if (url.href !== location.href) history.pushState(null, "", url);
    window.scrollTo({ top: 0, behavior: "instant" });
    reloads = 0;
    void open();
  };

  async function open() {
    const mine = ++token;
    const params = new URLSearchParams(location.search);
    gameId = params.get("game") ?? defaultGame.gameId;
    viewId = views.find(v => v.id === params.get("view"))?.id ?? views[0]!.id;
    picker.hidden = viewId === "streak";
    picker.value = gameId;
    body.setAttribute("aria-labelledby", "analysis-" + viewId);
    controls.forEach((b, i) => {
      const active = views[i]!.id === viewId;
      b.setAttribute("aria-selected", String(active));
      b.tabIndex = active ? 0 : -1;
    });
    try { cleanup?.(); } catch { /* ignore */ }
    cleanup = undefined;
    if (viewId === "streak") {
      cleanup = await streak.open(body, { api, open: openIn });
      return;
    }
    body.replaceChildren(loadingState({ board: true }));
    try {
      const review = await ownerJson<GameReview>(credentials, `review?${new URLSearchParams({ gameId })}`);
      if (mine !== token) return;
      const game = review.game;
      if (game.gameId !== gameId) throw new Error("Choose a loss for this lesson.");
      if (params.has("hash") && params.get("hash") !== game.pgnHash) throw new Error("This game has changed. Select it again to see the latest lesson.");
      if (game.result !== "loss") {
        location.replace(gameUrl(gameId, readPly(params.get("ply"))));
        return;
      }
      if (!losses.some(g => g.gameId === gameId)) {
        losses.push(game);
        addLoss(game);
        labelLosses();
        picker.value = gameId;
      }
      const view = views.find((v) => v.id === viewId)!;
      body.replaceChildren();
      // Every later answer must be of the version loaded just now. One that is not is dropped
      // and the game is loaded again, so the page never shows two versions of a game at once.
      const versioned = guard(api, versionOf(review), () => mine === token, () => {
        if (++reloads <= 3) return void open();
        token++;
        try { cleanup?.(); } catch { /* ignore */ }
        cleanup = undefined;
        body.replaceChildren(errorState(new Error("This game is being checked again. Try again in a moment."), () => openIn(gameId, viewId)));
      });
      cleanup = await view.open(body, { credentials, losses, game, review, select, open: openIn, api: versioned });
    } catch (error) {
      if (mine !== token) return;
      body.replaceChildren(params.has("hash")
        ? errorState(error, () => openIn(gameId, viewId), "Open current lesson")
        : errorState(error, () => void open()));
    }
  }
  window.addEventListener("popstate", () => { reloads = 0; void open(); });
  await open();
}

function status(text: string, role = "status") {
  const p = document.createElement("p");
  p.setAttribute("role", role);
  p.className = "an-status";
  p.textContent = text;
  return p;
}
