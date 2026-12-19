import { Chess } from "chess.js";
import type { Stage } from "../analysis/shared/stage.ts";
import { button, el } from "../games/dom.ts";
import type { Lesson } from "./course.ts";

type Branch = {
  move: string;
  reply: string;
  label: string;
  reason: string;
  mark: [string, string];
  risk?: boolean;
};
export const contrasts: Record<string, [Branch, Branch]> = {
  "rook-lift": [
    {
      move: "Rxh6",
      reply: "Kg7",
      label: "Use the rook",
      reason:
        "The pawn on g5 protects the rook. The king can approach, but can’t take it. Your queen can join on h2.",
      mark: ["g5", "h6"],
    },
    {
      move: "gxh6",
      reply: "b4",
      label: "Use the pawn",
      reason:
        "The pawn blocks its own rook. While you reorganize, Black can open lines against your king by attacking c3.",
      mark: ["b4", "c3"],
      risk: true,
    },
  ],
  push: [
    {
      move: "h7+",
      reply: "Kh8",
      label: "Check first",
      reason:
        "The rook guards h7. The king has to answer the check and now blocks promotion itself. You still have time to take on f6.",
      mark: ["h4", "h7"],
    },
    {
      move: "exf6",
      reply: "Rxf6",
      label: "Capture first",
      reason:
        "This wins too. The difference is that Black can spend the move activating a rook. Your supported h-pawn can still give check.",
      mark: ["h4", "h6"],
    },
  ],
  pause: [
    {
      move: "Bh2",
      reply: "b5",
      label: "Save the bishop",
      reason:
        "Black can start a queenside attack, but your bishop is safe and you can challenge e5 with the d-pawn.",
      mark: ["d4", "e5"],
    },
    {
      move: "g5",
      reply: "exf4",
      label: "Keep pushing",
      reason:
        "Black can ignore the threat to f6. The e-pawn takes your bishop before the attack reaches the king.",
      mark: ["e5", "f4"],
      risk: true,
    },
  ],
};

export function comparison(l: Lesson, board: Stage, meta: HTMLElement, panel: HTMLElement, back: () => void) {
  const pair = contrasts[l.id]!;
  const title = el("h2", "Compare plans");
  const caption = el("p");
  const choices = el("div");
  choices.className = "cs-row";
  const toggle = button("See the reply", () => paint(selected, !after));
  const controls = el("div", button("Done", back), toggle);
  controls.className = "cs-row cs-actions";
  choices.classList.add("cs-segment");
  let selected = 0,
    after = false;
  function paint(index: number, showReply: boolean) {
    selected = index;
    after = showReply;
    const branch = pair[index]!;
    const b = new Chess(l.fen);
    const move = b.move(branch.move);
    const reply = showReply ? b.move(branch.reply) : null;
    board.set(b.fen());
    const last = reply ?? move;
    board.arrow(last.from, last.to, branch.risk ? "threat" : "played");
    if (showReply) {
      const [from, to] = branch.mark;
      board.ring(to, branch.risk ? "threat" : "good");
      if (from !== last.from || to !== last.to)
        board.arrow(from, to, branch.risk ? "threat" : "good", { thin: true });
    }
    meta.textContent = showReply ? "Possible continuation" : "After White’s move";
    meta.title = meta.textContent;
    title.textContent = move.san + (reply ? "  ·  " + reply.san : "");
    board.el.setAttribute("aria-label", meta.textContent + " " + title.textContent);
    caption.textContent = showReply
      ? branch.reason
      : "What can Black do now? Switch plans to compare the squares that changed.";
    toggle.textContent = showReply ? "Before reply" : "See the reply";
    Array.from(choices.children).forEach((btn, i) => btn.setAttribute("aria-pressed", String(i === index)));
  }
  pair.forEach((branch, i) => choices.append(button(branch.label, () => paint(i, after))));
  panel.replaceChildren(choices, title, caption, controls);
  paint(0, false);
  title.tabIndex = -1;
  title.focus({ preventScroll: true });
}
