import { vocab } from "../vocab.ts";
import { Chess, type Move } from "chess.js";
import type { BlitzPuzzle } from "../../puzzles/blitz.ts";
import { playSound } from "../boardTools.ts";
import { blitzTurn, moveSeconds } from "../../puzzles/blitz-clock.ts";
import { blitzRatings, startOf } from "../../puzzles/skill.ts";
import { LEVEL_FROM } from "../../domain/level.ts";
import { reportUrl } from "../games/copy.ts";
import { ownerJson, PATIENCE_MS, puzzleUnavailable, type Credentials } from "../games/api.ts";
import { Stage, wait, pieceImage, type MoveRef } from "../analysis/shared/stage.ts";
import { PIECE } from "../moveCaption.ts";
import { gameLabel, leadIn, lineBeats, markMove, nextStep, outcome, punish, resultCard } from "./line.ts";
import { mateDiagram } from "./mate.ts";
import { takeTurn } from "../rematch/studies.ts";
import { uiButton } from "../ui/button.ts";
import { errorState, loadingState } from "../ui/state.ts";
import "./blitz.css";

function node<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text = "") {
  const item = document.createElement(tag);
  item.className = className;
  item.textContent = text;
  return item;
}

function roundMix(puzzles: BlitzPuzzle[]) {
  const own = puzzles.filter(p => p.source === "own").length;
  const level = puzzles.filter(p => p.source === "lichess").length;
  const starter = puzzles.length - own - level;
  const parts = [own && `${own} from your games`, level && `${level} at your level`, starter && `${starter} short checkmates`];
  return parts.filter(Boolean).join(" · ");
}

function sourceNote(puzzle: BlitzPuzzle) {
  if (puzzle.source === "own") {
    return `Your ${puzzle.outcome} vs ${puzzle.opponent} · You played ${puzzle.played}${puzzle.pressure ? " with little time left" : ""}.`;
  }
  return puzzle.source === "starter" ? "" : "Lichess puzzle";
}

type OwnPuzzle = Extract<BlitzPuzzle, { source: "own" }>;

function reviewLink(puzzle: OwnPuzzle) {
  if (puzzle.outcome !== "loss") {
    const link = node("a", "review-link", vocab.mistakes);
    link.href = `${reportUrl(puzzle.gameId)}#ply-${puzzle.ply}`;
    return link;
  }
  const link = node("a", "review-link", vocab.lesson);
  link.href = "/analysis?" + new URLSearchParams({
    game: puzzle.gameId, view: "moment", hash: puzzle.pgnHash, ply: String(puzzle.ply),
  });
  return link;
}

async function checkMove(credentials: Credentials, puzzle: BlitzPuzzle, candidate: Move) {
  const response = await fetch(`/api/players/${encodeURIComponent(credentials.player)}/drills/blitz/check`, {
    method: "POST", headers: { authorization: `Bearer ${credentials.token}`, "content-type": "application/json" },
    body: JSON.stringify({ fen: puzzle.fen, solution: puzzle.solution, move: candidate.lan }),
    signal: AbortSignal.timeout(PATIENCE_MS),
  });
  const verdict = await response.json();
  if (!response.ok || typeof verdict.accepted !== "boolean") throw Error();
  return verdict.accepted as boolean;
}

/** The bank decides from these how hard the next puzzles are. A round still ends well without it. */
async function saveAnswers(credentials: Credentials, round: string, results: readonly Result[]) {
  const answers = results.flatMap(({ puzzle, result }) => puzzle.source === "lichess" ? [{ puzzleId: puzzle.puzzleId, clean: result === "correct" }] : []);
  if (!answers.length) return 0;
  try {
    const response = await fetch(`/api/players/${encodeURIComponent(credentials.player)}/drills/blitz`, {
      method: "POST", headers: { authorization: `Bearer ${credentials.token}`, "content-type": "application/json" },
      body: JSON.stringify({ round, answers }), signal: AbortSignal.timeout(5000),
    });
    return response.ok ? (await response.json()).change as number : 0;
  } catch { return 0; }
}

interface Result {
  puzzle: BlitzPuzzle;
  played: Move | null;
  result: "correct" | "miss" | "timeout";
}

