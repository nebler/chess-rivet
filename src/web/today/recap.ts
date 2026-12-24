import type { TodayPlan } from "../../actors/bank/today.ts";
import { costOf, habit, mateHabit } from "../../domain/reason.ts";
import { el } from "../games/dom.ts";
import { storyPlayer } from "../marks/player.ts";
import { mistakeStory } from "../marks/story.ts";
import { position } from "../puzzles/personal.ts";
import { uiButton } from "../ui/button.ts";
import { themeLabel } from "../vocab.ts";

type Example = NonNullable<TodayPlan["habit"]["example"]>;
const isMate = (line: readonly string[]) => line.some(san => san.endsWith("#"));

/** One thing to do before a move. A mistake that was proved on the board decides which one. */
export function nextTime(cue: string, example: Example | null) {
  if (example && isMate(example.line)) return mateHabit(false);
  const cost = example && costOf(example.fen, example.san, example.line, "your");
  if (cost) return habit(cost);
  switch (cue) {
    case "hangingPiece": return "Before you move, check what can be taken for free, theirs or yours.";
    case "fork": return "Before you move, check if one move can hit two pieces, yours or theirs.";
    case "mateIn1": case "mateIn2": case "mateIn3": case "backRankMate": return "Before you move, look at every check, yours and theirs.";
    case "defensiveMove": return "Before you move, check what their last move threatens.";
    default: return "Before you move, look for this, for both sides: " + themeLabel(cue).toLowerCase() + ".";
  }
}

/** The mistake behind it, played out on the board. It stops at what it cost: the better move stays a puzzle. */
export function exampleBoard(example: Example) {
  const { stage, frame } = position(example.fen);
  const note = el("p"), again = uiButton("", () => player.toggle());
  note.setAttribute("aria-live", "polite");
  const say = (text: string) => {
    note.textContent = text;
    stage.el.setAttribute("aria-label", text);
  };
  const beats = mistakeStory({ san: example.san, fenBefore: example.fen, best: null, bestLine: [], replyLine: example.line }) ?? [];
  const reason = costOf(example.fen, example.san, example.line, "your")?.text, first = beats[0];
  const player = storyPlayer({ stage, play: again, steps: el("div"), say, onStop(ended) {
    // Leave the moment that matters on the board, with the whole reason, for whoever looked away.
    if (!ended || !reason || !first?.marks.length) return;
    stage.clear();
    stage.set(first.move.after);
    stage.wash(first.move.from, first.move.to);
    for (const mark of first.marks) stage.mark(mark);
    say(reason);
  } });
  player.load(beats);
  return { frame, note, again, play: () => player.toggle() };
}
