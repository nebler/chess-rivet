import { Chess, type Move } from "chess.js";
import { Stage } from "../analysis/shared/stage.ts";
import { button, el } from "../games/dom.ts";
import { example, findFork, type Fork } from "./fork.ts";
import type { Exercise } from "./types.ts";
import "./nemesis.css";

function primary(label: string, run: () => void) {
  const control = button(label, run);
  control.className = "button-primary";
  return control;
}

function prompt(panel: HTMLElement, title: string, cue: string, ...controls: HTMLElement[]) {
  const actions = el("div", ...controls);
  actions.className = "lab-actions";
  const text = el("p", cue);
  const firstRender = !panel.childElementCount;
  panel.replaceChildren(el("h2", title), text, actions);
  if (!firstRender) actions.querySelector<HTMLButtonElement>(".button-primary")?.focus({ preventScroll: true });
  return text;
}

function play(stage: Stage, cue: HTMLElement, accept: (move: Move) => string | void, mark?: () => void) {
  mark?.();
  stage.playable({
    color: new Chess(stage.fen).turn(),
    onMove: move => {
      const retry = accept(new Chess(stage.fen).move(move));
      if (!retry) return;
      // A dropped piece has already travelled. Restore its origin and keep the keyboard grid.
      stage.set(stage.fen);
      mark?.();
      cue.textContent = retry;
    },
  });
  stage.el.querySelector<HTMLElement>('[tabindex="0"]')?.focus({ preventScroll: true });
}

// Everything after this point belongs to a private copy, including the opponent's move.
function tryCheck(stage: Stage, panel: HTMLElement, fork: Fork, resume: HTMLButtonElement) {
  const chess = new Chess(fork.fen);
  const defense = chess.move(fork.defense);
  const check = chess.move(fork.check);
  stage.set(defense.after);
  const cue = prompt(panel, "Try the old check",
    `After ${defense.san}, move the opposing knight from ${check.from} to ${check.to} on this temporary board.`, resume);
  play(stage, cue, move => {
    if (move.lan !== check.lan) return `Try the original knight jump from ${check.from} to ${check.to}.`;
    stage.clear();
    void stage.play(check);
    const take = chess.moves({ verbose: true }).find(m => m.to === check.to)!;
    const hint = button("Hint", () => {
      stage.clear();
      stage.arrow(take.from, take.to, "good");
      answer.textContent = `Try ${take.from} to ${take.to}.`;
    });
    const answer = prompt(panel, "Capture the knight", `${check.san} gives check. Switch back to your side and take the knight.`, hint, resume);
    play(stage, answer, capture => {
      if (capture.to !== check.to) return `${capture.san} gets out of check. Can you take the knight on ${check.to} instead?`;
      stage.playable(null);
      stage.clear();
      void stage.play(capture);
      stage.ring(capture.to, "good");
      resume.className = "button-primary";
      prompt(panel, "The defense worked", `After ${defense.san}, you can answer ${check.san} with ${capture.san}. This variation stays off the move list.`, resume);
    });
  }, () => {
    stage.ring(check.from, "played");
    if (check.captured) stage.ring(check.to, "threat");
    else stage.ghost(check.to, check.color, "n");
  });
}

