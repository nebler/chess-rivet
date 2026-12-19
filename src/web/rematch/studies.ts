import { resultLabel } from "../games/copy.ts";
import { vocab } from "../vocab.ts";
import { Chess } from "chess.js";
import { Stage } from "../analysis/shared/stage.ts";
import type { Credentials } from "../games/api.ts";
import { button, el, errorText, link, message } from "../games/dom.ts";
import { focusName, focuses, type CoachingEntry, type StudyOrigin, type StudySummary, type StudyView } from "../../domain/study.ts";
import type { MatchState } from "../../domain/types.ts";
import { counters } from "./planCopy.ts";
import { errorState, loadingState } from "../ui/state.ts";
import "./studies.css";

async function api<T>(owner: Credentials, path: string, body?: unknown): Promise<T> {
  const response = await fetch("/api/players/" + encodeURIComponent(owner.player) + "/studies" + path, {
    headers: { authorization: "Bearer " + owner.token, "content-type": "application/json" },
    ...(body !== undefined ? { method: "POST", body: JSON.stringify(body) } : {}),
    cache: "no-store", signal: AbortSignal.timeout(45_000),
  });
  const result = await response.json();
  if (!response.ok) throw Error(result.error || "Couldn’t load your lines.");
  return result;
}

const href = (id: string, slot: number) => `/rematch?study=${id}&line=${slot}`;
const letter = (slot: number) => "ABC"[slot]!;
function action(text: string, run: () => Promise<void>, blocked = () => false) {
  const error = message("", "alert");
  const control = button(text, async () => {
    control.disabled = true;
    control.setAttribute("aria-busy", "true");
    error.textContent = "";
    try { await run(); }
    catch (e) { error.textContent = errorText(e); }
    finally {
      control.removeAttribute("aria-busy");
      control.disabled = blocked();
    }
  });
  const wrap = el("div", control, error);
  wrap.className = "study-action";
  return wrap;
}

export async function playFromGame(owner: Credentials, { gameId, pgnHash, ply }: StudyOrigin) {
  const { id } = await api<{ id: string }>(owner, "", { gameId, pgnHash, ply });
  location.assign(href(id, 0));
}

export function takeTurn(owner: Credentials, origin: StudyOrigin, label = "Take my turn") {
  return action(label, () => playFromGame(owner, origin));
}

export function recentStudies(owner: Credentials) {
  const list = el("div");
  const details = el("details", el("summary", "Saved lines"), list);
  details.className = "study-recent";
  details.ontoggle = async () => {
    if (!details.open) return;
    list.replaceChildren(loadingState());
    try {
      const studies = await api<StudySummary[]>(owner, "");
      list.replaceChildren(...studies.map(s => link(`Move ${s.moveNumber} vs ${s.opponent} · ${s.original[0]}`, href(s.id, 0))));
      if (!studies.length) list.append(el("p", "Open a loss in ", link(vocab.lessons, "/analysis"), " and choose Play from this position."));
    } catch (e) { list.replaceChildren(errorState(e, () => { details.open = false; details.open = true; })); }
  };
  return details;
}

function comparison(view: StudyView, active: number) {
  const panels = el("div");
  panels.className = "study-boards";
  const scrub = el("input");
  scrub.type = "range";
  scrub.min = "0";
  scrub.setAttribute("aria-label", "Moves from the original position");
  const count = el("strong");
  const section = el("section", el("h2", "Compare lines"), el("label", count, scrub), panels);
  section.className = "study-comparison";
  // Opening another line navigates to it. Keep these boards mounted while scrubbing.
  const lines = [view, ...view.lines].flatMap((line, i) => {
    if (!line) return [];
    const stage = new Stage(view.color);
    const result = el("span");
    const moves = el("p");
    const caption = el("figcaption", el("b", i ? "Line " + letter(i - 1) : "Original"), result);
    const figure = el("figure", caption, stage.el, moves);
    if (i === active + 1) figure.setAttribute("aria-current", "true");
    panels.append(figure);
    const frames: { fen: string; from: string; to: string }[] = [];
    let shown = -1;
    const history = () => "moves" in line ? line.moves : line.original;
    const render = (step: number) => {
      const outcome = "moves" in line ? line.result : resultLabel[view.result];
      result.textContent = outcome === "1/2-1/2" ? "½–½" : outcome ?? "In play";
      const all = history();
      const end = Math.min(step, all.length);
      if (shown === end) return;
      // Histories only append. Replay just the new half-moves once per line.
      if (end > frames.length) {
        const board = new Chess(frames.at(-1)?.fen ?? view.fen);
        for (const san of all.slice(frames.length, end)) {
          const { from, to, after } = board.move(san);
          frames.push({ fen: after, from, to });
        }
      }
      const last = frames[end - 1];
      stage.set(last?.fen ?? view.fen);
      if (last) stage.wash(last.from, last.to);
      moves.textContent = all.slice(Math.max(0, end - 5), end).join(" ") || "Start";
      moves.title = all.slice(0, end).join(" ");
      shown = end;
    };
    return [{ history, render }];
  });
  let follow = true;
  scrub.oninput = () => {
    follow = Number(scrub.value) === view.lines[active]?.moves.length;
    draw();
  };
  function draw() {
    scrub.max = String(Math.max(...lines.map(line => line.history().length)));
    if (follow) scrub.value = String(view.lines[active]?.moves.length || 0);
    const step = Number(scrub.value);
    count.textContent = step ? `${step} half-move${step === 1 ? "" : "s"} later` : "Starting position";
    scrub.setAttribute("aria-valuetext", count.textContent);
    for (const line of lines) line.render(step);
  }
  draw();
  return { section, draw };
}

