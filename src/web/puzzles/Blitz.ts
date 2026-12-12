import { Chess } from "chess.js";
import { motifLabel } from "../../domain/motifs.ts";
import { MAX_LEVEL, MIN_LEVEL, START_LEVEL, nextLevel } from "../../puzzles/blitz-level.ts";
import type { BlitzPuzzle } from "../../puzzles/blitz.ts";
import { playSound } from "../boardTools.ts";
import { blitzTurn, moveSeconds } from "../../puzzles/blitz-clock.ts";
import { ownerJson, puzzleUnavailable, type Credentials } from "../games/api.ts";
import { Stage, pieceImage, type MoveRef } from "../analysis/shared/stage.ts";
import { moveCaption } from "../moveCaption.ts";
import "./blitz.css";

function node<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text = "") {
  const item = document.createElement(tag);
  item.className = className;
  item.textContent = text;
  return item;
}

function roundMix(puzzles: BlitzPuzzle[]) {
  const own = puzzles.filter(p => p.source === "own").length;
  const matched = puzzles.filter(p => p.source === "lichess" && p.match).length;
  const general = puzzles.filter(p => p.source === "lichess" && !p.match).length;
  const starter = puzzles.length - own - matched - general;
  const parts = [own && `${own} from your Blitz losses`, matched && `${matched} on recurring themes`,
    general && `${general} random tactics`, starter && `${starter} starter mates`];
  return parts.filter(Boolean).join(" · ");
}

function sourceNote(puzzle: BlitzPuzzle) {
  if (puzzle.source === "own") {
    return `Your Blitz loss vs ${puzzle.opponent} · In that game you played ${puzzle.played} on move ${puzzle.moveNumber}${puzzle.pressure ? " under time pressure" : ""}.`;
  }
  if (puzzle.source === "starter") return "Starter puzzle · Mate in one";
  const { match } = puzzle;
  const reason = match
    ? `${motifLabel(match.theme)} in ${match.games} of your recent ${match.group === "blitz" ? "Blitz" : "Rapid"} games`
    : "Random tactic";
  return `Lichess ${puzzle.rating} · ${reason}`;
}

type OwnPuzzle = Extract<BlitzPuzzle, { source: "own" }>;

function analysisLink(puzzle: OwnPuzzle) {
  const link = node("a", "review-link", "Analyse");
  link.href = "/analysis?" + new URLSearchParams({
    game: puzzle.gameId, view: "moment", hash: puzzle.pgnHash, ply: String(puzzle.ply),
  });
  return link;
}

function practiceList(missed: OwnPuzzle[]) {
  const section = node("section", "blitz-practice");
  const list = node("ul", "");
  section.append(node("h3", "", "Practise without the clock"), list);
  for (const puzzle of missed) {
    const item = node("li", "");
    const label = `vs ${puzzle.opponent} · Move ${puzzle.moveNumber}`;
    const link = node("a", "review-link", "Practise");
    link.href = "/drills?" + new URLSearchParams({ moment: puzzle.momentId });
    const analysis = analysisLink(puzzle);
    link.setAttribute("aria-label", "Practise " + label);
    analysis.setAttribute("aria-label", "Analyse " + label);
    item.append(node("span", "", label), link, analysis);
    list.append(item);
  }
  return section;
}

