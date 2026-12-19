import { gradeName } from "../vocab.ts";
import { boardFrame } from "../ui/board-frame.ts";
import { Chess } from "chess.js";
import { moveCaption, PIECE } from "../moveCaption.ts";
import type { Color } from "../../domain/types.ts";
import { Stage, wait } from "../analysis/shared/stage.ts";
import { el } from "./dom.ts";
import { describe, detail, hypothetical, threatNote, type Step, type Story } from "./story.ts";

const isKnightJump = (move: { readonly from: string; readonly to: string }) => {
  const dx = Math.abs(move.from.charCodeAt(0) - move.to.charCodeAt(0));
  const dy = Math.abs(Number(move.from[1]) - Number(move.to[1]));
  return dx * dy === 2;
};
const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

function stepButton(text: string, label: string) {
  const node = el("button", text);
  node.type = "button";
  node.className = "control story-step";
  node.setAttribute("aria-label", label);
  return node;
}

/**
 * The turning point on a board that explains itself: the position after your move with their
 * reply drawn as an arrow and the pieces it hits outlined, plus a three-step replay. On a
 * practice position the outlined pieces show at once, but the reply's route and notation
 * wait for "Show threat".
 */
export function storyBoard(read: Story | null, color: Color, options: { alternative?: string | null; scores?: { before: number; after: number }; onReveal?: (story: Story) => void; onAlternative?: () => void } = {}) {
  if (!read) {
    const unavailable = el("p", "Position unavailable.");
    unavailable.className = "report-position story-unavailable";
    return unavailable;
  }
  const story: Story = read;
  const reply = story.reply;
  let revealed = !story.guarded;
  const shown = (): Story => ({ ...story, guarded: !revealed });
  const stage = new Stage(color, { coords: true });
  const frame = boardFrame(stage.el, options.scores ? { evaluation: color } : {});
  const board = frame.el;
  const setEvaluation = options.scores ? frame.evaluate : null;
  const figure = el("figure", board);
  figure.className = "report-position story";
  figure.dataset.consequence = story.consequence ?? "none";
  if (story.guarded) figure.dataset.guarded = "true";
  const text = el("p");
  text.className = "story-detail";
  text.setAttribute("aria-live", "polite");
  const caption = el("figcaption", text);
  const steps = el("div");
  steps.className = "story-steps";
  steps.setAttribute("role", "group");
  steps.setAttribute("aria-label", "Replay this mistake");
  // A reply the game didn't follow is labelled as the threat it was, everywhere it shows.
  const ifOnly = hypothetical(story);
  const replayLabel = () => `Replay ${story.played.san}${reply && revealed ? ifOnly ? " and the threat" : " and their reply" : ""}`;
  const replyText = (san: string) => ifOnly ? `Threat ${san}` : san;
  const replyLabel = (san: string) => ifOnly ? `The threat ${san}, ${threatNote(story)}` : `Their reply ${san}`;
  const replay = stepButton("Replay", replayLabel());
  replay.classList.add("story-replay");
  const before = stepButton("Before", `Position before ${story.played.san}`);
  before.dataset.step = "before";
  const yours = stepButton(story.played.san, `After your ${story.played.san}`);
  yours.dataset.step = "played";
  // On a practice position the reply's notation isn't in the page until it is asked for.
  const theirs = reply ? stepButton(revealed ? replyText(reply.san) : "", revealed ? replyLabel(reply.san) : "") : undefined;
  if (theirs) {
    theirs.dataset.step = "reply";
    theirs.hidden = !revealed;
  }
  const stepButtons = [before, yours, ...(theirs ? [theirs] : [])];
  const reveal = reply && !revealed ? stepButton("Show threat", "Show their threat on the board") : undefined;
  reveal?.classList.add("story-reveal");
  if (reveal) {
    const expand = stepButton("Replay options", "Replay options");
    expand.classList.add("story-options");
    expand.setAttribute("aria-expanded", "false");
    expand.onclick = () => {
      const open = expand.getAttribute("aria-expanded") !== "true";
      expand.setAttribute("aria-expanded", String(open));
      if (!open) show("played");
    };
    steps.append(expand);
  }
  steps.append(replay, ...stepButtons, ...(reveal ? [reveal] : []));
  // Only a deliberate reveal should disclose the alternative to a drill.
  const better = stepButton("Show best move", "Show the best move on the board");
  better.classList.add("story-better");
  const alternative = options.alternative && options.alternative !== story.played.lan
    ? new Chess(story.fen).moves({ verbose: true }).find(m => m.lan === options.alternative) : null;
  if (alternative) caption.append(better);
  caption.append(steps);
  figure.append(caption);

  let run = 0;
  const threatening = () => revealed && reply && story.consequence !== "quiet";
  const ringTargets = () => { for (const target of story.targets) stage.ring(target.square, "threat"); };

  function marks(step: Step) {
    if (step === "played") {
      stage.wash(story.played.from, story.played.to);
      if (reply) ringTargets();
      if (!threatening() || !reply) return;
      if (isKnightJump(reply)) stage.knightArrow(reply.from, reply.to, "threat");
      else stage.arrow(reply.from, reply.to, "threat");
    } else if (step === "reply" && reply) {
      stage.wash(reply.from, reply.to);
      ringTargets();
      for (const target of story.targets) {
        if (target.square === reply.to || story.consequence === "capture") continue;
        if (isKnightJump({ from: reply.to, to: target.square })) stage.knightArrow(reply.to, target.square, "threat");
        else stage.arrow(reply.to, target.square, "threat", { thin: true, stopShort: true });
      }
    }
  }

  function paint(step: Step) {
    better.textContent = "Show best move";
    better.setAttribute("aria-label", "Show the best move on the board");
    figure.dataset.step = step;
    if (options.scores) setEvaluation?.(step === "reply" ? null : step === "before" ? options.scores.before : options.scores.after);
    for (const button of stepButtons) button.setAttribute("aria-pressed", String(button.dataset.step === step));
    text.textContent = step === "before" ? `Before ${story.played.san}. ${story.owner === "black" ? "Black" : "White"} to move.`
      : detail(shown()) || "";
    text.hidden = !text.textContent;
    stage.el.setAttribute("aria-label", describe(shown(), step));
  }

  /** Jump straight to a step. */
  function show(step: Step) {
    run++;
    stage.set(step === "before" ? story.fen : step === "played" ? story.played.after : reply!.after);
    marks(step);
    paint(step);
  }

  /** Before → your move → their reply. Pieces slide unless reduced motion is on; the pauses stay. */
  async function play() {
    const mine = ++run;
    const pause = reducedMotion() ? 450 : 650;
    stage.set(story.fen);
    paint("before");
    await wait(pause);
    if (mine !== run) return;
    await stage.play(story.played);
    if (mine !== run) return;
    marks("played");
    paint("played");
    if (!reply || !revealed) return;
    await wait(pause + 250);
    if (mine !== run) return;
    stage.clear();
    stage.wash(story.played.from, story.played.to);
    await stage.play(reply);
    if (mine !== run) return;
    stage.clear();
    marks("reply");
    paint("reply");
  }

  better.onclick = () => {
    if (!alternative) return;
    if (figure.dataset.step === "alternative") { show("played"); return; }
    run++;
    figure.dataset.step = "alternative";
    options.onAlternative?.();
    for (const button of stepButtons) button.setAttribute("aria-pressed", "false");
    stage.set(story.fen);
    setEvaluation?.(null);
    if (alternative.piece === "n") stage.knightArrow(alternative.from, alternative.to, "good");
    else stage.arrow(alternative.from, alternative.to, "good");
    stage.ring(alternative.to, "good");
    text.textContent = `${gradeName.best} · ${alternative.san}. ${moveCaption(alternative, alternative.color)}`;
    // Explain a newly available recapture only if both plies are legal.
    if (reply?.captured && !reply.isEnPassant()) {
      const after = new Chess(alternative.after);
      const capture = after.moves({ verbose: true }).find(m => m.lan === reply.lan && m.captured === reply.captured);
      if (capture) {
        after.move(capture);
        const recapture = after.moves({ verbose: true }).find(m => m.from === alternative.to && m.to === capture.to && m.captured);
        if (recapture) {
          stage.ring(capture.to, "good");
          text.textContent += ` If they take your ${PIECE[reply.captured]} on ${capture.to}, you can take back with ${recapture.san}.`;
        }
      }
    }
    stage.el.setAttribute("aria-label", text.textContent);
    better.textContent = "Back to your move";
    better.setAttribute("aria-label", better.textContent);
  };
  replay.addEventListener("click", () => { void play(); });
  before.addEventListener("click", () => show("before"));
  yours.addEventListener("click", () => show("played"));
  theirs?.addEventListener("click", () => show("reply"));
  reveal?.addEventListener("click", () => {
    revealed = true;
    figure.dataset.guarded = "revealed";
    replay.setAttribute("aria-label", replayLabel());
    theirs!.textContent = replyText(reply!.san);
    theirs!.setAttribute("aria-label", replyLabel(reply!.san));
    theirs!.hidden = false;
    // The arrow appears on the position after your move; the reply is one more step.
    show("played");
    theirs!.focus();
    reveal.remove();
    options.onReveal?.(shown());
  });
  show("played");
  return figure;
}
