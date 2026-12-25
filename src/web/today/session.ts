import { advance, day, names, phase, redistribute, tick, type Session } from "./clock.ts";
import { el, link } from "../games/dom.ts";
import { uiButton } from "../ui/button.ts";
import type { Credentials } from "../games/api.ts";
import { loadBook, saveBook } from "./sync.ts";
import { finish, type RecordBook } from "./record.ts";
import "./session.css";

export function markPractice(book: RecordBook) {
  const today = day();
  if (!book.days.includes(today)) book.days.push(today);
}

export function clockText(ms: number) {
  const seconds = Math.ceil(ms / 1000);
  return Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
}

/** A game to practise an opening. It is played next to the session, not as its last step. */
const extraGame = () => new URLSearchParams(location.search).has("opening");

/** An opening line, asked from memory or shown. */
const onLine = () => location.pathname === "/drills" && new URLSearchParams(location.search).has("learn");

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
  const skip = uiButton("Next step", () => next(), "quiet");
  const bar = el("section", name, clock, total, pause, skip);
  bar.className = "today-bar";
  bar.setAttribute("aria-label", "Session controls");
  const main = document.querySelector("main")!;
  main.before(bar);
  const other = !onChange;
  // The clock belongs to the step's own page. Looking something up elsewhere costs no time and never throws you out.
  const away = other && !(phase(s) === "line" ? onLine() : location.pathname === "/rematch" && !extraGame() && ["play", "loss"].includes(phase(s)!));
  // The game or replay on this page is over: its last position stays until the player moves on.
  let ended = false;
  // The time of this step is up. The board on screen stays until the player is done with it.
  let over = false;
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
      bar.replaceChildren(el("strong", step === "loss" ? "Replay over" : step === "line" ? "Line done" : "Game over"),
        uiButton(step === "play" ? "Wrap up" : "Next step", next, "primary"));
      return;
    }
    if (!other && !s.left) {
      if (over) return;
      over = true;
      const note = el("em", "Time’s up. Finish this one.");
      bar.replaceChildren(name, note, uiButton("Next step", next, "quiet"));
      save();
      return;
    }
    if (over) bar.replaceChildren(name, clock, total, pause, skip);
    over = false;
    clock.textContent = clockText(s.left);
    clock.setAttribute("aria-label", clock.textContent + " left in " + names[step]);
    const remaining = s.blocks.slice(s.index + 1).reduce((n,b) => n + b.duration, s.left);
    total.textContent = clockText(remaining) + " left today";
    skip.textContent = s.index < s.blocks.length - 1 ? "Next step" : "End session";
    pause.textContent = s.paused ? "Resume" : "Pause";
    main.inert = s.paused;
    bar.dataset.paused = String(s.paused);
    bar.style.setProperty("--elapsed", (1 - s.left / s.blocks[s.index]!.duration) * 100 + "%");
  }
  function next() {
    if (!phase(s)) return;
    // A loss that was solved quickly, or a line that was known, leaves its time to the game.
    if (phase(s) === "loss" && s.lessonDone || phase(s) === "line" && s.lines) redistribute(s);
    advance(s);
    last = performance.now();
    main.inert = false;
    if (!phase(s)) {
      finish(book);
      stop();
    }
    save();
    if (onChange) { paint(); onChange(); }
    else { stop(); location.assign(phase(s) === "play" ? "/rematch" : "/today"); }
  }
  /** Another game started from the result screen, so there is one to finish again. */
  function again() {
    if (!ended) return;
    ended = false;
    last = performance.now();
    bar.replaceChildren(name, clock, total, pause, skip);
    paint();
  }
  function end() {
    ended = true;
    paint();
    save();
    // On a phone the last tap was under the board, and the result stands above it.
    scrollTo({ top: 0, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  }
  function update() {
    if (away || ended) return;
    const now = performance.now();
    // A gap means the phone or laptop slept. A slow engine should neither consume thinking time nor lose a
    // submitted move when the block ends while grading.
    if (!document.hidden && !main.querySelector('.today-prompt[aria-busy], #app.today > .ui-state[data-state="loading"]')) tick(s, Math.min(1000, now - last));
    last = now;
    if (!s.left && !s.paused && phase(s)) {
      // The clock never takes a board away: not a live game, and not a puzzle in the middle of a thought.
      if (!other) { paint(); return; }
      if (clock.textContent !== "0:00") { paint(); save(); }
      skip.textContent = phase(s) === "play" ? "Wrap up" : "Next step";
      clock.textContent = "0:00";
      total.textContent = phase(s) === "line" ? "Finish this line" : "Finish your game";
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
    bar.replaceChildren(el("strong", "You went on in another window"), uiButton("Go on here", () => location.reload()));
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
  return { next, save, stop, end, again };
}

export async function resumeSessionBar(credentials: Credentials) {
  const { player } = credentials;
  const book = await loadBook(credentials);
  const s = book.session;
  if (!s || !phase(s)) return;
  // On another phone or computer this page doesn't know the game yet.
  if (location.pathname === "/rematch" && !extraGame() && phase(s) === "play" && s.matchId) {
    try { sessionStorage.setItem("chess-rivet:rematch:" + player, s.matchId); } catch { /* Browser storage disabled. */ }
  }
  const bar = sessionBar(player, book);
  if (phase(s) === "line") window.addEventListener("today:line-finished", e => {
    s.lines = (s.lines ?? 0) + 1;
    markPractice(book);
    // Another one is due: it is offered on the page.
    if ((e as CustomEvent<{ left: number }>).detail.left) bar.save(); else bar.end();
  });
  if (location.pathname !== "/rematch" || extraGame()) return;
  if (phase(s) === "loss" && /^\?study=[\w-]+&line=[012]$/.test(location.search)) {
    s.study = location.pathname + location.search;
    bar.save();
  }
  window.addEventListener("today:started", e => {
    if (phase(s) !== "play") return;
    s.matchId = (e as CustomEvent<{ matchId: string }>).detail.matchId;
    bar.again();
    bar.save();
  });
  // Reloaded on the result screen. The way on is still there.
  if (phase(s) === "play" && s.finishedGame && s.finishedGame === "rematch:" + s.matchId) bar.end();
  window.addEventListener("today:finished", e => {
    if (phase(s) !== "play") return;
    markPractice(book);
    const { gameId, played } = (e as CustomEvent<{ gameId: string; played: boolean }>).detail;
    // A second game given up before the first move does not replace the one that was played.
    if (played || !s.finishedGame) s.finishedGame = gameId;
    bar.end();
  });
  window.addEventListener("today:study-finished", () => {
    if (!s.study || phase(s) !== "loss") return;
    markPractice(book);
    bar.end();
  });
}
