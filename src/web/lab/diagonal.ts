import { Chess, type Move, type Square } from "chess.js";
import type { GameRecord } from "../../domain/types.ts";
import { Stage, wait } from "../analysis/shared/stage.ts";
import { ownerJson } from "../games/api.ts";
import { button, el, message, moveNumberText } from "../games/dom.ts";
import { PIECE } from "../moveCaption.ts";
import type { Exercise } from "./types.ts";

interface Line {
  capture: Move;
  // Indices into the complete replay, in the order the player rewinds them.
  rewind: [number, number];
  replay: Move[];
}

function between({ from, to }: Move) {
  const dx = to.charCodeAt(0) - from.charCodeAt(0);
  const dy = Number(to[1]) - Number(from[1]);
  const squares: Square[] = [];
  for (let i = 1; i < Math.abs(dx); i++) {
    const file = String.fromCharCode(from.charCodeAt(0) + i * Math.sign(dx));
    squares.push((file + (Number(from[1]) + i * Math.sign(dy))) as Square);
  }
  return squares;
}

function lineAt(history: Move[], end: number): Line | null {
  const capture = history[end]!;
  if (capture.piece !== "b" || !capture.captured) return null;
  const path = between(capture);
  if (path.length < 2) return null;

  // Keep the bishop and its victim fixed. Only use the last exit from each
  // square, and require the second rewind to put both blockers on the board.
  let last: number | undefined;
  for (let i = end - 1; i >= Math.max(0, end - 12); i--) {
    const move = history[i]!;
    if (move.to === capture.from || move.to === capture.to || move.isEnPassant()) break;
    if (move.isKingsideCastle() || move.isQueensideCastle()) {
      const rook = (move.isKingsideCastle() ? "f" : "d") + move.to[1];
      if (rook === capture.to) break;
    }
    if (!path.includes(move.from)) continue;
    if (last !== undefined && move.from === history[last]!.from) continue;
    const before = new Chess(move.before);
    const occupied = path.filter(square => before.get(square));
    if (last === undefined) {
      if (occupied.length !== 1) break;
      last = i;
    } else {
      if (occupied.length !== 2 || !occupied.includes(history[last]!.from)) break;
      return { capture, rewind: [last - i, 0], replay: history.slice(i, end) };
    }
  }
  return null;
}

export function findDiagonal(pgn: string): Line | null {
  if (!pgn || pgn.length > 16_000) return null;
  const chess = new Chess();
  try {
    chess.loadPgn(pgn);
  } catch {
    return null;
  }
  const history = chess.history({ verbose: true });
  for (let i = 0; i < history.length; i++) {
    if (history[i]!.san === "--") break;
    const line = lineAt(history, i);
    if (line) return line;
  }
  return null;
}

export const examples = [
  "1. Nf3 d5 2. g3 Nf6 3. Bg2 e6 4. O-O Be7 5. d3 O-O 6. h3 h6 7. Ne5 d4 8. a4 a5 9. Bxb7",
  "1. e4 b6 2. d3 Nc6 3. Be2 Bb7 4. h3 e6 5. a3 Nd4 6. e5 a6 7. b3 Bxg2",
  "1. d4 e6 2. b3 d6 3. Bb2 Nd7 4. e3 a6 5. d5 g6 6. Bxh8",
];

const side = (move: Move) => move.color === "w" ? "white" : "black";
const number = (move: Move) => moveNumberText(Number(move.before.split(" ")[5]), side(move));
const label = (move: Move) => number(move) + move.san;