export function open({ board, panel, meta }: Exercise) {
  const stage = new Stage(example.color, { coords: true });
  board.replaceChildren(stage.el);
  panel.setAttribute("aria-live", "polite");
  const original = new Chess(example.fen);
  const mistake = original.move(example.mistake);
  const check = original.move(example.check);
  const targets = original.board().flat().filter(piece => piece && piece.color === mistake.color &&
    "krq".includes(piece.type) && original.attackers(piece.square, check.color).includes(check.to));

  function start() {
    meta.textContent = "Example · Original game";
    stage.playable(null);
    stage.set(check.after);
    stage.wash(check.from, check.to);
    for (const piece of targets) if (piece) stage.knightArrow(check.to, piece.square, "threat");
    prompt(panel, "One knight, two threats",
      `After ${mistake.san}, ${check.san} attacks the king and ${targets.some(p => p?.type === "q") ? "queen" : "rook"}. The knight can’t be captured.`,
      primary("Change the defense", defend));
  }

  function defend() {
    meta.textContent = `Example · Play ${example.color}`;
    stage.set(example.fen);
    const hint = button("Hint", () => {
      const move = new Chess(example.fen).move(example.defense);
      stage.clear();
      stage.arrow(move.from, move.to, "good");
      cue.textContent = `Try ${move.san} to cover ${check.to}.`;
    });
    const cue = prompt(panel, `Defend ${check.to}`, "Keep the knight check possible, but make sure you can take the knight afterward.", hint, button("See the fork", start));
    play(stage, cue, move => {
      const fork = findFork(example.fen, example.mistake, example.check, move.lan);
      if (!fork) {
        const jump = new Chess(move.after).moves({ verbose: true }).find(m => m.lan === check.lan);
        const after = jump && new Chess(jump.after);
        const hit = after?.board().flat().some(p => p && p.color === move.color && "rq".includes(p.type) &&
          after.attackers(p.square, check.color).includes(check.to));
        if (after && !hit) return `${move.san} saves the rook too. Here, practice another way: guard ${check.to} so you can take the knight.`;
        return jump?.san.includes("+")
          ? `After ${move.san}, the knight still escapes capture. Can you try another way to guard ${check.to}?`
          : `${move.san} changes the threat. Leave the old check available and guard ${check.to}.`;
      }
      void reply(fork, move);
    });
  }

  async function reply(fork: Fork, defense: Move) {
    const other = new Chess(defense.after).move(fork.otherReply);
    stage.playable(null);
    stage.clear();
    prompt(panel, defense.san, "Watch the reply.");
    await stage.play(defense);
    await stage.play(other);
    function showReply(resumed: boolean) {
      meta.textContent = "Example · Rematch";
      if (resumed) {
        stage.set(other.after);
        stage.wash(other.from, other.to);
      }
      prompt(panel, resumed ? "Back in the rematch" : "A different reply",
        `In this example, Nemesis replies to ${defense.san} with ${other.san}.`,
        primary("Try the old check", () => {
          meta.textContent = "Example · Temporary board";
          tryCheck(stage, panel, fork, button("Resume example", () => showReply(true)));
        }), button("Start over", start));
    }
    showReply(false);
  }

  start();
}

// Only compare lines while their starting position and intervening moves still agree.
export function savedFork(fen: string, original: string[], moves: string[]): Fork | null {
  const i = moves.findIndex((san, ply) => san !== original[ply]);
  if (i < 0 || i % 2 || !moves[i + 1] || !original[i + 1]?.startsWith("N")) return null;
  const old = new Chess(fen);
  for (const san of moves.slice(0, i)) old.move(san);
  const line = new Chess(old.fen());
  const mistake = old.move(original[i]!);
  const check = old.move(original[i + 1]!);
  const defense = line.move(moves[i]!);
  const reply = line.move(moves[i + 1]!);
  if (reply.lan === check.lan) return null;
  const fork = findFork(mistake.before, mistake.lan, check.lan, defense.lan);
  return fork && { ...fork, otherReply: reply.lan };
}

export function offerFork(fork: Fork) {
  const line = new Chess(fork.fen);
  const defense = line.move(fork.defense);
  const reply = line.move(fork.otherReply);
  const check = new Chess(defense.after).move(fork.check);
  const offer = el("div", el("p", `After ${defense.san}, Nemesis played ${reply.san}. What if it played ${check.san}?`),
    button("Try the old check", () => {
      const stage = new Stage(fork.color, { coords: true });
      const panel = el("div");
      panel.className = "lab-panel";
      panel.setAttribute("aria-live", "polite");
      const dialog = el("dialog", stage.el, panel);
      dialog.className = "lab-nemesis";
      dialog.setAttribute("aria-label", "Try the old check on a temporary board");
      dialog.onclose = () => dialog.remove();
      offer.append(dialog);
      tryCheck(stage, panel, fork, button("Resume line", () => dialog.close()));
      dialog.showModal();
    }));
  offer.className = "lab-nemesis-offer";
  return offer;
}
