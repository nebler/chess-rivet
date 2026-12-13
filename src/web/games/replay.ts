import type { Move } from "chess.js";
import type { Color, MomentRecord } from "../../domain/types.ts";
import { Stage, wait } from "../analysis/shared/stage.ts";
import { el } from "./dom.ts";
import { describe, detail, readStory, type Step, type Story } from "./story.ts";

const isKnightJump = (move: Move) => {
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
 * reply drawn as an arrow and the pieces it hits outlined, plus a three-step replay.
 */
export function storyBoard(moment: MomentRecord, color: Color, pgn?: string) {
  const read = readStory(moment, color, pgn);
  if (!read) {
    const unavailable = el("p", "Position unavailable.");
    unavailable.className = "report-position story-unavailable";
    return unavailable;
  }
  const story: Story = read;
  let revealed = !story.guarded;
  const shown = (): Story => ({ ...story, guarded: !revealed });
  const stage = new Stage(color, { coords: true });
  const figure = el("figure", stage.el);
  figure.className = "report-position story";
  figure.dataset.consequence = story.consequence ?? "none";
  if (story.guarded) figure.dataset.guarded = "true";
  const text = el("p");
  text.className = "story-detail";
  const caption = el("figcaption", text);
  const steps = el("div");
  steps.className = "story-steps";
  steps.setAttribute("role", "group");
  steps.setAttribute("aria-label", "Replay this turning point");
  const replay = stepButton("Replay", `Replay ${story.played.san}${story.reply ? " and their reply" : ""}`);
  replay.classList.add("story-replay");
  const before = stepButton("Before", `Position before ${story.played.san}`);
  before.dataset.step = "before";
  const yours = stepButton(story.played.san, `After your ${story.played.san}`);
  yours.dataset.step = "played";
  const theirs = story.reply ? stepButton(revealed ? story.reply.san : "Their reply", "Their reply") : undefined;
  if (theirs) theirs.dataset.step = "reply";
  const stepButtons = [before, yours, ...(theirs ? [theirs] : [])];
  steps.append(replay, ...stepButtons);
  caption.append(steps);
  figure.append(caption);

  let run = 0;
  const threatening = () => revealed && story.reply && story.consequence !== "quiet";

  function marks(step: Step) {
    const reply = story.reply;
    if (step === "played") {
      stage.wash(story.played.from, story.played.to);
      if (!threatening() || !reply) return;
      if (isKnightJump(reply)) stage.knightArrow(reply.from, reply.to, "threat");
      else stage.arrow(reply.from, reply.to, "threat");
      for (const target of story.targets) stage.ring(target.square, "threat");
    } else if (step === "reply" && reply) {
      stage.wash(reply.from, reply.to);
      for (const target of story.targets) {
        stage.ring(target.square, "threat");
        if (target.square === reply.to || story.consequence === "capture") continue;
        if (isKnightJump({ ...reply, from: reply.to, to: target.square } as Move)) stage.knightArrow(reply.to, target.square, "threat");
        else stage.arrow(reply.to, target.square, "threat", { thin: true, stopShort: true });
      }
    }
  }

  function paint(step: Step) {
    figure.dataset.step = step;
    for (const button of stepButtons) button.setAttribute("aria-pressed", String(button.dataset.step === step));
    if (theirs && story.reply) theirs.textContent = revealed ? story.reply.san : "Their reply";
    text.textContent = step === "before" ? `Before ${story.played.san}. ${story.owner === "black" ? "Black" : "White"} to move.`
      : detail(shown()) || "";
    text.hidden = !text.textContent;
    stage.el.setAttribute("aria-label", describe(shown(), step));
  }

  /** Jump straight to a step. */
  function show(step: Step) {
    run++;
    stage.set(step === "before" ? story.fen : step === "played" ? story.played.after : story.reply!.after);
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
    if (!story.reply || !revealed) return;
    await wait(pause + 250);
    if (mine !== run) return;
    stage.clear();
    stage.wash(story.played.from, story.played.to);
    await stage.play(story.reply);
    if (mine !== run) return;
    stage.clear();
    marks("reply");
    paint("reply");
  }

  replay.addEventListener("click", () => { void play(); });
  before.addEventListener("click", () => show("before"));
  yours.addEventListener("click", () => show("played"));
  theirs?.addEventListener("click", () => {
    if (!revealed) {
      revealed = true;
      replay.setAttribute("aria-label", `Replay ${story.played.san} and their reply`);
      figure.dataset.guarded = "revealed";
    }
    show("reply");
  });
  show("played");
  return figure;
}
