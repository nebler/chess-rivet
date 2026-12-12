import { Chess, type Square } from "chess.js";
import { Stage, type MoveRef } from "../analysis/shared/stage.ts";
import { button, el, message } from "../games/dom.ts";
import type { Exercise } from "./types.ts";

interface Position {
  fen: string;
  king: Square;
  capture: string;
  knight: Square;
  attacker: Square;
}

export const positions: Position[] = [
  { fen: "5k2/pp2n2p/8/5p2/8/8/PPB3PP/4R1K1 b - - 0 1", king: "e8", capture: "c2f5", knight: "e7", attacker: "e1" },
  { fen: "3r2k1/5ppp/8/b2P4/8/2N5/PP4PP/5K2 w - - 0 1", king: "e1", capture: "d8d5", knight: "c3", attacker: "a5" },
  { fen: "3n3R/1k3p2/2p3p1/8/8/5B2/6PP/7K b - - 0 1", king: "b8", capture: "f3c6", knight: "d8", attacker: "h8" },
  { fen: "4rk2/pp5p/6b1/4P3/8/3N4/P5PP/2K5 w - - 0 1", king: "b1", capture: "e8e5", knight: "d3", attacker: "g6" },
];

// All legal king choices in these studies permit the same capture. Only ask
// the move generator about the recapture, so a failed attempt never lands.
export function replay(position: Position, destination: string = position.king) {
  const chess = new Chess(position.fen);
  const king = chess.move({ from: chess.findPiece({ type: "k", color: chess.turn() })[0]!, to: destination });
  const capture = chess.move(position.capture);
  const reply = chess.moves({ square: position.knight, verbose: true }).find(m => m.to === capture.to);
  return { king, capture, reply };
}

export function open({ board, panel, meta }: Exercise) {
  const heading = el("h2");
  const cue = message("");
  const actions = el("div");
  actions.className = "lab-actions";
  panel.replaceChildren(heading, cue, actions);

  function prompt(title: string, text: string, primary?: HTMLButtonElement, secondary?: HTMLButtonElement) {
    heading.textContent = title;
    cue.textContent = text;
    actions.replaceChildren();
    if (primary) {
      primary.classList.add("button-primary");
      actions.append(primary);
      if (secondary) actions.append(secondary);
      primary.focus({ preventScroll: true });
    }
  }

  function start(index: number, focus = true) {
    const position = positions[index]!;
    const { fen, knight, attacker } = position;
    const { king, capture } = replay(position);
    const color = king.color;
    const stage = new Stage(color === "w" ? "white" : "black", { coords: true });
    const slider = new Chess(fen).get(attacker)?.type === "r" ? "rook" : "bishop";
    const target = capture.to;
    board.replaceChildren(stage.el);
    meta.textContent = `${index + 1} of ${positions.length}`;

    function focusSquare(square: Square) {
      stage.el.querySelector<HTMLButtonElement>(`[data-square="${square}"]`)?.focus({ preventScroll: true });
    }

    function explain(square: Square) {
      stage.playable(null);
      stage.clear();
      stage.arrow(attacker, square, "threat", { thin: true, stopShort: true });
      stage.ring(knight, "played");
      stage.ring(square, "threat");
      prompt("The knight is pinned", `Moving it off ${knight} would expose your king on ${square} to the ${slider} on ${attacker}. That would leave you in check.`, button("Rewind", rewind));
    }

    function rewind() {
      stage.set(fen);
      prompt("Change the king move", `You played ${king.san}. Move your king from ${king.from} to a different square so the knight can take back after ${capture.san}.`);
      stage.playable({ color, onMove: moveKing });
      focusSquare(king.from);
    }

    async function moveKing(move: MoveRef) {
      if (move.from !== king.from) {
        stage.set(fen);
        cue.textContent = `Move the king on ${king.from}. Keep the knight on ${knight} for the recapture.`;
        return;
      }
      const line = replay(position, move.to);
      stage.playable(null);
      prompt("Same capture", `${line.king.san} allows ${line.capture.san}.`);
      await stage.play(line.king);
      await stage.play(line.capture);
      const recapture = line.reply;
      if (!recapture) {
        if (line.capture.san.endsWith("+")) {
          stage.arrow(target, line.king.to, "threat", { thin: true, stopShort: true });
          prompt("The capture gives check", `Your king on ${line.king.to} is in check and the knight still can’t take back. Try another square.`, button("Rewind", rewind));
        } else explain(line.king.to);
        return;
      }
      prompt("Try the recapture again", `After ${line.capture.san}, take back on ${target} with your knight on ${knight}.`);
      stage.playable({ color, onMove: async reply => {
        if (reply.from !== knight || reply.to !== target) {
          stage.set(line.capture.after);
          stage.wash(line.capture.from, target);
          cue.textContent = `Try the same knight move as before, from ${knight} to ${target}.`;
          return;
        }
        stage.playable(null);
        await stage.play(reply);
        stage.ring(line.king.to, "good");
        const last = index === positions.length - 1;
        prompt(`${recapture.san} works`, `Your king on ${line.king.to} is off the ${slider}’s line. The knight can leave ${knight} without exposing your king.`,
          button(last ? "Start over" : "Next position", () => start(last ? 0 : index + 1)),
          button("Try again", () => start(index)));
      } });
      focusSquare(knight);
    }

    stage.set(capture.after);
    stage.wash(capture.from, target);
    let selected = false;
    const instruction = `You played ${king.san} and lost a pawn to ${capture.san}. Select the knight on ${knight}, then ${target}.`;
    prompt("Try to take back", instruction);
    stage.pickSquare(`Try to take back. ${instruction} Arrow keys move, Enter or Space selects.`, square => {
      if (square === knight) {
        selected = !selected;
        stage.clear();
        stage.wash(capture.from, target);
        if (selected) stage.ring(knight, "played");
        cue.textContent = selected ? `Knight selected. Take the piece on ${target}.` : instruction;
      } else if (selected && square === target) {
        explain(king.to);
      } else {
        cue.textContent = selected ? `Try taking back on ${target}.` : `Select your knight on ${knight} first.`;
      }
    });
    stage.el.addEventListener("keydown", event => {
      if (event.key === "Escape" && selected && stage.el.querySelector(".an-pick")) {
        selected = false;
        stage.clear();
        stage.wash(capture.from, target);
        cue.textContent = instruction;
      }
    });
    if (focus) focusSquare(knight);
  }

  start(0, false);
}
