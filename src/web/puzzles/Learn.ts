import { Chess, type Move } from "chess.js";
import type { OpeningPosition } from "../../domain/opening.ts";
import type { LineStep } from "../../domain/types.ts";
import { Stage, wait, type MoveRef } from "../analysis/shared/stage.ts";
import { playSound } from "../boardTools.ts";
import type { Credentials } from "../games/api.ts";
import { el } from "../games/dom.ts";
import { PIECE } from "../moveCaption.ts";
import { openingBook } from "../openings/book.ts";
import { comesBack, findLine, saveLine } from "../openings/lines.ts";
import { familyUrl, missedOnly, openingUrl, playUrl, side, standing } from "../openings/words.ts";
import { boardFrame } from "../ui/board-frame.ts";
import { uiButton, uiLinkButton } from "../ui/button.ts";
import { emptyState } from "../ui/state.ts";
import { highlight, punish, smallCost } from "./line.ts";
import { compareTry, costBetween, expected, learnUrl, losesCastling, MISTAKE, readLesson, reason, unsound, type Lesson } from "./line-lesson.ts";
import "./puzzles.css";

/** A name can stand for a single move. Then the line goes on until there are this many moves to learn. */
const LEAST_OWN = 4;
/** The model knows people of 1100, 1500 and 1900. The middle one fits most. */
const LEVEL = 1500;

export function openLearn(mount: HTMLElement, credentials: Credentials) {
  const lesson = readLesson(new URLSearchParams(location.search));
  if (!lesson) {
    mount.replaceChildren(emptyState({ text: "This line can’t be played: a move in the address is missing or not allowed.",
      action: { label: "Choose an opening", href: openingUrl() } }));
    return;
  }
  learn(mount, credentials, lesson);
}