export async function openBlitz(mount: HTMLElement, credentials: Credentials) {
  // Replay and load retry replace the control that triggered them.
  const restoreFocus = !!mount.querySelector("button:focus-visible");
  mount.replaceChildren(loadingState({ board: true }));
  let puzzles: BlitzPuzzle[];
  try {
    const pieces = [..."wb"].flatMap(color => [..."pnbrqk"].map(type => pieceImage(color, type).decode()));
    [puzzles] = await Promise.all([ownerJson<BlitzPuzzle[]>(credentials, "drills/blitz"), Promise.all(pieces)]);
    if (!puzzles.length) throw new Error("No positions available.");
  } catch (error) {
    const failed = errorState(error instanceof Error && error.message === puzzleUnavailable
      ? puzzleUnavailable : "Couldn’t load the timed round.", () => void openBlitz(mount, credentials));
    mount.replaceChildren(failed);
    if (restoreFocus && document.activeElement === document.body) failed.querySelector("button")?.focus();
    return;
  }

  const root = node("section", "blitz");
  const board = node("div", "blitz-board");
  const preview = new Stage("white", { coords: true });
  // A separate example keeps the first timed position hidden until the clock starts.
  const example = new Chess("1k6/ppp5/8/8/8/8/5PP1/6KR w - - 0 1");
  const demo = example.move("Rh8#");
  preview.set(demo.after);
  markMove(preview, demo, demo.color);
  preview.el.setAttribute("aria-label", "Example only. The rook gives back-rank mate.");
  board.append(preview.el, node("span", "blitz-example", "Example · Back-rank mate"));
  const clock = node("div", "blitz-clock");
  let duration = moveSeconds(credentials.player);
  const seconds = node("strong", "", duration.toFixed(1));
  seconds.setAttribute("role", "timer");
  seconds.setAttribute("aria-label", "Seconds per move");
  const track = node("div", "blitz-track");
  const fill = node("div", "");
  track.append(fill);
  const turn = node("span", "blitz-turn");
  const settings = node("label", "blitz-duration", "Time per move");
  const select = node("select", "");
  select.setAttribute("aria-label", "Seconds per move");
  for (let i = 1; i <= 60; i++) select.add(new Option(i + "s", String(i), false, i === duration));
  settings.append(select);
  clock.append(seconds, settings, turn, track);
  const panel = node("div", "blitz-panel");
  const status = node("div", "blitz-status");
  status.setAttribute("role", "status");
  const title = node("h2", "", `${puzzles.length} puzzles · One move each`);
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
  const round = crypto.randomUUID();
  // The hardest board of a round follows the player's skill, so it also says how deep the lines go afterwards.
  const level = Math.max(0, ...puzzles.map(p => p.source === "lichess" ? p.rating : 0)) >= blitzRatings(startOf(LEVEL_FROM[2]))[1] ? 2 : 0;
  const source = node("p", "blitz-source");
  if (!puzzles.some(p => p.source === "own")) {
    source.textContent = "Try the ones you miss again without the clock.";
  }
  const record = node("p", "drill-meta");
  function showBest() {
    best = 0;
    try { best = Number(localStorage.getItem(bestKey())) || 0; } catch { /* optional */ }
    record.textContent = best ? `Your best: ${best} of ${puzzles.length}` : "";
  }
  showBest();
  select.onchange = () => {
    duration = Number(select.value);
    seconds.textContent = duration.toFixed(1);
    try { localStorage.setItem("chess-rivet:blitz:seconds:" + encodeURIComponent(credentials.player), select.value); } catch { /* optional */ }
    const tab = document.querySelector('.puzzle-modes a[href="/drills?mode=blitz"] span');
    if (tab) tab.textContent = `Timed · ${duration}s`;
    showBest();
  };
  const keys = node("p", "blitz-keys", "Arrow keys move the cursor. Enter selects. Esc cancels.");
  panel.append(status, button, keys, source, record);
  root.append(clock, board, panel, progress);
  mount.replaceChildren(root);
  if (restoreFocus && document.activeElement === document.body) select.focus();

  let index = 0;
  let solved = 0;
  const results: Result[] = [];
  const compare = node("div", "blitz-compare");
  const line = node("div", "blitz-example-line line-result");
  line.setAttribute("role","group");
  line.setAttribute("aria-label","Puzzle line");
  panel.insertBefore(compare, button);
  panel.insertBefore(line, button);

  function review(stage: Stage, { puzzle, played, result }: Result, reveal = false) {
    const correct = result === "correct";
    const solution = correct && played ? played : new Chess(puzzle.fen).move(puzzle.solution);
    async function display(own: boolean) {
      const current = ++version;
      const active = () => current === version && stage.el.isConnected;
      stage.playable(null);
      const shown = own && played ? played : solution;
      line.replaceChildren();
      if (!own) compare.replaceChildren();
      status.dataset.verdict = correct ? "correct" : own ? "miss" : "solution";
      const heading = correct ? "Correct" : own ? "Miss" : "The answer";
      title.textContent = heading + " · " + shown.san;
      if (stage.fen !== shown.after) {
        stage.set(puzzle.fen);
        await stage.play(shown);
        if (!active()) return;
      }
      hint.textContent = own ? "What do they play now?" : markMove(stage, shown, shown.color);
      try {
        if (own) {
          const better = new Chess(puzzle.fen).move(puzzle.solution).san;
          await punish(stage, credentials, shown, [], active, (heading, text) => {
            title.textContent = heading;
            hint.textContent = text;
          }, () => ({ title: "Miss · " + shown.san, text: better.endsWith("#") ? "But you had a checkmate." : "There is a stronger move." }), level);
          if (!active()) return;
        } else {
          const moves = [shown];
          let rest = puzzle.line?.[0]?.uci === shown.lan ? puzzle.line.slice(1) : [];
          for (;;) {
            const next = await nextStep(credentials, moves, rest, level);
            if (!active() || !next.length) break;
            const move = new Chess(stage.fen).move(next[0]!.uci);
            await wait(255);
            if (!active()) return;
            stage.clear();
            await stage.play(move, true, 205);
            if (!active()) return;
            title.textContent = (move.color === shown.color ? "Follow-up" : "Their reply") + " · " + move.san;
            hint.textContent = markMove(stage, move, shown.color);
            moves.push(move);
            rest = next.slice(1);
          }
          if (!active()) return;
          const payoff = outcome(moves, level);
          // Nobody won anything on a miss or a timeout. Credit the move, not the player.
          title.textContent = heading + " · " + (correct ? payoff.title
            : payoff.title.replace(/^You (win|save)/, (_, verb) => shown.san + " " + verb + "s"));
          hint.textContent = payoff.text;
          resultCard(stage, lineBeats(moves), line, sentence => { hint.textContent = sentence; });
        }
        stage.el.setAttribute("aria-label", title.textContent + ". " + hint.textContent);
      } catch {
        if (!active()) return;
        hint.textContent = "Couldn’t load the reply. Your score is saved for this round.";
        const again = node("button", "control", "Retry line");
        again.onclick = () => void display(own);
        line.replaceChildren(again);
      }
    }
    compare.replaceChildren();
    if (!correct && !reveal) {
      const show = uiButton("Show answer", () => {
        const keyboard = show.matches(":focus-visible");
        void display(false);
        if (keyboard) button.focus();
      }, "quiet");
      compare.append(show);
      if (!played) {
        // Nothing was tried yet, so the answer stays hidden.
        ++version;
        stage.playable(null);
        status.dataset.verdict = "miss";
        title.textContent = "Time’s up";
        hint.textContent = "Try it without the clock, or go on.";
        return;
      }
    }
    return display(!correct && !reveal);
  }

  const retry = node("button", "control", "Try again");
  function focusBoard() {
    board.querySelector<HTMLElement>('.an-key[tabindex="0"]')?.focus({ preventScroll: true });
  }
  function openPractice(i: number) {
    inspect(i, "practice");
    board.scrollIntoView({ block: "nearest" });
    focusBoard();
  }
  function offerRetry(i: number) {
    retry.hidden = false;
    retry.textContent = "Try again";
    retry.onclick = () => openPractice(i);
    tools.replaceChildren(retry);
  }
  const tools = node("div", "blitz-retry");
  panel.insertBefore(tools, button);
  let version = 0;
  function inspect(i: number, mode: "review" | "practice" | "solution" = "review") {
    ++version;
    const item = results[i]!;
    const tab = document.querySelector('.puzzle-modes a[aria-current] span');
    const complete = root.dataset.state === "complete";
    const restoreResult = () => {
      if (tab) tab.textContent = `Timed · ${duration}s`;
      delete root.dataset.practicing;
      counter.textContent = complete ? "Round complete" : `Puzzle ${i + 1} of ${puzzles.length}`;
      button.hidden = false;
    };
    restoreResult();
    const { puzzle } = item;
    const color = new Chess(puzzle.fen).turn();
    const stage = new Stage(color === "w" ? "white" : "black", { coords: true });
    stage.set(puzzle.fen);
    board.replaceChildren(stage.el);
    if (mode !== "practice") review(stage, item, mode === "solution");
    source.textContent = sourceNote(puzzle);
    if (complete) {
      for (const [j, mark] of [...marks.children].entries()) {
        mark.setAttribute("aria-pressed", String(i === j));
        mark.setAttribute("tabindex", i === j ? "0" : "-1");
      }
      for (const row of panel.querySelectorAll<HTMLElement>(".blitz-practice li")) {
        row.classList.toggle("current", row.dataset.puzzle === String(i));
      }
    }
    function resultTools() {
      offerRetry(i);
      if (complete && item.result !== "correct") {
        retry.hidden = !panel.classList.contains("many-misses");
        retry.textContent = `Try puzzle ${i + 1} again`;
      }
      if (complete && puzzle.source === "own") {
        const practice = node("a", "review-link", vocab.practiceThis);
        practice.href = "/drills?" + new URLSearchParams({ moment: puzzle.momentId });
        tools.append(takeTurn(credentials, puzzle, "Play Nemesis"), practice, reviewLink(puzzle));
      }
    }
    const practise = () => {
      const current = ++version;
      const expected = new Chess(puzzle.fen).move(puzzle.solution);
      const returnToReview = (mode: "review" | "solution") => {
        const keyboard = tools.querySelector(":focus-visible");
        inspect(i, mode);
        if (keyboard) focusResult();
      };
      const back = node("button", "control retry-back", complete ? "Back to recap" : "Back to result");
      back.onclick = () => returnToReview("review");
      const clue = node("button", "control retry-clue", "Hint");
      clue.onclick = () => {
        const mate = mateDiagram(new Chess(expected.after));
        if (mate?.backRank) {
          for (const at of mate.marked) stage.ring(at, "played");
          hint.textContent = "Look at the marked pawns. Which way can the king still move?";
          clue.textContent = "Show piece";
          clue.onclick = () => {
            stage.ring(expected.from, "good");
            hint.textContent = `Where can your ${PIECE[expected.piece]} give check?`;
            clue.disabled = true;
          };
          return;
        } else {
          stage.ring(expected.from, "good");
          hint.textContent = "Look for a move with the marked piece.";
        }
        clue.disabled = true;
      };
      tools.replaceChildren(clue, retry, back);
      line.replaceChildren();
      root.dataset.practicing = "true";
      if (tab) tab.textContent = "Timed";
      counter.textContent = "Untimed · Puzzle " + (i + 1);
      button.hidden = true;
      compare.replaceChildren();
      stage.set(puzzle.fen);
      delete status.dataset.verdict;
      title.textContent = color === "w" ? "White to move" : "Black to move";
      hint.textContent = "Play one move. Your score stays the same.";
      stage.el.setAttribute("aria-label", title.textContent);
      retry.hidden = false;
      retry.textContent = "Show answer";
      retry.onclick = () => returnToReview("solution");
      stage.playable({ color, onMove: async move => {
        const keyboard = stage.el.querySelector(":focus-visible");
        stage.playable(null);
        clue.disabled = true;
        stage.clear();
        const made = new Chess(puzzle.fen).move({ from: move.from, to: move.to, promotion: move.promotion ?? "q" });
        void stage.play(made);
        let accepted = made.lan === puzzle.solution || made.san.endsWith("#");
        if (!accepted && !expected.san.endsWith("#")) {
          title.textContent = "Checking your move…";
          try { accepted = await checkMove(credentials, puzzle, made); }
          catch {
            if (current !== version) return;
            practise();
            hint.textContent = "Couldn’t check that move. Try again, or see the answer.";
            if (keyboard) focusBoard();
            return;
          }
        }
        if (current !== version) return;
        restoreResult();
        resultTools();
        review(stage, { puzzle, played: made, result: accepted ? "correct" : "miss" });
        counter.textContent = `Practice · Puzzle ${i + 1}`;
        if (keyboard) focusResult();
      }});
    };
    if (mode === "practice") practise();
    else resultTools();
  }

  function focusResult() {
    const selected = compare.querySelector<HTMLButtonElement>("button");
    const current = marks.querySelector<HTMLButtonElement>('button[aria-pressed="true"]');
    (selected ?? current ?? button).focus();
  }

  function recap() {
    root.dataset.state = "complete";
    const list = node("section", "blitz-practice");
    const rows = node("ul", "");
    list.setAttribute("aria-label", "Try again without the clock");
    list.append(rows);
    root.prepend(progress);
    marks.removeAttribute("aria-hidden");
    marks.setAttribute("role", "toolbar");
    marks.setAttribute("aria-label", "Puzzle results");
    results.forEach(({ result, puzzle }, i) => {
      const mark = marks.children[i]!;
      const jump = node("button", result);
      jump.append(node("span", "", String(i + 1)), mark.textContent ?? "");
      const outcome = result === "timeout" ? "Time out" : result === "miss" ? "Miss" : "Correct";
      jump.setAttribute("aria-label", `See puzzle ${i + 1}, ${outcome}`);
      jump.onclick = () => inspect(i);
      jump.onkeydown = event => {
        const last = results.length - 1;
        const next = { ArrowLeft: Math.max(0, i - 1), ArrowRight: Math.min(last, i + 1), Home: 0, End: last }[event.key];
        if (next === undefined || event.altKey || event.metaKey || event.ctrlKey) return;
        event.preventDefault();
        if (next !== i) {
          inspect(next);
          marks.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus();
        }
      };
      mark.replaceWith(jump);
      if (result === "correct") return;
      const row = node("li", "");
      const label = puzzle.source === "own" ? " vs " + puzzle.opponent : "";
      const again = node("button", "quiet control");
      row.dataset.puzzle = String(i);
      again.textContent = `Try puzzle ${i + 1} again${label}`;
      again.setAttribute("aria-label", `Try puzzle ${i + 1} again`);
      again.onclick = () => openPractice(i);
      row.append(again);
      rows.append(row);
    });
    // Keep the selected retry and Play again ahead of long lists of other misses.
    if (rows.childElementCount > 2) {
      panel.classList.add("many-misses");
      panel.append(list);
    } else if (rows.childElementCount) panel.insertBefore(list, button);
    const first = results.findIndex(item => item.result !== "correct");
    inspect(first < 0 ? results.length - 1 : first);
  }

  async function start() {
    const current = ++version;
    tools.replaceChildren();
    line.replaceChildren();
    compare.replaceChildren();
    const keyboard = button.matches(":focus-visible");
    document.querySelector<HTMLButtonElement>('.board-tools button:first-child[aria-pressed="true"]')?.click();
    button.disabled = true;
    settings.remove();
    keys.remove();
    const puzzle = puzzles[index]!;
    const expected = new Chess(puzzle.fen).move(puzzle.solution);
    const color = new Chess(puzzle.fen).turn();
    const stage = new Stage(color === "w" ? "white" : "black", { coords: true });
    stage.set(puzzle.fen);
    const mark = marks.children[index]!;
    marks.querySelector(".current")?.classList.remove("current");
    mark.className = "current";
    counter.textContent = "Puzzle " + (index + 1) + " of " + puzzles.length;
    delete status.dataset.verdict;
    title.textContent = "Find the best move";
    hint.textContent = keyboard ? keys.textContent : "Play one move on the board.";
    source.textContent = puzzle.source === "own" ? gameLabel(puzzle) : "";
    const pawn = pieceImage(color, "p");
    pawn.className = "blitz-pawn";
    turn.replaceChildren(pawn, color === "w" ? "White to move" : "Black to move");
    seconds.setAttribute("aria-label", "Seconds remaining");
    button.hidden = true;
    root.dataset.state = "playing";
    board.replaceChildren(stage.el);
    clock.classList.remove("urgent");
    fill.style.transform = "scaleX(1)";
    seconds.textContent = duration.toFixed(1);
    root.scrollIntoView({ block: "nearest", behavior: "instant" });
    await leadIn(stage, puzzle.leadIn, true);
    if (current !== version || !stage.el.isConnected) return;
    stage.playable({ color, onMove: answer });
    if (keyboard) focusBoard();
    root.scrollIntoView({ block: "nearest", behavior: "instant" });
    const durationMs = duration * 1000;
    const timer = blitzTurn(puzzle, performance.now(), durationMs);
    const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
    let lastTenth = -1;
    let frame = 0;
    function draw(now: number) {
      const ms = timer.remaining(now);
      const tenth = Math.ceil(ms / 100);
      if (tenth !== lastTenth) {
        seconds.textContent = (tenth / 10).toFixed(1);
        lastTenth = tenth;
      }
      // Keep the deadline exact even when the dial advances in whole seconds.
      const displayMs = reducedMotion.matches ? Math.ceil(ms / 1000) * 1000 : ms;
      fill.style.transform = "scaleX(" + displayMs / durationMs + ")";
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
      const fromKeyboard = stage.el.querySelector(":focus-visible");
      stage.playable(null);
      const { played } = outcome;
      if (played) void stage.play(played);

      if (outcome.result === "miss" && played && !expected.san.endsWith("#")) {
        const candidate = played;
        const check = async () => {
          root.dataset.state = "checking";
          button.hidden = true;
          turn.textContent = "Clock stopped";
          title.textContent = "Checking " + candidate.san + "…";
          hint.textContent = "";
          try {
            finish(await checkMove(credentials, puzzle, candidate) ? "correct" : "miss");
          } catch {
            title.textContent = "Couldn’t check your move";
            hint.textContent = "No point lost. Retry to check this move.";
            button.textContent = "Retry check";
            button.onclick = check;
            button.hidden = false;
            button.disabled = false;
            if (fromKeyboard) button.focus();
          }
        };
        void check();
      } else finish(outcome.result);

      async function finish(result: "correct" | "miss" | "timeout") {
        const correct = result === "correct";

        button.onclick = start;
        playSound(result);
        const item = { puzzle, played, result };
        results.push(item);
        if (correct) solved++;
        mark.className = result + " current";
        mark.textContent = correct ? "✓" : result === "timeout" ? "◷" : "×";
        root.dataset.state = result;
        const playback = review(stage, item);
        source.textContent = sourceNote(puzzle);
        score.textContent = solved + " correct";
        index++;
        if (index === puzzles.length) {
          await playback;
          if (!stage.el.isConnected) return;
          best = Math.max(solved, best);
          try { localStorage.setItem(bestKey(), String(best)); } catch { /* storage disabled */ }
          counter.textContent = "Round complete";
          score.textContent = solved + " / " + index;
          record.textContent = `Your best: ${best} of ${index}`;
          record.prepend(node("span", "", "Results"));
          // Before "Play again" can be pressed, or the next round would not know about this one.
          const change = await saveAnswers(credentials, round, results);
          if (!stage.el.isConnected) return;
          if (change) record.append(change > 0 ? " · The next round is a bit harder" : " · The next round is a bit easier");
          progress.insertBefore(record, marks);
          button.textContent = "Play again";
          recap();
          button.onclick = () => void openBlitz(mount, credentials);
        } else {
          button.textContent = "Next puzzle";
          if (!correct) offerRetry(index - 1);
        }
        button.hidden = false;
        button.disabled = false;
        if (fromKeyboard) {
          const target = marks.querySelector<HTMLButtonElement>('[aria-pressed="true"]') ?? button;
          target.focus({ preventScroll: true });
          target.scrollIntoView({ block: "nearest" });
        }
      }
    }
  }
  button.onclick = start;
}