export async function openBlitz(mount: HTMLElement, credentials: Credentials) {
  const levelKey = "chess-rivet:blitz:level:" + encodeURIComponent(credentials.player);
  let level = START_LEVEL;
  try {
    const saved = Number(localStorage.getItem(levelKey));
    if (Number.isInteger(saved) && saved >= MIN_LEVEL && saved <= MAX_LEVEL) level = saved;
  } catch { /* use the default when browser storage is disabled */ }
  const loading = node("p", "drill-meta", "Setting up Blitz…");
  loading.setAttribute("role", "status");
  mount.replaceChildren(loading);
  let puzzles: BlitzPuzzle[];
  try {
    const pieces = [..."wb"].flatMap(color => [..."pnbrqk"].map(type => pieceImage(color, type).decode()));
    [puzzles] = await Promise.all([ownerJson<BlitzPuzzle[]>(credentials, `drills/blitz?level=${level}`), Promise.all(pieces)]);
    if (!puzzles.length) throw new Error("No positions available.");
  } catch (error) {
    loading.textContent = error instanceof Error && error.message === puzzleUnavailable
      ? puzzleUnavailable : "Couldn’t load the Blitz round.";
    const retry = node("button", "control", "Retry");
    retry.onclick = () => void openBlitz(mount, credentials);
    mount.append(retry);
    return;
  }

  const root = node("section", "blitz");
  const board = node("div", "blitz-board");
  const preview = new Stage("white");
  preview.set(new Chess().fen());
  board.append(preview.el);
  const clock = node("div", "blitz-clock");
  let duration = moveSeconds(credentials.player);
  const seconds = node("strong", "", duration.toFixed(1));
  seconds.setAttribute("role", "timer");
  const track = node("div", "blitz-track");
  const fill = node("div", "");
  track.append(fill);
  const turn = node("span", "");
  const settings = node("label", "blitz-duration", "Time per move");
  const select = node("select", "");
  select.setAttribute("aria-label", "Seconds per move");
  for (let i = 1; i <= 60; i++) select.add(new Option(i + "s", String(i), false, i === duration));
  settings.append(select);
  clock.append(seconds, settings, turn, track);
  const panel = node("div", "blitz-panel");
  const status = node("div", "blitz-status");
  status.setAttribute("role", "status");
  const title = node("h2", "", "Find the best move");
  const hint = node("p", "", roundMix(puzzles));
  status.append(title, hint);
  const button = node("button", "button-primary", "Start round");
  button.type = "button";
  const progress = node("div", "blitz-progress");
  const counter = node("span", "", puzzles.length + " puzzles");
  const score = node("strong", "", "0 correct");
  const marks = node("div", "blitz-marks");
  marks.setAttribute("aria-hidden", "true");
  for (const _ of puzzles) marks.append(node("i", ""));
  progress.append(counter, score, marks);
  const baseKey = "chess-rivet:blitz:v1:" + encodeURIComponent(credentials.player) + ":" + puzzles.length;
  let best = 0;
  const bestKey = () => duration === 5 ? baseKey : baseKey + ":" + duration;
  const adaptive = puzzles.some(p => p.source === "lichess");
  const source = node("p", "blitz-source");
  if (!puzzles.some(p => p.source === "own")) {
    source.textContent = "Your Blitz positions appear once a rated loss has a playable lesson.";
  }
  const record = node("p", "drill-meta");
  function showBest() {
    best = 0;
    try { best = Number(localStorage.getItem(bestKey())) || 0; } catch { /* optional */ }
    record.textContent = [adaptive && `Puzzle target ${level}`, best && `Best ${best}/${puzzles.length}`].filter(Boolean).join(" · ");
  }
  showBest();
  select.onchange = () => {
    duration = Number(select.value);
    seconds.textContent = duration.toFixed(1);
    try { localStorage.setItem("chess-rivet:blitz:seconds:" + encodeURIComponent(credentials.player), select.value); } catch { /* optional */ }
    const tab = document.querySelector('.puzzle-modes a[href="/drills?mode=blitz"]');
    if (tab) tab.textContent = `Blitz · ${duration}s`;
    showBest();
  };
  panel.append(status, button, source, record);
  root.append(clock, board, panel, progress);
  mount.replaceChildren(root);

  let index = 0;
  let solved = 0;
  let expired = 0;
  const missed: OwnPuzzle[] = [];

  function start() {
    const keyboard = button.matches(":focus-visible");
    document.querySelector<HTMLButtonElement>('.board-tools button:first-child[aria-pressed="true"]')?.click();
    button.disabled = true;
    settings.remove();
    const puzzle = puzzles[index]!;
    const expected = new Chess(puzzle.fen).move(puzzle.solution);
    const color = new Chess(puzzle.fen).turn();
    const stage = new Stage(color === "w" ? "white" : "black", { coords: true });
    stage.set(puzzle.fen);
    const mark = marks.children[index]!;
    mark.className = "current";
    counter.textContent = "Puzzle " + (index + 1) + " of " + puzzles.length;
    title.textContent = "Find the best move";
    hint.textContent = "Play one move on the board.";
    source.textContent = "";
    turn.textContent = color === "w" ? "White to move" : "Black to move";
    button.hidden = true;
    root.dataset.state = "playing";
    board.replaceChildren(stage.el);
    stage.playable({ color, onMove: answer });
    if (keyboard) stage.el.querySelector<HTMLElement>('.an-key[tabindex="0"]')?.focus({ preventScroll: true });
    root.scrollIntoView({ block: "nearest", behavior: "instant" });
    const durationMs = duration * 1000;
    const timer = blitzTurn(puzzle, performance.now(), durationMs);
    let lastTenth = -1;
    let frame = 0;
    function draw(now: number) {
      const ms = timer.remaining(now);
      const tenth = Math.ceil(ms / 100);
      if (tenth !== lastTenth) {
        seconds.textContent = (tenth / 10).toFixed(1);
        lastTenth = tenth;
      }
      fill.style.transform = "scaleX(" + ms / durationMs + ")";
      clock.classList.toggle("urgent", ms <= 1500);
    }
    function tick() {
      const now = performance.now();
      if (!timer.remaining(now)) { answer(); return; }
      draw(now);
      frame = requestAnimationFrame(tick);
    }
    tick();

    function answer(move?: MoveRef) {
      const now = performance.now();
      const outcome = timer.submit(now, move && move.from + move.to + (move.promotion ?? ""));
      if (!outcome) return;
      cancelAnimationFrame(frame);
      draw(now);
      stage.playable(null);
      const { played } = outcome;
      if (played) void stage.play(played);
      if (outcome.result === "miss" && played && !expected.san.endsWith("#")) {
        const candidate = played;
        const check = async () => {
          root.dataset.state = "checking";
          button.hidden = true;
          title.textContent = "Checking " + candidate.san + "…";
          hint.textContent = "Clock stopped";
          try {
            const response = await fetch(`/api/players/${encodeURIComponent(credentials.player)}/drills/blitz/check`, {
              method: "POST", headers: { authorization: `Bearer ${credentials.token}`, "content-type": "application/json" },
              body: JSON.stringify({ fen: puzzle.fen, solution: puzzle.solution, move: candidate.lan }),
              signal: AbortSignal.timeout(10_000),
            });
            const verdict = await response.json();
            if (!response.ok || typeof verdict.accepted !== "boolean") throw Error();
            finish(verdict.accepted ? "correct" : "miss");
          } catch {
            title.textContent = "Couldn’t check your move";
            hint.textContent = "Clock stopped · No point lost";
            button.textContent = "Retry check";
            button.onclick = check;
            button.hidden = false;
            button.disabled = false;
          }
        };
        void check();
      } else finish(outcome.result);

      function finish(result: "correct" | "miss" | "timeout") {
        const correct = result === "correct";
        if (!correct) stage.set(puzzle.fen);
        button.onclick = start;
        playSound(result);
        const solution = correct && played ? played : expected;
        if (correct) solved++;
        if (result === "timeout") expired++;
        mark.className = result;
        mark.textContent = correct ? "✓" : result === "timeout" ? "–" : "×";
        stage.wash(solution.from, solution.to);
        stage.arrow(solution.from, solution.to, "good");
        let label = `Solution ${solution.san} from ${solution.from} to ${solution.to}`;
        if (result === "miss" && played) {
          stage.arrow(played.from, played.to, "threat", { thin: true });
          label = `Your answer was ${played.san} from ${played.from} to ${played.to}. ${label}`;
        }
        stage.el.setAttribute("aria-label", label);
        root.dataset.state = result;
        title.textContent = correct ? "Correct · " + solution.san : played ? "Your answer · " + played.san : "Time’s up";
        const elapsed = ((durationMs - timer.remaining(now)) / 1000).toFixed(2) + "s";
        hint.textContent = correct ? (played?.lan !== puzzle.solution
          ? `Also works · Puzzle line ${expected.san} · ${elapsed}` : "Solved in " + elapsed)
          : "Solution · " + solution.san + ". " + moveCaption(solution, color);
        source.textContent = sourceNote(puzzle);
        if (!correct && puzzle.source === "own") missed.push(puzzle);
        score.textContent = solved + " correct";
        index++;
        if (index === puzzles.length) {
          best = Math.max(solved, best);
          const next = nextLevel(level, solved);
          let adjustment = "";
          try {
            localStorage.setItem(bestKey(), String(best));
            if (adaptive) {
              localStorage.setItem(levelKey, String(next));
              if (level !== next) adjustment = ` · Next target ${next}`;
            }
          } catch { /* storage disabled */ }
          counter.textContent = "Round complete";
          score.textContent = solved + " / " + index;
          record.textContent = (index - expired - solved) + " missed · " + expired + " timed out · Best " + best + "/" + index + adjustment;
          button.textContent = "Play again";
          if (missed.length) panel.append(practiceList(missed));
          button.onclick = () => void openBlitz(mount, credentials);
        } else {
          button.textContent = "Next puzzle";
        }
        button.hidden = false;
        button.disabled = false;
        if (keyboard) button.focus({ preventScroll: true });
      }
    }
  }
  button.onclick = start;
}
