import { Chess, type Move } from "chess.js";
import { Stage, type MoveRef } from "../analysis/shared/stage.ts";
import { button, el } from "../games/dom.ts";
import type { Credentials } from "../games/api.ts";
import { storyPlayer } from "../marks/player.ts";
import { mistakeStory, quietStory, type Beat } from "../marks/story.ts";
import { moveCaption } from "../moveCaption.ts";
import { positionSearch } from "../review/search.ts";
import { explain, threat } from "../review/why.ts";
import { boardFrame } from "../ui/board-frame.ts";
import { uiButton } from "../ui/button.ts";
import { type Progress, saveWorked } from "./memory.ts";
import { costWords, moveNumber, timesWords, usual as isUsual, type Leak, type Opening } from "./words.ts";

const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const ref = (uci: string) => ({ from: uci.slice(0, 2), to: uci.slice(2, 4), ...(uci[4] && { promotion: uci[4] }) });
const same = (a: string, b: string) => a.split(" ", 4).join(" ") === b.split(" ", 4).join(" ");
/** Another move is fine too when it keeps the win chance this close to the better one. */
const CLOSE = 5;

function legal(fen: string, moves: readonly { uci: string }[]) {
  const board = new Chess(fen), played: Move[] = [];
  try { for (const { uci } of moves) played.push(board.move(ref(uci))); } catch { /* Show what can be played. */ }
  return played;
}

/** What the usual move allows and what the better one does: the replay and the sentence of the game review. */
function storyOf(leak: Leak): { beats: Beat[]; why: string } {
  const after = legal(leak.fen, [leak.played])[0]?.after;
  if (!after) return { beats: [], why: "" };
  const best = { san: leak.better.san, uci: leak.better.uci, ...ref(leak.better.uci) }, [answer] = leak.replyLine;
  const color = leak.fen.split(" ")[1] === "b" ? "black" as const : "white" as const;
  let reply = null;
  try { if (answer) { const move = new Chess(after).move(answer); reply = { san: move.san, uci: move.lan, from: move.from, to: move.to }; } } catch { /* Told without their answer. */ }
  const input = { san: leak.played.san, fenBefore: leak.fen, fenAfter: after, best, bestLine: leak.bestLine, reply,
    replyLine: leak.replyLine, note: "mistake", color };
  const danger = threat(input, "your");
  // With nothing to point at, a few more moves of both lines show the difference.
  return { beats: mistakeStory(input) ?? quietStory(input, danger, !danger) ?? [], why: explain(input, color)?.text ?? "" };
}

/**
 * One opening on a real board: from the first move to the place where it goes wrong, the usual move and
 * what it costs. The better move is for the player to find; it is shown once they tried or asked for it.
 */
