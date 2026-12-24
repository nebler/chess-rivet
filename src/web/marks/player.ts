import { button } from "../games/dom.ts";
import type { Stage } from "../analysis/shared/stage.ts";
import type { Beat } from "./story.ts";
import "./marks.css";

export interface PlayerOptions {
  readonly stage: Stage;
  /** Play, pause and play again. The player sets its label and its pressed state. */
  readonly play: HTMLButtonElement;
  /** Gets one button for every step. */
  readonly steps: HTMLElement;
  readonly say: (sentence: string) => void;
  /** The label before the first play. */
  readonly label?: string;
  /** The board has shown a step. `alone` is a step chosen by hand, which waits. */
  readonly onStep?: (beat: Beat, alone: boolean) => void;
  /** Paused, or at the end. */
  readonly onStop?: (ended: boolean) => void;
}

/** Long enough to read the sentence and find it on the board. */
const hold = (say: string) => Math.max(1800, 900 + say.length * 42);

/** Plays the steps of a mistake (`mistakeStory`) on a board: move, marks, sentence, pause. */
export function storyPlayer({ stage, play, steps, say, label = "▶ Show why", onStep, onStop }: PlayerOptions) {
  let beats: readonly Beat[] = [];
  let at = -1, turn = 0, timer: number | undefined;

  function halt(text: string) {
    turn++;
    clearTimeout(timer);
    play.textContent = text;
    play.setAttribute("aria-pressed", "false");
  }

  /** Give it another mistake, or nothing. The board stays as it is. */
  function load(next: readonly Beat[] | null, text = label) {
    beats = next ?? [];
    at = -1;
    halt(text);
    if (!beats.length) play.removeAttribute("aria-pressed");
    steps.replaceChildren();
  }

  function chips() {
    if (steps.childElementCount) return;
    steps.replaceChildren(...beats.map(({ move, better }, i) => {
      const number = move.before.split(" ")[5];
      const start = i === 0 || better && !beats[i - 1]!.better;
      const chip = button((move.color === "w" ? number + ". " : start ? number + "… " : "") + move.san, () => void show(i));
      chip.className = "mk-step";
      chip.dataset.better = String(better);
      return chip;
    }));
  }

  async function tell(index: number, alone: boolean) {
    chips();
    halt("▶ Continue");
    const mine = turn, current = () => mine === turn && stage.el.isConnected;
    if (!alone) {
      play.textContent = "Pause";
      play.setAttribute("aria-pressed", "true");
    }
    for (let i = index; i < beats.length; i++) {
      const step = beats[i]!, chip = steps.children[i] as HTMLElement;
      at = i;
      steps.querySelector("[aria-current]")?.removeAttribute("aria-current");
      chip.setAttribute("aria-current", "step");
      steps.scrollLeft = chip.offsetLeft + chip.offsetWidth - steps.clientWidth;
      say(step.say);
      stage.clear();
      // The better move starts from the same position again: give the eye a moment to see it go back.
      if (stage.fen !== step.move.before) {
        stage.set(step.move.before);
        if (i && !alone) {
          await new Promise<void>(resolve => { timer = window.setTimeout(resolve, 500); });
          if (!current()) return;
        }
      }
      await stage.play(step.move, true, 360);
      if (!current()) return;
      for (const mark of step.marks) stage.mark(mark);
      onStep?.(step, alone);
      if (alone) break;
      await new Promise<void>(resolve => { timer = window.setTimeout(resolve, hold(step.say)); });
      if (!current()) return;
    }
    const ended = !alone || at === beats.length - 1;
    if (ended) halt("▶ Show again");
    onStop?.(ended);
  }
  /** One step, chosen by hand: it is shown alone, so there is time to look. */
  const show = (index: number) => tell(index, true);

  return {
    load, show,
    /** Play from the start, pause, or go on. */
    toggle() {
      if (play.getAttribute("aria-pressed") === "true") {
        halt("▶ Continue");
        onStop?.(false);
      } else void tell(at + 1 < beats.length ? at + 1 : 0, false);
    },
    stop() { halt("▶ Continue"); },
    get running() { return play.getAttribute("aria-pressed") === "true"; },
    /** The step on the board, or -1 before the first. */
    get at() { return at; },
  };
}
