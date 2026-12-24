import { advance, day, names, phase, speed, tick, type Session } from "./clock.ts";
import { el, link } from "../games/dom.ts";
import { uiButton } from "../ui/button.ts";
import type { Credentials } from "../games/api.ts";
import { loadBook, saveBook } from "./sync.ts";
import type { RecordBook } from "./record.ts";
import "./session.css";

export function markPractice(book: RecordBook) {
  const today = day();
  if (!book.days.includes(today)) book.days.push(today);
}

export function clockText(ms: number) {
  const seconds = Math.ceil(ms / 1000);
  return Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
}

/** Save remaining active time, not a deadline. Time away from the tab costs nothing. */
export function sessionBar(player: string, book: RecordBook, onChange?: () => void) {
  const s = book.session!;
  const save = () => saveBook(player, book);
  const name = onChange ? el("strong") : link("", "/today"), clock = el("time"), total = el("span");
  const pause = uiButton("Pause", () => {
    update();
    s.paused = !s.paused;
    paint();
    save();
  }, "quiet");
  const skip = uiButton("Skip", () => next(), "quiet");
  const bar = el("section", name, clock, total, pause, skip);
  bar.className = "today-bar";
  bar.setAttribute("aria-label", "Session controls");
  const main = document.querySelector("main")!;
  main.before(bar);
  const other = !onChange;
  // The clock belongs to the step's own page. Looking something up elsewhere costs no time and never throws you out.
  const away = other && !(location.pathname === "/rematch" ? ["play", "loss"] : location.pathname === "/drills" ? ["guide"] : [])
    .includes(phase(s)!);
  // The game or replay on this page is over: its last position stays until the player moves on.
  let ended = false;
  let last = performance.now(), saved = 0;
  function paint() {
    const step = phase(s);
    if (!step) return;
    name.textContent = names[step];
    if (away) {
      name.textContent = "Back to your session";
      bar.replaceChildren(name);
      return;
    }
    if (other) name.setAttribute("aria-label", names[step] + " · Back to Today");
    if (ended) {
      bar.replaceChildren(el("strong", step === "loss" ? "Replay over" : "Game over"),
        uiButton(step === "loss" ? "Next" : "Wrap up", next, "primary"));
      return;
    }
    clock.textContent = clockText(s.left);
    clock.setAttribute("aria-label", clock.textContent + " left in " + names[step]);
    const remaining = s.blocks.slice(s.index + 1).reduce((n,b) => n + b.duration, s.left);
    total.textContent = clockText(remaining) + " left today";
    skip.textContent = step === "wrap" ? "Finish" : "Skip";
    pause.textContent = s.paused ? "Resume" : "Pause";
    main.inert = s.paused;
    bar.dataset.paused = String(s.paused);
    bar.style.setProperty("--elapsed", (1 - s.left / s.blocks[s.index]!.duration) * 100 + "%");
  }
  function next() {
    if (!phase(s)) return;
    if (phase(s) === "warm" && speed(s)) book.scores[day(s.started)] = speed(s)!;
    advance(s);
    last = performance.now();
    main.inert = false;
    if (!phase(s)) {
      book.since = s.started;
      delete book.session;
      stop();
    }
    save();
    if (onChange) { paint(); onChange(); }
    else { stop(); location.assign("/today"); }
  }
  function end() { ended = true; paint(); save(); }
  function update() {
    if (away || ended) return;
    const now = performance.now();
    // A slow engine should neither consume thinking time nor lose a
    // submitted move when the block ends while grading.
    if (!document.hidden && !main.querySelector('.today-prompt[aria-busy], #app.today > .ui-state[data-state="loading"]')) tick(s, now - last);
    last = now;
    if (!s.left && !s.paused && phase(s)) {
      // Do not navigate away from an unfinished live game or resign for the player.
      if (other || phase(s) === "play" && s.matchId || phase(s) === "loss" && s.study) {
        if (clock.textContent !== "0:00") { paint(); save(); }
        skip.textContent = phase(s) === "play" ? "Wrap up" : "Next";
        clock.textContent = "0:00";
        total.textContent = phase(s) === "guide" ? "Finish when you’re ready" : "Finish your game";
        return;
      }
      next();
      return;
    }
    paint();
    if (now - saved > 5000 && !document.hidden && !s.paused) { save(); saved = now; }
  }
  const timer = window.setInterval(update, 250);
  const visible = () => { last = performance.now(); if (document.hidden) save(); };
  function conflict() {
    stop();
    main.inert = true;
    bar.replaceChildren(el("strong", "Session changed on another device"), uiButton("Reload", () => location.reload()));
    main.before(bar);
  }
  window.addEventListener("today:conflict", conflict);
  function stop() {
    window.removeEventListener("today:conflict", conflict);
    clearInterval(timer);
    bar.remove();
    document.removeEventListener("visibilitychange", visible);
    window.removeEventListener("pagehide", save);
  }
  window.addEventListener("pagehide", save);
  document.addEventListener("visibilitychange", visible);
  paint();
  return { next, save, stop, end };
}

export async function resumeSessionBar(credentials: Credentials) {
  const { player } = credentials;
  const book = await loadBook(credentials);
  const s = book.session;
  if (!s || !phase(s)) return;
  const bar = sessionBar(player, book);
  if (location.pathname !== "/rematch") return;
  if (phase(s) === "loss" && /^\?study=[\w-]+&line=[012]$/.test(location.search)) {
    s.study = location.pathname + location.search;
    bar.save();
  }
  window.addEventListener("today:started", e => {
    if (phase(s) !== "play") return;
    s.matchId = (e as CustomEvent<{ matchId: string }>).detail.matchId;
    bar.save();
  });
  window.addEventListener("today:finished", e => {
    if (phase(s) !== "play") return;
    markPractice(book);
    s.finishedGame = (e as CustomEvent<{ gameId: string }>).detail.gameId;
    bar.end();
  });
  window.addEventListener("today:study-finished", () => {
    if (!s.study || phase(s) !== "loss") return;
    markPractice(book);
    bar.end();
  });
}
