import { Chess, type Move } from "chess.js";
import type { Color } from "../../domain/types.ts";
import type { Credentials } from "../games/api.ts";
import type { MoveRef, Stage } from "../analysis/shared/stage.ts";
import type { BoardFrame } from "../ui/board-frame.ts";
import { button, el } from "../games/dom.ts";
import { block } from "./ui.ts";
import { positionSearch } from "./search.ts";
import "./explore.css";

export function explorer(credentials: Credentials, stage: Stage, owner: Color, meter: BoardFrame["evaluate"],
    text: HTMLElement, previous: HTMLButtonElement, next: HTMLButtonElement,
    protectedPosition: (fen: string) => boolean, start: (label: string) => void, back: () => void) {
  const search = positionSearch(credentials);
  let moves: Move[] = [];
  let cursor = 0;
  const exit = button("Back to game", back);
  const trail = block("trail");
  const lines = block("lines");
  const heading = el("h2", "Explore");
  const turn = el("span");
  const panel = block("explore", block("explore-head", heading, turn, exit), trail, lines);

  function enable() {
    search.cancel();
    const chess = new Chess(stage.fen);
    stage.playable(chess.isGameOver() ? null : { color: chess.turn(), onMove: play });
  }

  function evaluate() {
    // At the start of the game or on a preview line there is no saved evalAfter.
    meter("pending");
    search.analyse(stage.fen, result => {
      if (result) meter(owner === "white" ? result.white : 100 - result.white, result.eval.replace("M0", "#"));
      else meter(null);
    });
  }

  function play(move: MoveRef | string, continuation: readonly string[] = []) {
    const chess = new Chess(stage.fen);
    const step = chess.move(move);
    // A suggested line plays its first move immediately. Step through the
    // rest with the same buttons, or branch again from any breadcrumb.
    moves.splice(cursor, moves.length - cursor, step, ...continuation.map(san => chess.move(san)));
    cursor++;
    stage.clear();
    void stage.play(step);
    show();
  }

  function seek(index: number) {
    if (index < 0 || index > moves.length || index === cursor) return;
    stage.clear();
    const undo = index === cursor - 1 || index === 0;
    stage.step(moves[undo ? index : index - 1]!, undo);
    cursor = index;
    if (undo) {
      const last = moves[cursor - 1];
      if (last) stage.wash(last.from, last.to);
    }
    show();
  }

  function show() {
    enable();
    const board = new Chess(stage.fen);
    turn.textContent = board.turn() === "w" ? "White to move" : "Black to move";
    if (board.isGameOver()) turn.textContent = board.isCheckmate() ? "Checkmate" : "Draw";
    start("Explore · " + turn.textContent);
    if (!text.contains(panel)) text.replaceChildren(panel);
    previous.disabled = !cursor;
    next.disabled = cursor === moves.length;
    const crumbs = [button("Start", () => seek(0)), ...moves.map((move, i) => {
      const prefix = move.before.split(" ")[5] + (move.color === "w" ? ". " : "… ");
      return button(prefix + move.san, () => seek(i + 1));
    })];
    const current = crumbs[cursor]!;
    current.setAttribute("aria-current", "step");
    trail.replaceChildren(...crumbs);
    trail.scrollLeft = current.offsetLeft + current.offsetWidth / 2 - trail.clientWidth / 2;
    if ((!cursor || protectedPosition(stage.fen)) && !board.isGameOver()) {
      // Let the player choose an alternative without showing a protected answer.
      lines.replaceChildren(el("p", cursor ? "This position is one of your puzzles, so the best move stays hidden." : "Drag a piece or tap two squares to try a move."));
      evaluate();
      return;
    }
    meter("pending");
    lines.replaceChildren(el("p", "Checking position…"));
    search.analyse(stage.fen, result => {
      if (!result) {
        meter(null);
        lines.replaceChildren(el("p", "Engine unavailable."), button("Try again", show));
        return;
      }
      meter(owner === "white" ? result.white : 100 - result.white, result.eval.replace("M0", "#"));
      const best = result.lines[0];
      if (!best) {
        lines.replaceChildren(el("p", board.isCheckmate() ? "Checkmate" : board.isStalemate() ? "Stalemate" : "Draw"));
        return;
      }
      stage.arrow(best.uci.slice(0, 2), best.uci.slice(2, 4), "good");
      turn.textContent = `Best moves for ${board.turn() === "w" ? "White" : "Black"}`;
      lines.replaceChildren(...result.lines.map(line => {
        const preview = new Chess(stage.fen);
        const stop = line.pv.findIndex(san => protectedPosition(preview.move(san).after));
        const continuation = line.pv.slice(1, stop < 0 ? undefined : stop + 1);
        const row = button("", () => play(line.san, continuation));
        row.title = "Play " + line.san;
        row.append(el("strong", line.eval), el("b", line.san), el("span", continuation.join("  ")));
        return row;
      }));
    });
  }

  return {
    enable, evaluate,
    open() {
      stage.clear();
      show();
      exit.focus({ preventScroll: true });
    },
    get active() { return text.contains(panel); },
    step(direction: number) { seek(cursor + direction); },
    stop() {
      search.cancel();
      panel.remove();
      moves = [];
      cursor = 0;
    },
  };
}
