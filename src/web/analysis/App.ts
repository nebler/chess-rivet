import type { GameRecord } from "../../domain/types.ts";
import { ownerJson, type Credentials, type GameReview } from "../games/api.ts";
import { errorText } from "../games/dom.ts";
import { view as decided } from "./decided/index.ts";
import { view as moment } from "./moment/index.ts";
import { view as streak } from "./streak/index.ts";
import type { AnalysisContext, AnalysisView } from "./types.ts";
import "./analysis.css";

const views: readonly AnalysisView[] = [streak, decided, moment];

/** /analysis?game=<id>&view=<streak|decided|moment>: pick a recent loss, then one of three ways to look at it. */
export async function openAnalysis(mount: HTMLElement, credentials: Credentials) {
  mount.replaceChildren(status("Loading your losses…"));
  let losses: GameRecord[];
  try {
    const { games } = await ownerJson<{ games: GameRecord[] }>(credentials, "games?limit=300");
    losses = games.filter((g) => g.result === "loss");
    const requested = new URLSearchParams(location.search).get("game");
    if (requested && !losses.length) {
      const review = await ownerJson<GameReview>(credentials, `review?${new URLSearchParams({ gameId: requested })}`);
      if (review.game.result === "loss") losses.push(review.game);
    }
  } catch (error) {
    mount.replaceChildren(status(errorText(error), "alert"));
    return;
  }
  if (!losses.length) { mount.replaceChildren(status("No losses imported yet. Import games on the Games page.")); return; }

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
  chrome.append(...(heading ? [heading] : []), tabs, picker, ...(tools ? [tools] : []));
  shell.append(chrome, body);
  mount.replaceChildren(shell);

  let gameId = losses[0]!.gameId;
  let viewId = views[0]!.id;
  let cleanup: void | (() => void);
  let token = 0;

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

  const day = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
  const time = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
  const narrow = matchMedia("(max-width: 600px)");
  function addLoss(g: GameRecord) {
    const when = g.playedAt * 1000;
    const short = `${day.format(when)} · ${g.opponent}`;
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
  tabs.setAttribute("aria-label", "Loss analysis");
  const controls = views.map((view, i) => {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = view.label;
    button.id = "analysis-" + view.id;
    button.setAttribute("role", "tab");
    button.setAttribute("aria-controls", body.id);
    button.onclick = () => { if (view.id !== viewId) openIn(gameId, view.id); };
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
    void open();
  };

  async function open() {
    const mine = ++token;
    const params = new URLSearchParams(location.search);
    gameId = params.get("game") ?? losses[0]!.gameId;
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
    body.replaceChildren(status("Loading the game…"));
    try {
      const review = await ownerJson<GameReview>(credentials, `review?${new URLSearchParams({ gameId })}`);
      if (mine !== token) return;
      const game = review.game;
      if (game.result !== "loss" || game.gameId !== gameId) throw new Error("Choose a loss to analyse.");
      if (params.has("hash") && params.get("hash") !== game.pgnHash) throw new Error("This game has changed. Select the game again for the current review.");
      if (!losses.some(g => g.gameId === gameId)) {
        losses.push(game);
        addLoss(game);
        labelLosses();
        picker.value = gameId;
      }
      const view = views.find((v) => v.id === viewId)!;
      body.replaceChildren();
      cleanup = await view.open(body, { credentials, losses, game, review, select, open: openIn, api });
    } catch (error) {
      if (mine !== token) return;
      const retry = document.createElement("button");
      retry.type = "button";
      retry.className = "control";
      retry.textContent = params.has("hash") ? "Open current review" : "Try again";
      retry.onclick = () => params.has("hash") ? openIn(gameId, viewId) : void open();
      body.replaceChildren(status(errorText(error), "alert"), retry);
    }
  }
  window.addEventListener("popstate", () => void open());
  await open();
}

function status(text: string, role = "status") {
  const p = document.createElement("p");
  p.setAttribute("role", role);
  p.className = "an-status";
  p.textContent = text;
  return p;
}