function learn(mount: HTMLElement, credentials: Credentials, { moves: given, color, again: asked }: Lesson) {
  const us = color[0] as Move["color"], book = openingBook(credentials);
  const stage = new Stage(color, { coords: true }), frame = boardFrame(stage.el);
  const origin = el("small", "Opening · you play " + side(color)), title = el("h2"), note = el("p"), actions = el("div"), prompt = el("div", origin, title, note, actions);
  origin.className = "line-origin";
  actions.className = "line-actions";
  prompt.className = "line-prompt";
  title.setAttribute("role", "status");
  note.setAttribute("aria-live", "polite");
  const section = el("section", frame.el, prompt);
  section.className = "personal-board";
  stage.set(new Chess().fen());
  mount.replaceChildren(section);

  /** What is learned. A mistake in the given line is replaced and ends it, and a short line grows at its end. */
  const line: Move[] = [...given];
  let changed: Move | null = null, own = 0, right = 0, keyboard = false, name = "", family: string | null = null;
  const active = () => stage.el.isConnected;
  const at = (moves: readonly { lan: string }[]) => book.at(moves.map(move => move.lan).join("."));
  /** A position that cannot be scored now is no reason to stop: the line itself is known. */
  const look = (moves: readonly { lan: string }[]): Promise<OpeningPosition | null> => at(moves).catch(() => null);
  const from = (length: number) => line[length - 1]?.after ?? new Chess().fen();
  /** Moves of a position in SAN, as steps on the board. */
  function steps(fen: string, sans: readonly string[]): LineStep[] {
    const board = new Chess(fen);
    return sans.map(san => { const move = board.move(san); return { uci: move.lan, san: move.san, from: move.from, to: move.to, fen: move.after }; });
  }
  function show(heading: string, text = "", ...buttons: HTMLElement[]) {
    title.textContent = heading;
    note.textContent = text;
    actions.replaceChildren(...buttons);
  }
  function run(work: () => Promise<void>) {
    void work().catch(() => {
      if (active()) show("Couldn’t load the next move", "", uiButton("Try again", () => run(work), "primary"));
    });
  }
  /** The next positions are asked for while the player still thinks. */
  function ahead(length: number) {
    for (let n = length + 1; n <= Math.min(line.length, length + 4); n++) void look(line.slice(0, n));
  }
  const names = (length: number) => at(line.slice(0, length)).then(info => {
    if (info.name) name = info.name;
    family = info.family ?? family;
    origin.textContent = (name || "Opening") + " · you play " + side(color);
  }, () => {});

  /** Make the line one move longer: the answer people are expected to give, and a good move against it. */
  async function grow(): Promise<boolean> {
    if (changed) return false;
    const mine = line.filter(move => move.color === us).length;
    if (mine >= LEAST_OWN && line.length >= given.length) return false;
    const board = new Chess(from(line.length));
    if (board.isGameOver() || mine >= LEAST_OWN) return false;
    const length = line.length, info = await look(line);
    // The line was cut and replaced while this was on its way.
    if (!info || changed || line.length !== length) return false;
    const uci = board.turn() === us ? info.best[0]?.uci : expected(info, LEVEL);
    if (!uci) return false;
    line.push(board.move(uci));
    return true;
  }

  let growing = Promise.resolve();
  /** The next moves are known a little early: a reason such as "where your next pawn goes" looks ahead. */
  const extend = (to: number) => growing = growing.then(async () => { while (line.length < to && await grow()); });

  async function reply(length: number, memory: boolean) {
    const move = line[length]!;
    title.textContent = "They play " + move.san;
    note.textContent = "";
    actions.replaceChildren();
    await wait(length ? memory ? 250 : 450 : 200);
    if (!active()) return;
    stage.clear();
    await stage.play(move);
  }

  /** One pass over the line. The first one shows every move, the second one asks for it. */
  async function pass(memory: boolean) {
    own = right = 0;
    stage.clear();
    stage.set(new Chess().fen());
    for (let length = 0; ; length++) {
      if (!active()) return;
      if (!memory || asked) {
        const slow = setTimeout(() => show("One moment", "Looking at the next moves."), 500);
        await extend(length + 5);
        clearTimeout(slow);
        if (!active()) return;
        void extend(length + 8);
      }
      if (length >= line.length) break;
      ahead(length);
      if (line[length]!.color !== us) { await reply(length, memory); continue; }
      if ((!memory || asked) && !await sound(length)) return;
      if (!active()) return;
      own++;
      if (await ask(length, memory)) right++;
    }
    if (active()) finish(memory);
  }

  /** Is the line's own move good enough to learn? If not, show what it costs and take a better one instead. */
  async function sound(length: number): Promise<boolean> {
    const move = line[length]!;
    // Already looked at, unless the server has to work it out. Then the board waits with a word.
    const slow = setTimeout(() => show("One moment", "Looking at the next move."), 500);
    const [before, after] = await Promise.all([look(line.slice(0, length)), look(line.slice(0, length + 1))]);
    clearTimeout(slow);
    const best = before?.best[0];
    if (!unsound(before?.eval, after?.eval, us) || !best || best.uci === move.lan || !active()) return true;
    const better = new Chess(move.before).move(best.uci);
    await stage.play(move);
    await punish(stage, credentials, move, steps(move.after, after!.best[0]?.line ?? []), active, (heading, text, first) => {
      if (first) title.textContent = `The line plays ${move.san}. That is a mistake`;
      note.textContent = heading + ". " + text;
    }, rest => quiet(move, rest, "It gives a lot away"));
    if (!active()) return false;
    await new Promise<void>(next => actions.replaceChildren(
      uiButton(`Learn ${better.san} instead`, () => next(), "primary"),
      uiLinkButton("Play it anyway", playUrl(given.map(m => m.lan), color), "quiet")));
    changed = better;
    line.splice(length, line.length, better);
    // A few moves more, so that the better move is not left hanging.
    for (const step of steps(better.after, best.line.slice(1, 5))) line.push(new Chess(from(line.length)).move(step.uci));
    if (line.at(-1)!.color !== us) line.pop();
    void names(line.length);
    stage.clear();
    stage.set(move.before);
    return active();
  }

  /** Wait for the right move. Tells whether it came at the first try, without help. */
  function ask(length: number, memory: boolean): Promise<boolean> {
    const move = line[length]!, last = line[length - 1];
    let clean = true, tries = 0;
    return new Promise(done => {
      const good = async (made: Move) => {
        stage.clear();
        stage.badge(made.to, "good");
        show("Yes, " + made.san);
        await wait(350);
        done(clean);
      };
      const board = () => {
        stage.clear();
        stage.set(move.before);
        if (last) highlight(stage, { from: last.from, to: last.to, san: last.san, uci: last.lan, fen: last.after });
      };
      const why = reason(move, last, line.slice(length + 1));
      /** The move, and what it is about: a line to the square it works on. */
      const point = () => {
        if (why.at) {
          if (!new Chess(move.after).attackers(why.at, us).includes(move.to)) stage.ring(why.at, "good");
          else if (move.piece === "n") stage.knightArrow(move.to, why.at, "good");
          else stage.arrow(move.to, why.at, "good", { thin: true, stopShort: true });
        }
        stage.arrow(move.from, move.to, "good", { stopShort: true });
      };
      const listen = () => {
        stage.playable({ color: us, onMove: play });
        if (keyboard) stage.el.querySelector<HTMLElement>('.an-key[tabindex="0"]')?.focus({ preventScroll: true });
      };
      const tell = () => {
        const theirs = slips.get(length - 1) ?? "";
        if (!memory) {
          const end = !changed && length >= given.length && length < given.length + 2;
          show("Play " + move.san, theirs + (end ? "The named line ends here. This is a good way to go on. " : "") + why.text,
            // Learned on another day: no need to be shown it all again.
            ...(own === 1 ? [uiLinkButton("I know it, ask me", learnUrl(given.map(m => m.lan), color, true), "quiet")] : []));
          point();
          return;
        }
        const help = uiButton("Show hint", () => {
          clean = false;
          help.remove();
          stage.ring(move.from, "good");
          note.textContent = `Move your ${PIECE[move.piece]} on ${move.from}.`;
        }), answer = uiButton("Show the move", () => { clean = false; point(); note.textContent = why.text; actions.replaceChildren(); title.textContent = "Play " + move.san; }, "quiet");
        show("What do you play?", last && !tries ? `They played ${last.san}.` : "", help, ...(tries ? [answer] : []));
      };
      const play = (choice: MoveRef) => {
        keyboard = !!stage.el.querySelector(":focus-visible");
        stage.playable(null);
        const made = new Chess(move.before).move(choice);
        actions.replaceChildren();
        run(async () => {
          const landed = stage.play(made, true, 120);
          if (made.lan === move.lan) { await landed; await good(made); return; }
          title.textContent = "Checking " + made.san + "…";
          note.textContent = "";
          stage.clear();
          const path = line.slice(0, length);
          const [mine, theirs] = await Promise.all([look([...path, move]), look([...path, made]), landed]);
          if (!active()) return;
          const verdict = made.san.endsWith("#") ? "equal" : compareTry(mine?.eval, theirs?.eval, us);
          if (verdict === "equal") {
            // As good as the line's own move: it counts, and the line goes on with its move.
            playSound("correct");
            stage.badge(made.to, "good");
            show(`${made.san} is just as good`, `This line goes on with ${move.san}.`);
            await wait(1700);
            if (!active()) return;
            board();
            await stage.play(move);
            await wait(500);
            done(clean);
            return;
          }
          clean = false;
          tries++;
          playSound("miss");
          const again = () => { stopped = true; board(); tell(); listen(); };
          let stopped = false;
          const retry = uiButton("Try again", again, "primary");
          const offer = () => { actions.replaceChildren(retry); if (keyboard) retry.focus(); };
          if (verdict === "unknown") { show("This line plays another move", ""); offer(); return; }
          await punish(stage, credentials, made, steps(made.after, theirs!.best[0]?.line ?? []), () => active() && !stopped, (heading, text, first) => {
            if (first) { title.textContent = verdict === "worse" ? `${made.san} is a little worse` : heading; offer(); }
            note.textContent = text;
          }, rest => quiet(made, rest, "That is a mistake"));
        });
      };
      void (async () => {
        await weigh(length - 1);
        if (!active()) return;
        board();
        tell();
        listen();
      })();
    });
  }

  /** What a bad move costs when no piece falls. */
  const quiet = (move: Move, rest: readonly LineStep[], title: string) => losesCastling(move) ? { title: "You can no longer castle", text: "Your king stays in the middle." } : { title, text: smallCost(move, rest) };

  /** Their moves in the line that are mistakes: that is when a line is a trap, and the next move the reason to know it. */
  const slips = new Map<number, string>();
  async function weigh(ply: number) {
    if (ply < 0 || line[ply]!.color === us) return;
    const [before, after] = await Promise.all([look(line.slice(0, ply)), look(line.slice(0, ply + 1))]), { color: mover, san } = line[ply]!;
    if ((costBetween(before?.eval, after?.eval, mover) ?? 0) >= MISTAKE)
      slips.set(ply, missedOnly(before!.eval!, after!.eval!, mover === "w" ? "white" : "black") ? `${san} misses a better move. ` : `${san} is a mistake. `);
  }

  function finish(memory: boolean) {
    stage.playable(null);
    if (!memory) {
      if (!own) { show("There is nothing to learn here", "The game ends before your move.", uiLinkButton("Choose an opening", openingUrl(), "primary")); return; }
      const start = uiButton("Play it from memory", () => run(() => pass(true)), "primary");
      show("Now without help", `The same ${own === 1 ? "move" : own + " moves"} again. This time the board shows nothing.`, start);
      if (keyboard) start.focus();
      return;
    }
    playSound(right === own ? "correct" : "miss");
    const played = line.map(move => move.lan), white = book.known(played.join("."))?.eval;
    const next = uiLinkButton("Play it against Nemesis", playUrl(played.slice(0, 40), color),
      // In the daily session the way on is the session's own.
      right === own && !document.querySelector(".today-bar") ? "primary" : "secondary");
    const again = uiButton("Once more", () => run(() => pass(true)), right === own ? "secondary" : "primary");
    const how = white == null || new Chess(from(line.length)).isGameOver() ? "" : standing(white, color);
    show(right === own ? own === 1 ? "You know the move" : `You know all ${own} moves` : `${right} of ${own} from memory`, how,
      ...(right === own ? [next, again] : [again, uiButton("See the moves again", () => run(() => pass(false)), "quiet")]),
      ...(right === own && family ? [uiLinkButton("Puzzles from this opening", `/drills?opening=${family}&color=${color}`, "quiet"), uiLinkButton("All its lines", familyUrl(family), "quiet")] : []));
    if (keyboard) actions.querySelector<HTMLElement>("a, button")?.focus();
    // Kept on the server, so it comes back on every device: tomorrow, after three days and after a week.
    const heading = title.textContent;
    void saveLine(credentials, { moves: played, color, clean: right === own }).then(lines => {
      const left = lines.filter(l => l.due), mine = findLine(lines, { moves: played, color });
      dispatchEvent(new CustomEvent("today:line-finished", { detail: { left: left.length } }));
      if (!active() || title.textContent !== heading) return;
      note.textContent = [how, mine ? `This line comes back ${comesBack(mine)}.` : "You kept it for a week. It won’t come back."].filter(Boolean).join(" ");
      if (right !== own || !left[0]) return;
      // The next one that waits comes before a game.
      const forward = uiLinkButton("Next line: " + left[0].name, learnUrl(left[0].moves, left[0].color, true), "primary"), focused = next === document.activeElement;
      next.replaceWith(forward, uiLinkButton(next.textContent!, next.getAttribute("href")!, "secondary"));
      if (focused) forward.focus();
    }, () => { /* Offline: the line was still played. */ });
  }

  void names(given.length);
  show("One moment");
  run(() => pass(asked));
}
