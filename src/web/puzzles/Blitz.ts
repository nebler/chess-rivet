import { Chess } from "chess.js";
import type { BlitzPuzzle } from "../../puzzles/blitz.ts";
import { blitzTurn, MOVE_MS } from "../../puzzles/blitz-clock.ts";
import { ownerJson, type Credentials } from "../games/api.ts";
import { Stage, pieceImage, type MoveRef } from "../analysis/shared/stage.ts";
import "./blitz.css";

function node<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text = "") {
  const item = document.createElement(tag);
  item.className = className;
  item.textContent = text;
  return item;
}

export async function openBlitz(mount: HTMLElement, credentials: Credentials) {
  const loading = node("p", "drill-meta", "Setting up Blitz…");
  loading.setAttribute("role", "status");
  mount.replaceChildren(loading);
  let puzzles: BlitzPuzzle[];
  try {
    const pieces = [..."wb"].flatMap(color => [..."pnbrqk"].map(type => pieceImage(color, type).decode()));
    [puzzles] = await Promise.all([ownerJson<BlitzPuzzle[]>(credentials, "drills/blitz"), Promise.all(pieces)]);
    if (!puzzles.length) throw new Error("No positions available.");
  } catch {
    loading.textContent = "Couldn’t load the Blitz round.";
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
  const seconds = node("strong", "", "5.0");
  seconds.setAttribute("role", "timer");
  const track = node("div", "blitz-track");
  const fill = node("div", "");
  track.append(fill);
  const turn = node("span", "", "Seconds per move");
  clock.append(seconds, turn, track);
  const panel = node("div", "blitz-panel");
  const status = node("div", "blitz-status");
  status.setAttribute("role", "status");
  const title = node("h2", "", "Find the best move");
  const hint = node("p", "", "One move per position. Take your time between puzzles.");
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
  const key = "chess-rivet:blitz:v1:" + encodeURIComponent(credentials.player) + ":" + puzzles.length;
  let best = 0;
  try { best = Number(localStorage.getItem(key)) || 0; } catch { /* local scores optional */ }
  const sources = new Set(puzzles.map(p => p.source));
  const source = sources.size > 1 ? "Lichess & starter puzzles" : sources.has("lichess") ? "Lichess puzzles" : "Starter mates";
  const record = node("p", "drill-meta", source + (best ? " · Best " + best + "/" + puzzles.length : ""));
  panel.append(status, button, record);
  root.append(clock, board, panel, progress);
  mount.replaceChildren(root);

  let index = 0;
  let solved = 0;
  let expired = 0;

  function start() {
    button.disabled = true;
    const puzzle = puzzles[index]!;
    const color = new Chess(puzzle.fen).turn();
    const stage = new Stage(color === "w" ? "white" : "black", { coords: true });
    stage.set(puzzle.fen);
    const keyboard = button.matches(":focus-visible");
    const mark = marks.children[index]!;
    mark.className = "current";
    counter.textContent = "Puzzle " + (index + 1) + " of " + puzzles.length;
    title.textContent = "Find the best move";
    hint.textContent = "Play one move on the board.";
    turn.textContent = color === "w" ? "White to move" : "Black to move";
    button.hidden = true;
    root.dataset.state = "playing";
    board.replaceChildren(stage.el);
    stage.playable({ color, onMove: answer });
    if (keyboard) stage.el.querySelector<HTMLElement>('.an-key[tabindex="0"]')?.focus({ preventScroll: true });
    root.scrollIntoView({ block: "nearest", behavior: "instant" });
    const timer = blitzTurn(puzzle, performance.now());
    let frame = 0;
    function draw(now: number) {
      const ms = timer.remaining(now);
      seconds.textContent = (Math.ceil(ms / 100) / 10).toFixed(1);
      fill.style.transform = "scaleX(" + ms / MOVE_MS + ")";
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
      stage.set(puzzle.fen);
      const { result, played } = outcome;
      const correct = result === "correct";
      const solution = correct && played ? played : new Chess(puzzle.fen).move(puzzle.solution);
      if (correct) solved++;
      if (result === "timeout") expired++;
      mark.className = result;
      mark.textContent = correct ? "✓" : result === "timeout" ? "–" : "×";
      stage.wash(solution.from, solution.to);
      stage.arrow(solution.from, solution.to, "good");
      stage.el.setAttribute("aria-label", "Solution " + solution.san + " from " + solution.from + " to " + solution.to);
      root.dataset.state = result;
      title.textContent = correct ? "Correct · " + solution.san : played ? "You played " + played.san : "Time’s up";
      hint.textContent = correct ? "Solved in " + ((MOVE_MS - timer.remaining(now)) / 1000).toFixed(2) + "s" : "Solution · " + solution.san;
      score.textContent = solved + " correct";
      index++;
      if (index === puzzles.length) {
        best = Math.max(solved, best);
        try { localStorage.setItem(key, String(best)); } catch { /* storage disabled */ }
        counter.textContent = "Round complete";
        score.textContent = solved + " / " + index;
        record.textContent = (index - expired - solved) + " missed · " + expired + " timed out · Best " + best + "/" + index;
        button.textContent = "Play again";
        button.onclick = () => void openBlitz(mount, credentials);
      } else {
        button.textContent = "Next puzzle";
      }
      button.hidden = false;
      button.disabled = false;
      if (keyboard) button.focus({ preventScroll: true });
    }
  }
  button.onclick = start;
}