export function open({ owner, board, panel, meta }: Exercise) {
  const lines = examples.map(pgn => ({ ...findDiagonal(pgn)!, source: "Practice line" }));
  let index = 0;
  const count = () => { meta.textContent = `${index + 1} of ${lines.length}`; };

  function start() {
    count();
    const { capture, rewind, replay, source } = lines[index]!;
    const first = replay[0]!, last = replay[rewind[0]]!;
    const stage = new Stage(side(capture), { coords: true });
    const title = el("h2"), cue = message(""), actions = el("div"), note = el("p");
    actions.className = "lab-actions";
    note.className = "lab-note";
    const retry = button("Retry", start);
    const focused = board.contains(document.activeElement) || panel.contains(document.activeElement);
    board.replaceChildren(stage.el);
    panel.replaceChildren(title, cue, actions, note);

    function controls(...buttons: HTMLButtonElement[]) {
      buttons[0]!.classList.add("button-primary");
      actions.replaceChildren(...buttons);
    }

    function focusBoard(square?: string) {
      const key = square ? `[data-square="${square}"]` : '[tabindex="0"]';
      stage.el.querySelector<HTMLButtonElement>(`.an-key${key}`)?.focus({ preventScroll: true });
    }

    function ask(step: 0 | 1) {
      const position = step === 0 ? capture : last;
      const answer = step === 0 ? last : first;
      stage.set(position.before);
      title.textContent = step === 0 ? "Which square became empty last?" : "Which square became empty first?";
      cue.textContent = step === 0
        ? `Two pieces blocked the bishop on ${capture.from}. Tap the empty square the last blocker left.`
        : `The ${PIECE[position.piece]} is back on ${position.from}. Tap the square the other piece left.`;
      note.textContent = `${source} · ${step === 0 ? "Before move " + number(position) : "Before " + label(position)}`;
      stage.ring(capture.from, "played");
      if (step) stage.ring(position.from, "good");
      stage.pickSquare(title.textContent + " Arrow keys move, Enter or Space selects.", square => {
        if (square !== answer.from) {
          stage.cue(square);
          cue.textContent = !step && square === first.from
            ? `${square} became empty earlier. Find the one that came last.`
            : `Try another empty square on the ${capture.from} bishop’s diagonal.`;
          return;
        }
        if (step === 0) {
          ask(1);
          focusBoard(square);
        } else {
          review(0);
        }
      });
      const hint = button("Hint", () => {
        stage.cue(answer.to);
        cue.textContent = `${answer.color === "w" ? "White" : "Black"} moved a ${PIECE[answer.piece]} to ${answer.to}. Where did it start?`;
      });
      actions.replaceChildren(hint, button("Step through", () => review(0)), ...(step ? [retry] : []));
      if (!step) {
        const watch = button("Watch the moves", watchMoves);
        watch.classList.add("button-primary");
        actions.prepend(watch);
      }
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    // A static position alone cannot tell the player which blocker left first.
    // Let them watch the real sequence, then reconstruct it without the capture.
    function watchMoves() {
      stage.playable(null);
      stage.set(first.before);
      title.textContent = "Watch the diagonal";
      cue.textContent = `Follow the bishop on ${capture.from}. Which two pieces move out of its way?`;
      stage.ring(capture.from, "played");
      const finish = () => {
        clearTimeout(timer);
        ask(0);
        focusBoard();
      };
      const stop = button("Stop", finish);
      actions.replaceChildren(stop);
      stop.focus({ preventScroll: true });
      note.textContent = `${source} · ${replay.length} moves`;
      let ply = 0;
      function advance() {
        const move = replay[ply++];
        if (!move) return finish();
        void stage.play(move);
        note.textContent = `${source} · ${label(move)}`;
        timer = setTimeout(advance, 850);
      }
      timer = setTimeout(advance, 1100);
    }

    function review(ply: number, auto = false) {
      clearTimeout(timer);
      stage.playable(null);
      stage.clear();
      const previous = replay[ply - 1];
      const position = replay[ply] ?? capture;
      if (previous && stage.fen === previous.before) {
        void stage.play(previous);
      } else {
        stage.set(position.before);
        if (previous) stage.wash(previous.from, previous.to);
      }
      note.textContent = `${source} · ${ply} of ${replay.length} moves`;
      if (ply === replay.length) {
        findCapture();
        return;
      }
      if (!previous) {
        title.textContent = "Both blockers are back";
        cue.textContent = `Watch ${first.from} and ${last.from} as the moves play out.`;
        for (const i of rewind) stage.ring(replay[i]!.from, "good");
      } else {
        title.textContent = label(previous);
        cue.textContent = previous === first || previous === last
          ? `The ${PIECE[previous.piece]} left ${previous.from}. ${previous === first ? "One blocker remains." : "The diagonal is open."}`
          : `Follow the bishop on ${capture.from}.`;
      }
      if (auto) {
        controls(button("Pause", () => review(ply)));
        timer = setTimeout(() => review(ply + 1, true), 1050);
      } else {
        const back = button("Back", () => review(ply - 1));
        back.disabled = ply === 0;
        controls(button("Step forward", () => review(ply + 1)), back,
          button(ply ? "Continue" : "Replay", () => review(ply + 1, true)), retry);
      }
      actions.querySelector("button")?.focus({ preventScroll: true });
    }

    function findCapture(from: string = capture.from) {
      title.textContent = "Find the capture";
      cue.textContent = `Play the ${capture.from} bishop’s capture through ${first.from} and ${last.from}.`;
      note.textContent = `${source} · After ${label(replay.at(-1)!)}`;
      actions.replaceChildren(button("Back", () => review(replay.length - 1)), retry);
      stage.playable({ color: capture.color, onMove(move) {
        if (move.from !== capture.from || move.to !== capture.to) {
          // A legal drag already moved the image. Restore the unanswered position.
          stage.set(capture.before);
          findCapture(move.from);
          cue.textContent = "That move is legal. Try the bishop capture along the diagonal you rebuilt.";
          return;
        }
        stage.playable(null);
        void stage.play(capture);
        stage.trace(capture.from, capture.to);
        title.textContent = label(capture);
        cue.textContent = `${label(first)} and ${label(last)} opened the line to ${capture.to}.`;
        note.textContent = source;
        const next = button("Next example", () => {
          index = (index + 1) % lines.length;
          start();
        });
        controls(next, retry);
        next.focus({ preventScroll: true });
      } });
      focusBoard(from);
    }

    ask(0);
    if (focused) focusBoard();
  }

  start();
  // Never wait on the network to start the exercise, or change the current line.
  void ownerJson<{ games: GameRecord[] }>(owner, "games?limit=16").then(async ({ games }) => {
    for (const game of games.slice(0, 16)) {
      await wait(0);
      const line = findDiagonal(game.pgn);
      if (!line || lines.some(item => item.capture.before === line.capture.before)) continue;
      lines.push({ ...line, source: game.opponent ? `Game vs ${game.opponent}` : "From your games" });
      count();
      if (lines.length === examples.length + 2) break;
    }
  }).catch(() => { /* The practice lines work offline. */ });
}
