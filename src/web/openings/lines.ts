import type { LearnedLine, LearnedLines, LineResult } from "../../domain/opening.ts";
import { whenDue } from "../../domain/recall.ts";
import { ownerJson, type Credentials } from "../games/api.ts";
import { el } from "../games/dom.ts";
import { learnUrl } from "../puzzles/line-lesson.ts";
import { uiButton, uiLinkButton } from "../ui/button.ts";
import { side } from "./words.ts";

/** Save how a line went from memory, and get back everything that still returns. */
export const saveLine = async (credentials: Credentials, result: LineResult) => (await ownerJson<LearnedLines>(credentials, "openings/lines", "POST", result)).lines ?? [];

const day = (at: number) => new Date(at).setHours(0, 0, 0, 0);
/** "tomorrow", "in 3 days": by the calendar, as the server does it. */
export function comesBack(line: LearnedLine, now = Date.now()) {
  return line.due ? "today" : whenDue(day(line.at), day(now));
}
const same = (a: Pick<LearnedLine, "moves" | "color">, b: Pick<LearnedLine, "moves" | "color">) => a.color === b.color && a.moves.join() === b.moves.join();
export const findLine = (lines: readonly LearnedLine[], line: Pick<LearnedLine, "moves" | "color">) => lines.find(l => same(l, line));

const LATER = 3;
/** The lines that are due, each with one way to play it, and a word about the ones that come later. Empty without any. */
export function linesAgain(credentials: Credentials) {
  const node = el("section");
  node.className = "op-again";
  node.hidden = true;
  function draw(lines: readonly LearnedLine[]) {
    const due = lines.filter(l => l.due), later = lines.filter(l => !l.due);
    node.hidden = !lines.length;
    const heading = el("h2", due.length ? due.length === 1 ? "One line comes back today" : `${due.length} lines come back today` : "Your lines");
    const rows = due.map((line, i) => {
      const own = line.moves.filter((_, ply) => ply % 2 === (line.color === "white" ? 0 : 1)).length;
      const stop = uiButton("Stop asking", () => { stop.disabled = true; void saveLine(credentials, { moves: line.moves, color: line.color, stop: true }).then(draw, () => stop.disabled = false); }, "quiet");
      stop.setAttribute("aria-label", "Stop asking for " + line.name);
      const row = el("div", el("p", el("b", line.name), el("small", `${side(line.color)} · ${own} ${own === 1 ? "move" : "moves"}`)), stop,
        uiLinkButton("Play it from memory", learnUrl(line.moves, line.color, true), i ? "secondary" : "primary"));
      row.className = "op-again-row";
      return row;
    });
    const note = el("p", (due.length ? "Later: " : "Coming back: ") + later.slice(0, LATER).map(l => `${l.name} ${comesBack(l)}`).join(", ") + (later.length > LATER ? `, and ${later.length - LATER} more` : "") + ".");
    note.className = "op-note";
    node.replaceChildren(...due.length ? [heading, ...rows] : [], ...later.length ? [note] : []);
  }
  void ownerJson<Partial<LearnedLines>>(credentials, "openings/lines").then(reply => draw(reply.lines ?? []), () => { /* The page is complete without it. */ });
  return node;
}