export function openingBoard(credentials: Credentials, opening: Opening, worked: Progress | null, onSolved: () => void) {
  const { leak } = opening, start = new Chess().fen();
  const lead = legal(start, leak?.moves ?? opening.moves);
  const joined = !leak || same(lead.at(-1)?.after ?? start, leak.fen);
  const place = leak?.fen ?? lead.at(-1)?.after ?? start;
  const { beats, why } = leak ? storyOf(leak) : { beats: [], why: "" };
  const recall = !!leak && !!worked?.due;

  const stage = new Stage(opening.color, { coords: true });
  const board = boardFrame(stage.el, { className: "op-board" }).el;
  const says = el("p");
  says.className = "op-say";
  says.setAttribute("aria-live", "polite");
  const back = button("‹", () => step(-1)), next = button("›", () => step(1));
  back.setAttribute("aria-label", "Previous move");
  next.setAttribute("aria-label", "Next move");
  const chips = lead.map((move, i) => {
    const chip = button((i % 2 ? "" : moveNumber(i) + " ") + move.san, () => { halt(); go(i); });
    chip.className = "mk-step";
    return chip;
  });
  const told = el("span"), strip = el("div", ...chips, told);
  told.className = "op-told";
  strip.className = "op-strip";
  strip.setAttribute("role", "group");
  strip.setAttribute("aria-label", "Moves");
  // The first moves are only a scroll away: fade them, or the row looks cut off.
  strip.addEventListener("scroll", () => strip.toggleAttribute("data-more", strip.scrollLeft > 4), { passive: true });
  const controls = el("div", back, next, strip);
  controls.className = "op-controls";

  const play = button("", () => { run++; player.toggle(); reach(); });
  play.className = "control op-play";
  const show = uiButton("Show better move", () => { halt(); reveal(false); showBetter(); reach(); }, "quiet");
  const buttons = el("div", play, show);
  buttons.className = "op-buttons";
  const usual = el("p"), better = el("p"), cost = el("p"), reason = el("p", why);
  const panel = el("div", usual, cost, reason, better, buttons);
  panel.className = "op-panel";

  /** The move on the board, counted along the line. -1 is the first position. */
  let at = -1, run = 0, solved = false, praise = "";
  const joinedAt = (fen: string) => same(stage.fen, fen);
  function showBetter() {
    const first = beats.findIndex(beat => beat.better);
    if (first < 0) ask(); else void player.show(first);
  }

  const player = storyPlayer({
    stage, play, steps: told,
    say(sentence) {
      const text = sentence.replace(/^Better: /, "");
      says.textContent = praise ? praise + text[0]!.toUpperCase() + text.slice(1) : sentence;
      praise = "";
    },
    onStep(_, alone) { if (alone && told.contains(document.activeElement)) told.querySelector<HTMLElement>("[aria-current]")?.focus({ preventScroll: true }); mark(); ready(); },
    onStop(ended) {
      mark();
      if (!ended || solved) return;
      // They have seen what it costs. Now it is their turn, on the same position.
      const mine = ++run;
      void pause(700).then(() => { if (mine === run && !player.running && stage.el.isConnected) ask(); });
    },
  });

  function halt() {
    run++;
    if (player.running) player.stop();
  }
  /** On a phone the buttons are below the board: bring it back into view. */
  function reach() {
    if (says.getBoundingClientRect().top < 0) says.scrollIntoView({ block: "start", behavior: reduced() ? "auto" : "smooth" });
  }

  function mark() {
    const inStory = !!told.querySelector("[aria-current]");
    for (const [i, chip] of chips.entries()) {
      if (!inStory && i === at) chip.setAttribute("aria-current", "step"); else chip.removeAttribute("aria-current");
    }
    const current = strip.querySelector<HTMLElement>("[aria-current]");
    if (current) strip.scrollTo({ left: current.offsetLeft + current.offsetWidth / 2 - strip.clientWidth / 2, behavior: reduced() ? "auto" : "smooth" });
    else strip.scrollLeft = 0;
    back.disabled = !inStory && at < 0;
    next.disabled = inStory ? player.at >= (solved ? beats.length : beats.filter(b => !b.better).length) - 1 : at >= lead.length - 1 && !beats.length;
  }
  function leaveStory() {
    told.querySelector("[aria-current]")?.removeAttribute("aria-current");
  }

  function caption(i: number) {
    const move = lead[i];
    if (!move) return "From the first move.";
    if (same(move.after, opening.fen)) return `This is the ${opening.name}.`;
    return moveCaption(move, opening.color === "white" ? "w" : "b");
  }

  /** Show the position after a move of the line. */
  function go(i: number) {
    leaveStory();
    const before = at;
    at = i;
    if (i === lead.length - 1 && leak) { ask(lead[i]); return; }
    stage.clear();
    if (i < 0) stage.set(start);
    else if (i === before - 1 && joinedAt(lead[before]!.after)) stage.step(lead[before]!, true);
    else stage.step(lead[i]!);
    if (i >= 0) stage.wash(lead[i]!.from, lead[i]!.to);
    says.textContent = caption(i);
    mark();
  }

  function step(direction: number) {
    halt();
    if (told.querySelector("[aria-current]")) {
      const to = player.at + direction;
      if (to < 0) { at = lead.length - 1; ask(); } else void player.show(to);
    } else if (direction > 0 && at >= lead.length - 1) { if (beats.length) void player.show(0); }
    else go(Math.max(-1, Math.min(lead.length - 1, at + direction)));
  }

  /** The place where it goes wrong, with the usual move on it. */
  function ask(arriving?: Move) {
    leaveStory();
    at = lead.length - 1;
    stage.clear();
    if (arriving && !joinedAt(place)) stage.step(arriving);
    if (!joinedAt(place)) stage.set(place);
    if (arriving) stage.wash(arriving.from, arriving.to);
    const usualMove = ref(leak!.played.uci);
    if (!recall || solved) stage.arrow(usualMove.from, usualMove.to, "played");
    if (solved) {
      const b = ref(leak!.better.uci);
      stage.arrow(b.from, b.to, "good");
      says.textContent = "Grey is what you played, green is better.";
    } else {
      says.textContent = recall ? `You worked on this ${worked!.days === 1 ? "yesterday" : `${worked!.days} days ago`}. What do you play here?`
        : opening.verdict === "weak" ? "This is where it goes wrong. What would you play instead?" : "What would you play here instead?";
    }
    ready();
    mark();
  }

  /** The board takes a move wherever the place is on it. */
  function ready() {
    stage.playable(leak && !solved && joinedAt(place) ? { color: opening.color === "white" ? "w" : "b", onMove: attempt } : null);
  }

  function reveal(found: boolean) {
    if (solved) return;
    solved = true;
    saveWorked(credentials.player, opening, found);
    player.load(beats, "▶ Show again");
    draw();
    onSolved();
  }

  const mine = positionSearch(credentials), theirs = positionSearch(credentials);
  function chance(search: typeof mine, fen: string) {
    return new Promise<number | null>(resolve => search.analyse(fen, r => resolve(r && (opening.color === "white" ? r.white : 100 - r.white))));
  }
  async function attempt(move: MoveRef) {
    halt();
    const turn = run, made = new Chess(leak!.fen).move({ from: move.from, to: move.to, promotion: move.promotion ?? "q" });
    if (made.lan === leak!.better.uci) {
      praise = recall ? "Still there. " : "That’s it. ";
      reveal(true);
      // Inside the drop, so the piece stays where it was put.
      showBetter();
      return;
    }
    if (made.lan === leak!.played.uci && beats.length) {
      praise = isUsual(leak!) ? "That is your usual move. " : "That is what you played. ";
      void player.show(0);
      return;
    }
    stage.clear();
    void stage.play(made);
    stage.playable(null);
    says.textContent = "Checking your move…";
    const [yours, best] = await Promise.all([chance(mine, made.after), chance(theirs, legal(leak!.fen, [leak!.better])[0]!.after)]);
    if (turn !== run || !stage.el.isConnected) return;
    if (yours !== null && best !== null && yours >= best - CLOSE) {
      reveal(true);
      says.textContent = `${made.san} is good too.`;
      return;
    }
    says.textContent = yours === null || best === null ? "Couldn’t check that move. Try another one." : `${made.san} is not it. Try another move.`;
    await pause(1500);
    if (turn !== run || !stage.el.isConnected) return;
    const words = says.textContent;
    ask();
    says.textContent = words;
  }

  function draw() {
    if (!leak) { panel.hidden = true; return; }
    const number = moveNumber(leak.ply);
    usual.hidden = recall && !solved;
    usual.className = "op-move";
    usual.replaceChildren(arrowKey("played"), el("b", el("span", number + " "), leak.played.san), el("span", timesWords(leak)));
    better.className = "op-move";
    better.replaceChildren(arrowKey("good"), el("b", el("span", number + " "), solved ? leak.better.san : "?"), el("span", solved ? "better" : "your turn: move a piece"));
    better.dataset.open = String(!solved);
    // It may name the better move.
    reason.className = "op-cost";
    reason.hidden = !solved || !why;
    cost.className = "op-cost";
    cost.hidden = recall && !solved;
    cost.textContent = costWords(leak.cost);
    play.hidden = !solved && (recall || beats.filter(beat => !beat.better).length < 2);
    show.hidden = solved;
  }

  // The moves up to here are known. They run quickly, and the last one is given time.
  async function leadIn() {
    const turn = ++run, each = Math.max(150, Math.min(320, 3400 / Math.max(1, lead.length)));
    stage.set(start);
    says.textContent = caption(-1);
    mark();
    await pause(450);
    for (const [i, move] of lead.entries()) {
      if (turn !== run || !stage.el.isConnected) return;
      at = i;
      stage.clear();
      if (same(move.after, opening.fen)) says.textContent = caption(i);
      mark();
      await stage.play(move, true, each);
      await pause(same(move.after, opening.fen) ? 700 : 60);
    }
    if (turn !== run || !stage.el.isConnected) return;
    if (leak) ask(joined ? lead.at(-1) : undefined);
    else says.textContent = caption(lead.length - 1);
  }

  player.load(beats.filter(beat => !beat.better), "▶ Show why");
  draw();
  stage.set(start);
  /** Runs once when it comes on the page; after that the place itself is what the player came for. */
  function open(animated: boolean) {
    if (animated && !reduced()) void leadIn();
    else go(lead.length - 1);
  }
  const keys = (event: KeyboardEvent) => {
    if (!stage.el.isConnected) { removeEventListener("keydown", keys); return; }
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight" || event.altKey || event.metaKey || event.ctrlKey ||
      (event.target as Element).closest?.("select, input, .an-key, .lib-page")) return;
    event.preventDefault();
    step(event.key === "ArrowLeft" ? -1 : 1);
  };
  addEventListener("keydown", keys);
  return { says, board, controls, panel, open };
}

/** The arrow of the board as a small sign beside its move. */
export function arrowKey(kind: "played" | "good") {
  const node = el("i");
  node.className = "op-key";
  node.dataset.kind = kind;
  node.setAttribute("aria-hidden", "true");
  node.innerHTML = '<svg viewBox="0 0 20 12"><path d="M0 4.6h11.5V1L19 6l-7.500 5V7.400H0z"/></svg>';
  return node;
}