export async function openStudy(owner: Credentials, mount: HTMLElement, id: string, slot: number,
  play: (game: HTMLElement, matchId: string, update: (match: MatchState) => void) => void) {
  if (!/^[a-f0-9]{64}$/.test(id) || !focuses[slot]) throw Error("Invalid study link.");
  mount.replaceChildren(loadingState({ board: true }));
  const path = "/" + id;
  const branch = path + "/" + slot;
  const view = await api<StudyView>(owner, path);
  const line = view.lines[slot];
  if (!line) throw Error("This line hasn’t been started yet.");
  const focus = focuses[slot]!;
  const back = "/analysis?" + new URLSearchParams({ view: "moment", game: view.gameId, ply: String(view.ply), hash: view.pgnHash });
  const header = el("nav", link(`← Move ${view.moveNumber} vs ${view.opponent}`, back), link("Compare lines", "#compare"));
  header.className = "study-nav";
  const switcher = el("nav");
  switcher.className = "study-switch";
  switcher.setAttribute("aria-label", "Play a line");
  for (const [i, row] of view.lines.entries()) {
    if (row) {
      const item = link("Line " + letter(i), href(id, i));
      if (i === slot) item.setAttribute("aria-current", "page");
      switcher.append(item);
    } else {
      switcher.append(action("+ Line " + letter(i), async () => {
        await api(owner, path + "/" + i + "/open", {});
        location.assign(href(id, i));
      }));
    }
  }
  const game = el("div");
  const practice = el("div", game);
  let checkFork: (() => void) | undefined;
  if (view.original.some((san, ply) => ply % 2 && san.startsWith("N") && san.endsWith("+"))) {
    // Keep the optional exercise off the path to restoring a match.
    void import("../lab/nemesis.ts").then(({ savedFork, offerFork }) => {
      checkFork = () => {
        const fork = savedFork(view.fen, view.original, line.moves);
        if (fork) {
          practice.prepend(offerFork(fork));
          checkFork = undefined;
        }
      };
      checkFork();
    }).catch(error => console.warn("Couldn’t load the fork exercise.", error));
  }
  const compare = comparison(view, slot);
  compare.section.id = "compare";
  const notes = el("div");
  notes.className = "coach-log";
  const input = el("textarea");
  input.placeholder = "What did you notice? (optional)";
  input.setAttribute("aria-label", "Note for this position");
  input.maxLength = 500;
  input.rows = 2;
  const inherit = el("div");
  const next = view.lines.indexOf(null);
  const show = (entries: CoachingEntry[]) => {
    if (entries.length && next >= 0) {
      inherit.replaceChildren(action(`Start line ${letter(next)} with these notes`, async () => {
        await api(owner, path + "/" + next + "/open", { inherit: slot });
        location.assign(href(id, next) + "#coach");
      }));
    }
    notes.replaceChildren(...entries.map(entry => el("article",
      el("small", `Line ${letter(entry.slot)} · ${entry.moves.slice(-6).join(" ") || "Starting position"}`),
      ...(entry.prompt ? [el("p", el("b", entry.prompt))] : []), el("p", entry.answer))));
  };
  let waitingForReply = false;
  const analyse = action("Check this position", async () => {
    const note = input.value;
    analyseButton.textContent = "Checking…";
    try {
      const entries = await api<CoachingEntry[]>(owner, branch + "/coach", { note });
      show(entries);
      notes.scrollTop = 0;
      if (input.value === note) input.value = "";
    } finally { analyseButton.textContent = "Check this position"; }
  }, () => waitingForReply);
  const analyseButton = analyse.querySelector("button")!;
  const plan = el("div");
  const coach = el("section", el("h2", `Line ${letter(slot)} · ${focusName[focus]}`), el("p", counters[focus]), input, analyse, notes, inherit, plan);
  coach.className = "study-coach";
  coach.id = "coach";
  async function applyChoice(action: "choose" | "clear") {
    const { selected, active } = await api<StudyView>(owner, branch + "/" + action, {});
    view.selected = selected;
    view.active = active;
    displayChoice();
  }
  function displayChoice() {
    if (view.selected) {
      plan.replaceChildren(message(focusName[view.selected] + (view.active ? " · Active for new Nemesis games" : " · Saved choice")));
      if (view.active && view.selected === focus) plan.append(action("Let Nemesis choose its plan", () => applyChoice("clear")));
      return;
    }
    const choose = action("Use this Nemesis plan", () => applyChoice("choose"));
    const details = el("details", el("summary", "Choose a Nemesis plan"),
      el("p", "Choose one plan per study. It applies to future rematches. Your game history stays unchanged."), choose);
    plan.replaceChildren(line?.moves.length ? details : message("Play a move to unlock this plan."));
  }
  displayChoice();
  const below = el("div", compare.section, coach);
  below.className = "study-tools";
  mount.replaceChildren(header, switcher, practice, below);
  const history = api<CoachingEntry[]>(owner, branch + "/coach");
  play(game, line.matchId, match => {
    if (match.matchId !== line.matchId || match.history.length < line.moves.length ||
      (line.status !== "ongoing" && match.status === "ongoing")) return;
    waitingForReply = match.botThinking;
    analyseButton.disabled = waitingForReply || analyseButton.hasAttribute("aria-busy");
    if (line.moves.length === match.history.length && line.status === match.status) return;
    const first = !line.moves.length && match.history.length;
    line.moves = match.history.map(m => m.san);
    line.status = match.status;
    if (match.result) line.result = match.result;
    checkFork?.();
    if (first) displayChoice();
    compare.draw();
  });
  // An analysis can finish before the initial history request returns.
  try {
    const entries = await history;
    if (!notes.childElementCount) show(entries);
  } catch (e) {
    if (!notes.childElementCount) notes.append(message(errorText(e), "alert"));
  }
}
